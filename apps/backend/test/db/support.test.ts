import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco do suporte não executados';
const NOW = '2026-06-15 12:00:00+00';
const LATER = '2026-06-15 13:00:00+00';

describe('banco: suporte ao aluno (migração 0008)', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;
  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  const open = (user: string, o: { category?: string; subject?: string; body?: string; max?: number; now?: string } = {}): string[] =>
    db.rows(`select * from support_open_ticket('${user}', '${o.category ?? 'OTHER'}', '${o.subject ?? 'Assunto de teste'}', '${o.body ?? 'Mensagem de teste'}', ${o.max ?? 5}, '${o.now ?? NOW}')`)[0] as string[];
  const add = (ticket: string, author: string, staff: boolean, body = 'Resposta de teste', now = LATER): string =>
    db.scalar(`select support_add_message('${ticket}', '${author}', ${staff}, '${body}', '${now}')`);
  const status = (ticket: string): string => db.scalar(`select status from support_tickets where id='${ticket}'`);

  it('abre o chamado com a primeira mensagem, em aberto, atribuído ao aluno', () => {
    const u = fx.user();
    const [outcome, id] = open(u, { category: 'CERTIFICATE' });
    assert.equal(outcome, 'created');
    assert.equal(status(id as string), 'OPEN');
    assert.equal(db.scalar(`select category from support_tickets where id='${id}'`), 'CERTIFICATE');
    assert.equal(db.scalar(`select count(*) from support_messages where ticket_id='${id}' and from_staff = false and author_user_id='${u}'`), '1');
  });

  it('usuário inexistente ou inativo → no_user, sem gravar nada', () => {
    const before = db.scalar('select count(*) from support_tickets');
    assert.equal(open('00000000-0000-4000-8000-000000000001')[0], 'no_user');
    const u = fx.user();
    db.run(`update users set status = 'SUSPENDED' where id = '${u}'`);
    assert.equal(open(u)[0], 'no_user');
    assert.equal(db.scalar('select count(*) from support_tickets'), before);
  });

  it('limite de pedidos em aberto: conta OPEN e ANSWERED, não conta CLOSED', () => {
    const u = fx.user();
    const ids = [1, 2, 3].map(() => open(u, { max: 3 })[1] as string);
    assert.equal(open(u, { max: 3 })[0], 'too_many_open');
    add(ids[0] as string, u, true); // ANSWERED continua contando
    assert.equal(open(u, { max: 3 })[0], 'too_many_open');
    db.run(`update support_tickets set status='CLOSED', closed_at = now() where id = '${ids[0]}'`);
    assert.equal(open(u, { max: 3 })[0], 'created');
    assert.equal(open(fx.user(), { max: 3 })[0], 'created', 'o limite é por aluno');
  });

  it('dois envios simultâneos não passam do limite', async () => {
    const u = fx.user();
    const sql = `select outcome from support_open_ticket('${u}', 'OTHER', 'Simultâneo', 'Mensagem', 1, now())`;
    const [a, b] = await Promise.all([db.runAsync(sql), db.runAsync(sql)]);
    assert.equal(a.ok && b.ok, true, a.stderr + b.stderr);
    assert.deepEqual([a.stdout.trim(), b.stdout.trim()].sort(), ['created', 'too_many_open']);
    assert.equal(db.scalar(`select count(*) from support_tickets where user_id='${u}'`), '1');
  });

  it('resposta da equipe → ANSWERED; mensagem do aluno → OPEN; atualiza a data da última mensagem', () => {
    const u = fx.user();
    const staff = fx.user({ role: 'ADMIN' });
    const id = open(u)[1] as string;
    assert.equal(add(id, staff, true), 'ok');
    assert.equal(status(id), 'ANSWERED');
    assert.equal(db.scalar(`select last_message_at = '${LATER}' from support_tickets where id='${id}'`), 't');
    assert.equal(add(id, u, false, 'Obrigado', '2026-06-15 14:00:00+00'), 'ok');
    assert.equal(status(id), 'OPEN');
    assert.deepEqual(db.rows(`select from_staff from support_messages where ticket_id='${id}' order by created_at`).map((r) => r[0]), ['f', 't', 'f']);
  });

  it('o aluno só escreve no próprio chamado; chamado inexistente → not_found', () => {
    const owner = fx.user();
    const other = fx.user();
    const id = open(owner)[1] as string;
    assert.equal(add(id, other, false), 'not_found');
    assert.equal(add('00000000-0000-4000-8000-000000000001', owner, false), 'not_found');
    assert.equal(db.scalar(`select count(*) from support_messages where ticket_id='${id}'`), '1');
  });

  it('chamado encerrado não recebe mensagem de ninguém; ao reabrir volta a receber', () => {
    const u = fx.user();
    const staff = fx.user({ role: 'ADMIN' });
    const id = open(u)[1] as string;
    db.run(`update support_tickets set status='CLOSED', closed_at = now() where id = '${id}'`);
    assert.equal(add(id, u, false), 'closed');
    assert.equal(add(id, staff, true), 'closed');
    assert.equal(db.scalar(`select count(*) from support_messages where ticket_id='${id}'`), '1');
    db.run(`update support_tickets set status='OPEN', closed_at = null where id = '${id}'`);
    assert.equal(add(id, u, false), 'ok');
  });

  it('restrições: assunto 3–120, mensagem 2–4000, encerrado exige data de encerramento', () => {
    const u = fx.user();
    const ticket = (subject: string) => `insert into support_tickets (user_id, category, subject) values ('${u}', 'OTHER', '${subject}')`;
    assert.equal(db.run(ticket('ab')).ok, false);
    assert.equal(db.run(ticket('a'.repeat(121))).ok, false);
    assert.equal(db.run(ticket('abc')).ok, true);
    const id = db.scalar(`select id from support_tickets where user_id='${u}' limit 1`);
    assert.equal(db.run(`insert into support_messages (ticket_id, from_staff, body) values ('${id}', false, 'a')`).ok, false);
    assert.equal(db.run(`insert into support_messages (ticket_id, from_staff, body) values ('${id}', false, '${'a'.repeat(4001)}')`).ok, false);
    assert.equal(db.run(`update support_tickets set status='CLOSED' where id='${id}'`).ok, false, 'CLOSED sem closed_at');
    assert.equal(db.run(`update support_tickets set closed_at = now() where id='${id}'`).ok, false, 'closed_at com status aberto');
  });

  it('categorias e status inválidos são recusados; apagar o aluno com chamados é recusado; apagar o chamado apaga as mensagens', () => {
    const u = fx.user();
    assert.equal(db.run(`insert into support_tickets (user_id, category, subject) values ('${u}', 'INVALIDA', 'Assunto')`).ok, false);
    const id = open(u)[1] as string;
    const del = db.run(`delete from users where id = '${u}'`);
    assert.equal(del.ok, false);
    assert.match(del.stderr, /support_tickets_user_id_fkey/);
    db.run(`delete from support_tickets where id = '${id}'`);
    assert.equal(db.scalar(`select count(*) from support_messages where ticket_id='${id}'`), '0');
  });

  it('apagar a conta de quem respondeu mantém a mensagem, sem autor', () => {
    const u = fx.user();
    const staff = fx.user({ role: 'ADMIN' });
    const id = open(u)[1] as string;
    add(id, staff, true);
    assert.equal(db.run(`delete from users where id = '${staff}'`).ok, true);
    assert.equal(db.scalar(`select count(*) from support_messages where ticket_id='${id}' and from_staff and author_user_id is null`), '1');
  });

  it('updated_at muda sozinho em qualquer alteração do chamado', () => {
    const u = fx.user();
    const id = open(u)[1] as string;
    const t0 = db.scalar(`select updated_at from support_tickets where id='${id}'`);
    db.run(`select pg_sleep(0.05)`);
    add(id, u, false, 'Mais uma', '2026-06-16 12:00:00+00');
    assert.notEqual(db.scalar(`select updated_at from support_tickets where id='${id}'`), t0);
  });
});
