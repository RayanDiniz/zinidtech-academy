import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco da autenticação não executados';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
let n = 0;
const uniq = (p: string): string => `${p}-${++n}-${Math.random().toString(36).slice(2)}`;

describe('banco: autenticação (migração 0002)', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;
  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  const rejects = (sql: string, re: RegExp | string): void => {
    const r = db.run(sql);
    assert.equal(r.ok, false, `aceitou SQL que deveria recusar:\n${sql}`);
    assert.match(r.stderr, typeof re === 'string' ? new RegExp(re) : re);
  };
  const accepts = (sql: string): void => {
    const r = db.run(sql);
    assert.equal(r.ok, true, `recusou SQL válido:\n${r.stderr}\n${sql}`);
  };
  const session = (userId: string, hash: string, family = 'gen_random_uuid()', expires = `now() + interval '30 days'`): string =>
    db.scalar(`insert into user_sessions (user_id, refresh_token_hash, family_id, expires_at) values ('${userId}', '${hash}', ${family}, ${expires}) returning id`);
  const rotate = (oldHash: string, newHash: string): string[] =>
    db.rows(`select outcome, r_user_id, r_session_id, r_family_id from auth_rotate_session('${oldHash}', '${newHash}', now() + interval '30 days', '203.0.113.5', 'teste')`)[0] ?? [];

  describe('CPF protegido', () => {
    it('índice cego precisa ser HMAC hexadecimal de 64 caracteres, e vem sempre junto do valor cifrado', () => {
      const u = fx.user();
      rejects(`update users set cpf_hash='12345678909', cpf_encrypted='v1.x' where id='${u}'`, 'users_cpf_hash_format_check');
      rejects(`update users set cpf_hash='${'A'.repeat(64)}', cpf_encrypted='v1.x' where id='${u}'`, 'users_cpf_hash_format_check');
      rejects(`update users set cpf_hash='${'a'.repeat(64)}' where id='${u}'`, 'users_cpf_pair_check');
      rejects(`update users set cpf_encrypted='v1.x' where id='${u}'`, 'users_cpf_pair_check');
      accepts(`update users set cpf_hash='${'b'.repeat(64)}', cpf_encrypted='v1.x' where id='${u}'`);
    });
    it('não existe mais coluna "cpf" em texto puro', () => {
      assert.equal(db.scalar(`select count(*) from information_schema.columns where table_name='users' and column_name='cpf'`), '0');
    });
  });

  describe('sessões e tokens: constraints', () => {
    it('motivo de revogação é restrito e anda junto com a data', () => {
      const s = session(fx.user(), uniq('h'));
      rejects(`update user_sessions set revoked_at=now() where id='${s}'`, 'user_sessions_revoked_pair_check');
      rejects(`update user_sessions set revoked_at=now(), revoked_reason='QUALQUER' where id='${s}'`, 'user_sessions_revoked_reason_check');
      accepts(`update user_sessions set revoked_at=now(), revoked_reason='LOGOUT' where id='${s}'`);
    });
    it('token: hash único, validade futura, apagado junto com o usuário', () => {
      const u = fx.user();
      const h = uniq('t');
      accepts(`insert into auth_tokens (user_id, type, token_hash, expires_at) values ('${u}', 'PASSWORD_RESET', '${h}', now() + interval '1 hour')`);
      rejects(`insert into auth_tokens (user_id, type, token_hash, expires_at) values ('${u}', 'PASSWORD_RESET', '${h}', now() + interval '1 hour')`, 'auth_tokens_token_hash_key');
      rejects(`insert into auth_tokens (user_id, type, token_hash, expires_at) values ('${u}', 'PASSWORD_RESET', '${uniq('t')}', now() - interval '1 hour')`, 'auth_tokens_expiry_check');
      accepts(`delete from users where id='${u}'`);
      assert.equal(db.scalar(`select count(*) from auth_tokens where token_hash='${h}'`), '0');
    });
  });

  describe('tokens de uso único', () => {
    const issue = (u: string, type: string, h: string, interval = '1 hour'): void => {
      db.scalar(`select auth_issue_token('${u}', '${type}', '${h}', now() + interval '${interval}')`);
    };
    const consume = (h: string, type: string): string => db.scalar(`select coalesce(auth_consume_token('${h}', '${type}')::text, 'NULL')`);

    it('consome uma única vez e só do tipo certo', () => {
      const u = fx.user();
      const h = uniq('t');
      issue(u, 'EMAIL_VERIFICATION', h);
      assert.equal(consume(h, 'PASSWORD_RESET'), 'NULL');
      assert.equal(consume(h, 'EMAIL_VERIFICATION'), u);
      assert.equal(consume(h, 'EMAIL_VERIFICATION'), 'NULL');
    });
    it('token expirado ou desconhecido não é consumido', () => {
      const u = fx.user();
      const h = uniq('t');
      db.scalar(`insert into auth_tokens (user_id, type, token_hash, created_at, expires_at) values ('${u}', 'PASSWORD_RESET', '${h}', now() - interval '2 hours', now() - interval '1 hour') returning 1`);
      assert.equal(consume(h, 'PASSWORD_RESET'), 'NULL');
      assert.equal(consume('nao-existe', 'PASSWORD_RESET'), 'NULL');
    });
    it('emitir um token novo invalida o anterior ainda não usado (só o último vale)', () => {
      const u = fx.user();
      const a = uniq('a');
      const b = uniq('b');
      issue(u, 'PASSWORD_RESET', a);
      issue(u, 'PASSWORD_RESET', b);
      assert.equal(consume(a, 'PASSWORD_RESET'), 'NULL');
      assert.equal(consume(b, 'PASSWORD_RESET'), u);
    });
    it('emitir tipo diferente não invalida o outro tipo', () => {
      const u = fx.user();
      const v = uniq('v');
      issue(u, 'EMAIL_VERIFICATION', v);
      issue(u, 'PASSWORD_RESET', uniq('r'));
      assert.equal(consume(v, 'EMAIL_VERIFICATION'), u);
    });
    it('concorrência: dois consumos simultâneos do mesmo token, só um vence', async () => {
      const u = fx.user();
      const h = uniq('race');
      issue(u, 'PASSWORD_RESET', h);
      const a = db.runAsync(`begin; select coalesce(auth_consume_token('${h}', 'PASSWORD_RESET')::text, 'NULL'); select pg_sleep(1); commit;`);
      await sleep(300);
      const b = db.runAsync(`select coalesce(auth_consume_token('${h}', 'PASSWORD_RESET')::text, 'NULL')`);
      const [ra, rb] = await Promise.all([a, b]);
      const outs = [ra.stdout.split('\n')[0], rb.stdout.split('\n')[0]];
      assert.deepEqual(outs.sort(), [u, 'NULL'].sort());
    });
  });

  describe('rotação de refresh token', () => {
    it('rotaciona: revoga o antigo (ROTATED), cria o novo na mesma família e liga um ao outro', () => {
      const u = fx.user();
      const old = uniq('old');
      const oldId = session(u, old);
      const fam = db.scalar(`select family_id from user_sessions where id='${oldId}'`);
      const [outcome, uid, newId, family] = rotate(old, 'new-1');
      assert.equal(outcome, 'rotated');
      assert.equal(uid, u);
      assert.equal(family, fam);
      assert.notEqual(newId, oldId);
      const [reason, replaced, used] = db.rows(`select revoked_reason, replaced_by_id, (last_used_at is not null)::text from user_sessions where id='${oldId}'`)[0] ?? [];
      assert.equal(reason, 'ROTATED');
      assert.equal(replaced, newId);
      assert.equal(used, 'true');
      assert.equal(db.scalar(`select (revoked_at is null)::text from user_sessions where id='${newId}'`), 'true');
      assert.equal(db.scalar(`select host(ip_address) from user_sessions where id='${newId}'`), '203.0.113.5');
    });

    it('encadeia várias rotações na mesma família', () => {
      const u = fx.user();
      session(u, 'c-0');
      assert.equal(rotate('c-0', 'c-1')[0], 'rotated');
      assert.equal(rotate('c-1', 'c-2')[0], 'rotated');
      assert.equal(rotate('c-2', 'c-3')[0], 'rotated');
      assert.equal(db.scalar(`select count(distinct family_id) from user_sessions where user_id='${u}'`), '1');
      assert.equal(db.scalar(`select count(*) from user_sessions where user_id='${u}' and revoked_at is null`), '1');
    });

    it('reuso de token já rotacionado revoga TODA a família (inclusive o token mais novo)', () => {
      const u = fx.user();
      session(u, 'r-0');
      assert.equal(rotate('r-0', 'r-1')[0], 'rotated');
      const reuse = rotate('r-0', 'r-evil');
      assert.equal(reuse[0], 'reused');
      assert.equal(reuse[1], u);
      assert.equal(db.scalar(`select count(*) from user_sessions where user_id='${u}' and revoked_at is null`), '0');
      assert.equal(db.scalar(`select revoked_reason from user_sessions where refresh_token_hash='r-1'`), 'REUSE_DETECTED');
      assert.equal(rotate('r-1', 'r-2')[0], 'invalid', 'o token novo também deixou de valer');
    });

    it('reuso numa família não afeta outras sessões do mesmo usuário', () => {
      const u = fx.user();
      session(u, 'f1-0');
      session(u, 'f2-0');
      rotate('f1-0', 'f1-1');
      assert.equal(rotate('f1-0', 'x')[0], 'reused');
      assert.equal(rotate('f2-0', 'f2-1')[0], 'rotated');
    });

    it('token desconhecido, expirado ou revogado por logout é inválido (sem derrubar outras sessões)', () => {
      const u = fx.user();
      assert.equal(rotate('nao-existe', 'x')[0], 'invalid');
      db.scalar(`insert into user_sessions (user_id, refresh_token_hash, created_at, expires_at) values ('${u}', 'exp-0', now() - interval '2 days', now() - interval '1 day') returning 1`);
      assert.equal(rotate('exp-0', 'x')[0], 'invalid');
      const a = session(u, 'lo-0');
      session(u, 'outra-0');
      db.scalar(`update user_sessions set revoked_at=now(), revoked_reason='LOGOUT' where id='${a}' returning 1`);
      assert.equal(rotate('lo-0', 'x')[0], 'invalid');
      assert.equal(rotate('outra-0', 'outra-1')[0], 'rotated');
    });

    it('usuário que deixou de estar ATIVO não rotaciona e perde a família', () => {
      const u = fx.user();
      session(u, 'ina-0');
      db.scalar(`update users set status='SUSPENDED' where id='${u}' returning 1`);
      assert.equal(rotate('ina-0', 'ina-1')[0], 'invalid');
      assert.equal(db.scalar(`select revoked_reason from user_sessions where refresh_token_hash='ina-0'`), 'USER_INACTIVE');
      assert.equal(db.scalar(`select count(*) from user_sessions where refresh_token_hash='ina-1'`), '0');
    });

    it('concorrência: duas rotações simultâneas do mesmo token, nunca duas "rotated"', async () => {
      const u = fx.user();
      session(u, 'race-0');
      const a = db.runAsync(`begin; select outcome from auth_rotate_session('race-0', 'race-a', now() + interval '1 day', null, null); select pg_sleep(1); commit;`);
      await sleep(300);
      const b = db.runAsync(`select outcome from auth_rotate_session('race-0', 'race-b', now() + interval '1 day', null, null)`);
      const [ra, rb] = await Promise.all([a, b]);
      assert.equal(ra.ok && rb.ok, true, ra.stderr + rb.stderr);
      assert.equal(ra.stdout.split('\n')[0], 'rotated');
      assert.equal(rb.stdout.split('\n')[0], 'reused');
      assert.equal(db.scalar(`select count(*) from user_sessions where user_id='${u}' and revoked_at is null`), '0');
    });
  });

  describe('revogação em massa e bloqueio por falhas', () => {
    it('revoga todas as sessões abertas, poupando uma se pedido', () => {
      const u = fx.user();
      const keep = session(u, uniq('k'));
      session(u, uniq('k'));
      session(u, uniq('k'));
      assert.equal(db.scalar(`select auth_revoke_user_sessions('${u}', 'PASSWORD_CHANGED', '${keep}')`), '2');
      assert.equal(db.scalar(`select count(*) from user_sessions where user_id='${u}' and revoked_at is null`), '1');
      assert.equal(db.scalar(`select auth_revoke_user_sessions('${u}', 'LOGOUT_ALL')`), '1');
      assert.equal(db.scalar(`select auth_revoke_user_sessions('${u}', 'LOGOUT_ALL')`), '0');
      session(u, uniq('k'));
      rejects(`select auth_revoke_user_sessions('${u}', 'MOTIVO_INVENTADO')`, 'user_sessions_revoked_reason_check');
    });

    it('bloqueia a conta ao atingir o máximo de falhas e zera o contador', () => {
      const u = fx.user();
      const fail = (): string => db.scalar(`select coalesce(auth_register_failed_login('${u}', 3, 15)::text, 'NULL')`);
      assert.equal(fail(), 'NULL');
      assert.equal(fail(), 'NULL');
      assert.equal(db.scalar(`select failed_login_count from users where id='${u}'`), '2');
      assert.notEqual(fail(), 'NULL');
      assert.equal(db.scalar(`select failed_login_count from users where id='${u}'`), '0');
      assert.equal(db.scalar(`select (locked_until > now() + interval '14 minutes' and locked_until < now() + interval '16 minutes')::text from users where id='${u}'`), 'true');
    });

    it('usuário inexistente não gera erro', () => {
      assert.equal(db.scalar(`select coalesce(auth_register_failed_login(gen_random_uuid(), 3, 15)::text, 'NULL')`), 'NULL');
    });
  });
});
