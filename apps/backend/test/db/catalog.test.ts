import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco do catálogo não executados';

describe('banco: cursos, módulos, aulas e progresso (migração 0003)', { skip }, () => {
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
  const mod = (course: string, title = 'Módulo'): string => db.scalar(`select catalog_add_module('${course}', '${title}', null)`);
  const lesson = (m: string, over: { published?: boolean; required?: boolean } = {}): string => {
    const id = db.scalar(`select catalog_add_lesson('${m}', 'Aula', null, 'TEXT', null, 'conteúdo', 60, false, ${over.required ?? true})`);
    if (over.published !== false) db.run(`update lessons set status = 'PUBLISHED' where id = '${id}'`);
    return id;
  };
  const positions = (sql: string): string => db.rows(sql).map((r) => r[0]).join(',');

  it('as 7 categorias iniciais da especificação existem, na ordem, com slug válido', () => {
    const rows = db.rows('select name from categories where slug in (select slug from categories) order by sort_order').map((r) => r[0]);
    for (const name of ['Redes de computadores', 'Programação', 'Desenvolvimento web', 'Segurança da informação', 'Telecomunicações', 'Infraestrutura de TI', 'Sistemas operacionais']) {
      assert.ok(rows.includes(name), name);
    }
    assert.equal(db.scalar(`select count(*) from categories where sort_order between 1 and 7 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`), '7');
  });

  describe('promoção', () => {
    const upd = (c: string, set: string): string => `update courses set ${set} where id = '${c}'`;
    it('aceita promoção válida (preço menor, janela coerente) e sem promoção', () => {
      const c = fx.course();
      accepts(upd(c, `promo_price_cents = 9900, promo_starts_at = now(), promo_ends_at = now() + interval '7 days'`));
      accepts(upd(c, `promo_price_cents = 0`));
      accepts(upd(c, `promo_price_cents = null, promo_starts_at = null, promo_ends_at = null`));
    });
    it('recusa preço promocional >= cheio, negativo, janela invertida e campos soltos', () => {
      const c = fx.course();
      rejects(upd(c, 'promo_price_cents = 19900'), /courses_promo_check/);
      rejects(upd(c, 'promo_price_cents = 25000'), /courses_promo_check/);
      rejects(upd(c, 'promo_price_cents = -1'), /courses_promo_check/);
      rejects(upd(c, `promo_price_cents = 100, promo_starts_at = now(), promo_ends_at = now() - interval '1 day'`), /courses_promo_check/);
      rejects(upd(c, `promo_starts_at = now()`), /courses_promo_check/);
    });
    it('subir o preço cheio não derruba a regra; baixar abaixo da promoção é recusado', () => {
      const c = fx.course();
      accepts(upd(c, 'promo_price_cents = 10000'));
      accepts(upd(c, 'price_cents = 30000'));
      rejects(upd(c, 'price_cents = 9000'), /courses_promo_check/);
    });
  });

  describe('aula publicada precisa de conteúdo', () => {
    it('VIDEO sem referência e TEXT sem texto não publicam; rascunho e FILE sim', () => {
      const m = mod(fx.course());
      const ins = (cols: string, status: string, pos: number): string =>
        `insert into lessons (module_id, title, position, status, ${cols}) values ('${m}', 'A', ${pos}, '${status}'`;
      rejects(`${ins('type', 'PUBLISHED', 1)}, 'VIDEO')`, /lessons_published_content_check/);
      rejects(`${ins('type, video_ref', 'PUBLISHED', 1)}, 'VIDEO', '   ')`, /lessons_published_content_check/);
      rejects(`${ins('type', 'PUBLISHED', 1)}, 'TEXT')`, /lessons_published_content_check/);
      accepts(`${ins('type', 'DRAFT', 1)}, 'VIDEO')`);
      accepts(`${ins('type, video_ref', 'PUBLISHED', 2)}, 'VIDEO', 'ref-privada')`);
      accepts(`${ins('type, content', 'PUBLISHED', 3)}, 'TEXT', 'texto')`);
      accepts(`${ins('type', 'PUBLISHED', 4)}, 'FILE')`);
    });
    it('is_required nasce verdadeiro', () => {
      assert.equal(db.scalar(`select is_required from lessons where id = '${lesson(mod(fx.course()))}'`), 't');
    });
  });

  describe('posição atômica de módulos e aulas', () => {
    it('numera 1, 2, 3...; pai inexistente devolve NULL', () => {
      const c = fx.course();
      mod(c);
      mod(c);
      mod(c);
      assert.equal(positions(`select position from course_modules where course_id = '${c}' order by position`), '1,2,3');
      assert.equal(db.scalar(`select catalog_add_module('00000000-0000-4000-8000-000000000000', 'x', null) is null`), 't');
      assert.equal(db.scalar(`select catalog_add_lesson('00000000-0000-4000-8000-000000000000', 'x', null, 'TEXT', null, 'c', null, false, true) is null`), 't');
    });
    it('20 criações simultâneas de módulo e de aula não repetem nem pulam posição', async () => {
      const c = fx.course();
      const results = await Promise.all(Array.from({ length: 20 }, () => db.runAsync(`select catalog_add_module('${c}', 'M', null)`)));
      assert.ok(results.every((r) => r.ok), results.find((r) => !r.ok)?.stderr ?? "");
      assert.equal(positions(`select position from course_modules where course_id = '${c}' order by position`), Array.from({ length: 20 }, (_, i) => i + 1).join(','));
      const m = mod(fx.course());
      const l = await Promise.all(Array.from({ length: 20 }, () => db.runAsync(`select catalog_add_lesson('${m}', 'A', null, 'TEXT', null, 'c', null, false, true)`)));
      assert.ok(l.every((r) => r.ok), l.find((r) => !r.ok)?.stderr ?? "");
      assert.equal(positions(`select position from lessons where module_id = '${m}' order by position`), Array.from({ length: 20 }, (_, i) => i + 1).join(','));
    });
  });

  describe('reordenação', () => {
    it('reordena módulos e aulas; a lista tem de ter exatamente os itens', () => {
      const c = fx.course();
      const [a, b, d] = [mod(c, 'A'), mod(c, 'B'), mod(c, 'D')];
      assert.equal(db.scalar(`select catalog_reorder_modules('${c}', array['${d}','${a}','${b}']::uuid[])`), 't');
      assert.equal(db.rows(`select title from course_modules where course_id = '${c}' order by position`).map((r) => r[0]).join(''), 'DAB');
      const other = mod(fx.course());
      rejects(`select catalog_reorder_modules('${c}', array['${d}','${a}']::uuid[])`, /catalog_reorder_mismatch/);
      rejects(`select catalog_reorder_modules('${c}', array['${d}','${a}','${a}']::uuid[])`, /catalog_reorder_mismatch/);
      rejects(`select catalog_reorder_modules('${c}', array['${d}','${a}','${other}']::uuid[])`, /catalog_reorder_mismatch/);
      assert.equal(db.rows(`select title from course_modules where course_id = '${c}' order by position`).map((r) => r[0]).join(''), 'DAB', 'falha não altera nada');
      assert.equal(db.scalar(`select catalog_reorder_modules('00000000-0000-4000-8000-000000000000', array[]::uuid[])`), 'f');

      const m = mod(fx.course());
      const [l1, l2] = [lesson(m), lesson(m)];
      assert.equal(db.scalar(`select catalog_reorder_lessons('${m}', array['${l2}','${l1}']::uuid[])`), 't');
      assert.equal(db.scalar(`select position from lessons where id = '${l2}'`), '1');
      rejects(`select catalog_reorder_lessons('${m}', array['${l2}']::uuid[])`, /catalog_reorder_mismatch/);
      assert.equal(db.scalar(`select catalog_reorder_lessons('${mod(fx.course())}', array[]::uuid[])`), 't', 'módulo sem aulas aceita lista vazia');
    });
    it('reordenar enquanto outro cria módulo: ou a lista confere ou é recusada, nunca corrompe', async () => {
      const c = fx.course();
      const ids = [mod(c), mod(c), mod(c)];
      const rev = `array['${[...ids].reverse().join("','")}']::uuid[]`;
      const rs = await Promise.all([
        db.runAsync(`select catalog_reorder_modules('${c}', ${rev})`),
        db.runAsync(`select catalog_add_module('${c}', 'novo', null)`),
        db.runAsync(`select catalog_reorder_modules('${c}', ${rev})`),
      ]);
      assert.ok(rs[1]?.ok);
      const pos = positions(`select position from course_modules where course_id = '${c}' order by position`);
      assert.match(pos, /^1,2,3,4$/);
      for (const r of [rs[0], rs[2]]) assert.ok(r?.ok || /catalog_reorder_mismatch/.test(r?.stderr ?? ''), r?.stderr);
    });
  });

  describe('exclusão protege o histórico de progresso', () => {
    it('aula (e módulo) com progresso não podem ser apagados; sem progresso podem', () => {
      const c = fx.course();
      const m = mod(c);
      const l = lesson(m);
      const l2 = lesson(m);
      const e = fx.enrollment(fx.user(), c);
      assert.equal(db.scalar(`select progress_record('${e}', (select user_id from enrollments where id = '${e}'), '${l}', 10, null)`), 'ok');
      rejects(`delete from lessons where id = '${l}'`, /lesson_has_progress/);
      rejects(`delete from course_modules where id = '${m}'`, /lesson_has_progress/);
      accepts(`delete from lessons where id = '${l2}'`);
      assert.equal(db.scalar(`select count(*) from lesson_progress where lesson_id = '${l}'`), '1');
      const empty = mod(fx.course());
      lesson(empty);
      accepts(`delete from course_modules where id = '${empty}'`);
    });
  });

  describe('progress_record', () => {
    function setup() {
      const c = fx.course();
      const m = mod(c);
      const l = lesson(m);
      const u = fx.user();
      const e = fx.enrollment(u, c);
      return { c, m, l, u, e };
    }
    const rec = (e: string, u: string, l: string, pos: string, complete: string): string => db.scalar(`select progress_record('${e}', '${u}', '${l}', ${pos}, ${complete})`);

    it('registra início e posição; reenviar atualiza sem duplicar; NULL não altera', () => {
      const { l, u, e } = setup();
      assert.equal(rec(e, u, l, '30', 'null'), 'ok');
      assert.equal(rec(e, u, l, '95', 'null'), 'ok');
      assert.equal(db.scalar(`select count(*) from lesson_progress where enrollment_id = '${e}'`), '1');
      assert.equal(db.scalar(`select last_position_seconds from lesson_progress where enrollment_id = '${e}'`), '95');
      assert.equal(rec(e, u, l, 'null', 'null'), 'ok');
      assert.equal(db.scalar(`select last_position_seconds from lesson_progress where enrollment_id = '${e}'`), '95');
      assert.equal(db.scalar(`select completed_at is null from lesson_progress where enrollment_id = '${e}'`), 't');
    });
    it('concluir mantém a data da primeira conclusão; reabrir limpa; concluir sem registro prévio cria', () => {
      const { l, u, e, m } = setup();
      assert.equal(rec(e, u, l, 'null', 'true'), 'ok');
      const first = db.scalar(`select completed_at from lesson_progress where enrollment_id = '${e}' and lesson_id = '${l}'`);
      db.run('select pg_sleep(0.05)');
      assert.equal(rec(e, u, l, '5', 'true'), 'ok');
      assert.equal(db.scalar(`select completed_at from lesson_progress where enrollment_id = '${e}' and lesson_id = '${l}'`), first);
      assert.equal(rec(e, u, l, 'null', 'false'), 'ok');
      assert.equal(db.scalar(`select completed_at is null from lesson_progress where enrollment_id = '${e}' and lesson_id = '${l}'`), 't');
      assert.ok(m);
    });
    it('no_access: matrícula de outro usuário, inexistente, suspensa, cancelada ou expirada', () => {
      const { l, u, e, c } = setup();
      assert.equal(rec(e, fx.user(), l, '1', 'null'), 'no_access');
      assert.equal(rec('00000000-0000-4000-8000-000000000000', u, l, '1', 'null'), 'no_access');
      for (const st of ['SUSPENDED', 'CANCELLED', 'EXPIRED']) {
        const u2 = fx.user();
        const e2 = fx.enrollment(u2, c, st);
        assert.equal(rec(e2, u2, l, '1', 'null'), 'no_access', st);
      }
      const u3 = fx.user();
      const { itemId } = fx.order(u3, c);
      const e3 = db.scalar(
        `insert into enrollments (user_id, course_id, order_item_id, source, status, access_type, started_at, expires_at)
         values ('${u3}', '${c}', '${itemId}', 'PAYMENT', 'ACTIVE', 'TEMPORARY', now() - interval '40 days', now() - interval '10 days') returning id`,
      );
      assert.equal(rec(e3, u3, l, '1', 'null'), 'no_access', 'expirada por data, mesmo com status ACTIVE');
      assert.equal(db.scalar(`select count(*) from lesson_progress where lesson_id = '${l}'`), '0', 'nenhuma recusa gravou progresso');
    });
    it('no_lesson: aula em rascunho, de outro curso ou inexistente', () => {
      const { u, e, m } = setup();
      const draft = lesson(m, { published: false });
      const foreign = lesson(mod(fx.course()));
      assert.equal(rec(e, u, draft, '1', 'null'), 'no_lesson');
      assert.equal(rec(e, u, foreign, '1', 'null'), 'no_lesson');
      assert.equal(rec(e, u, '00000000-0000-4000-8000-000000000000', '1', 'null'), 'no_lesson');
    });
    it('posição negativa é recusada pelo banco', () => {
      const { l, u, e } = setup();
      rejects(`select progress_record('${e}', '${u}', '${l}', -5, null)`, /lesson_progress_position_check/);
    });
    it('10 gravações simultâneas da mesma aula geram uma só linha', async () => {
      const { l, u, e } = setup();
      const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => db.runAsync(`select progress_record('${e}', '${u}', '${l}', ${i}, ${i % 2 === 0 ? 'true' : 'null'})`)));
      assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? "");
      assert.equal(db.scalar(`select count(*) from lesson_progress where enrollment_id = '${e}'`), '1');
    });
  });
});
