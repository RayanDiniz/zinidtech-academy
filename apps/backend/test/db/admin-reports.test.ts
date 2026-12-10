import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco do painel não executados';
const NOW = '2026-06-15 12:00:00+00';

describe('banco: números do painel (migração 0007)', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;
  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  const dash = () => JSON.parse(db.scalar(`select admin_dashboard('${NOW}'::timestamptz)::text`));
  const report = (from: string, to: string, group = 'day') => JSON.parse(db.scalar(`select admin_sales_report('${from}'::date, '${to}'::date, '${group}')::text`));

  /** Pedido com um item de curso. Devolve o id do pedido. */
  function sale(userId: string, courseId: string, o: { total?: number; status?: string; paidAt?: string | null; expiresAt?: string | null } = {}): string {
    const total = o.total ?? 10000;
    const paidAt = o.paidAt === undefined ? (o.status === 'PENDING' ? null : '2026-06-10 15:00:00+00') : o.paidAt;
    const expires = o.expiresAt ?? null;
    const id = db.scalar(
      `insert into orders (user_id, status, total_cents, paid_at, expires_at) values ('${userId}', '${o.status ?? 'PAID'}', ${total}, ${paidAt ? `'${paidAt}'` : 'null'}, ${expires ? `'${expires}'` : 'null'}) returning id`,
    );
    db.run(`insert into order_items (order_id, course_id, title_snapshot, unit_price_cents) values ('${id}', '${courseId}', 'x', ${total})`);
    return id;
  }

  it('banco vazio: tudo zero e listas vazias', () => {
    const d = dash();
    assert.equal(d.students.total, 0);
    assert.equal(d.sales.revenueCents, 0);
    assert.deepEqual(d.topCourses, []);
    const r = report('2026-06-01', '2026-06-30');
    assert.deepEqual(r.rows, []);
    assert.equal(r.totals.revenueCents, 0);
    assert.deepEqual(r.topCourses, []);
  });

  it('contagens de alunos: só papel STUDENT, sem apagados; novos em 30 dias', () => {
    const a = fx.user();
    const b = fx.user();
    fx.user({ role: 'ADMIN' });
    db.run(`update users set created_at = '2026-06-10 00:00:00+00' where id = '${a}'`);
    db.run(`update users set created_at = '2026-04-01 00:00:00+00', status = 'SUSPENDED' where id = '${b}'`);
    const gone = fx.user();
    db.run(`update users set status = 'DELETED', deleted_at = now() where id = '${gone}'`);
    const d = dash().students;
    assert.equal(d.total, 2, 'administrador e apagado ficam de fora');
    assert.equal(d.active >= 1, true);
    assert.equal(d.newLast30Days >= 1, true);
    assert.equal(db.scalar(`select count(*) from users u join roles r on r.id = u.role_id where r.code='STUDENT' and u.status='ACTIVE'`), String(d.active));
  });

  it('vendas: só PAID com valor entra no faturamento; gratuito, pendente, cancelado e reembolsado não', () => {
    const u = fx.user();
    const c = fx.course();
    sale(u, c, { total: 19699 });
    sale(u, c, { total: 5000, paidAt: '2026-04-01 10:00:00+00' });
    sale(u, c, { total: 0, status: 'PAID' });
    sale(u, c, { total: 7000, status: 'CANCELLED', paidAt: null });
    sale(u, c, { total: 8000, status: 'REFUNDED' });
    const s = dash().sales;
    assert.equal(s.paidOrders, 2);
    assert.equal(s.revenueCents, 24699);
    assert.equal(s.last30DaysOrders, 1, 'a venda de abril fica fora dos 30 dias');
    assert.equal(s.last30DaysCents, 19699);
    assert.equal(s.refundedOrders, 1);
    assert.equal(s.refundedCents, 8000);
  });

  it('pagamentos pendentes: só os dentro do prazo', () => {
    const u = fx.user();
    const c = fx.course();
    sale(u, c, { status: 'PENDING', total: 3000, expiresAt: '2026-06-16 12:00:00+00' });
    sale(u, c, { status: 'PENDING', total: 4000, expiresAt: '2026-06-14 12:00:00+00' });
    const p = dash().pendingPayments;
    assert.equal(p.orders, 1);
    assert.equal(p.cents, 3000);
  });

  it('matrículas, cursos, certificados e mensagens novas', () => {
    const u = fx.user();
    const c = fx.course();
    db.run(`update courses set status = 'PUBLISHED', published_at = now() where id = '${c}'`);
    fx.course();
    const e = fx.enrollment(u, c);
    const d1 = dash();
    assert.equal(d1.courses.published >= 1 && d1.courses.draft >= 1, true);
    assert.equal(d1.enrollments.total >= 1 && d1.enrollments.active >= 1, true);
    const r = db.run(`update enrollments set access_type = 'TEMPORARY', started_at = '2026-05-01 00:00:00+00', expires_at = '2026-06-01 00:00:00+00' where id = '${e}'`);
    assert.equal(r.ok, true, r.stderr);
    assert.equal(dash().enrollments.active, d1.enrollments.active - 1, 'vencida deixa de contar como ativa');
    assert.equal('contactMessages' in dash(), false, 'o painel da Academy não conta mensagens do institucional');
  });

  it('cursos mais vendidos: ordenados por vendas, no máximo 5, só vendas pagas', () => {
    const db2 = createTestDb();
    try {
      const f = fixtures(db2);
      const u = f.user();
      const courses = Array.from({ length: 6 }, () => f.course());
      const ins = (course: string, total: number, status = 'PAID') => {
        const o = db2.scalar(`insert into orders (user_id, status, total_cents, paid_at) values ('${u}', '${status}', ${total}, now()) returning id`);
        db2.run(`insert into order_items (order_id, course_id, title_snapshot, unit_price_cents) values ('${o}', '${course}', 'x', ${total})`);
      };
      courses.forEach((c, i) => {
        for (let k = 0; k <= i; k++) ins(c, 1000);
      });
      ins(courses[0] as string, 1000, 'CANCELLED');
      const top = JSON.parse(db2.scalar(`select (admin_dashboard('${NOW}'::timestamptz)->'topCourses')::text`));
      assert.equal(top.length, 5);
      assert.deepEqual(top.map((t: any) => t.sales), [6, 5, 4, 3, 2]);
      assert.equal(top[0].revenueCents, 6000);
    } finally {
      db2.drop();
    }
  });

  it('relatório por dia: agrupa no horário de Brasília e o último dia é inclusivo', () => {
    const db3 = createTestDb();
    try {
      const f = fixtures(db3);
      const u = f.user();
      const c = f.course();
      const mk = (paidAt: string, total: number, status = 'PAID') => {
        const o = db3.scalar(`insert into orders (user_id, status, total_cents, paid_at) values ('${u}', '${status}', ${total}, '${paidAt}') returning id`);
        db3.run(`insert into order_items (order_id, course_id, title_snapshot, unit_price_cents) values ('${o}', '${c}', 'x', ${total})`);
      };
      mk('2026-06-02 02:30:00+00', 1000); // 01/06 23:30 em Brasília
      mk('2026-06-02 12:00:00+00', 2000);
      mk('2026-06-30 23:00:00+00', 4000); // 30/06 20:00 em Brasília, dentro
      mk('2026-07-01 03:30:00+00', 8000); // 01/07 00:30 em Brasília, fora
      mk('2026-05-31 20:00:00+00', 16000); // 31/05, fora
      mk('2026-06-05 12:00:00+00', 500, 'REFUNDED');
      const r = JSON.parse(db3.scalar(`select admin_sales_report('2026-06-01'::date, '2026-06-30'::date, 'day')::text`));
      assert.deepEqual(r.rows.map((x: any) => [x.period, x.paidOrders, x.revenueCents]), [['2026-06-01', 1, 1000], ['2026-06-02', 1, 2000], ['2026-06-05', 0, 0], ['2026-06-30', 1, 4000]]);
      assert.equal(r.rows[2].refundedOrders, 1);
      assert.equal(r.rows[2].refundedCents, 500);
      assert.deepEqual(r.totals, { paidOrders: 3, revenueCents: 7000, refundedOrders: 1, refundedCents: 500 });
      assert.equal(r.topCourses[0].sales, 3);
      const m = JSON.parse(db3.scalar(`select admin_sales_report('2026-05-01'::date, '2026-07-31'::date, 'month')::text`));
      assert.deepEqual(m.rows.map((x: any) => [x.period, x.revenueCents]), [['2026-05', 16000], ['2026-06', 7000], ['2026-07', 8000]]);
    } finally {
      db3.drop();
    }
  });

  it('relatório não conta pedido gratuito, pendente nem cancelado', () => {
    const u = fx.user();
    const c = fx.course();
    sale(u, c, { total: 0, paidAt: '2026-03-10 10:00:00+00' });
    sale(u, c, { total: 900, status: 'PENDING', paidAt: null });
    sale(u, c, { total: 900, status: 'CANCELLED', paidAt: null });
    const r = report('2026-03-01', '2026-03-31');
    assert.deepEqual(r.rows, []);
    assert.equal(r.totals.paidOrders, 0);
  });
});
