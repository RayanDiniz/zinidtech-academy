import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { data, errs, req, setup } from '../helpers/api.ts';
import { brasiliaToday } from '../../src/modules/admin/service.ts';
import { EMPTY_DASHBOARD } from '../helpers/admin-fakes.ts';

const ROUTES: [string, string, unknown?][] = [
  ['GET', '/admin/dashboard'],
  ['GET', '/admin/reports/sales'],
  ['GET', '/admin/audit-logs'],
];

describe('Painel: acesso', () => {
  it('sem login → 401; aluno → 403; nada é executado', async () => {
    const { h, S } = await setup();
    for (const [m, p, b] of ROUTES) {
      assert.equal((await req(h, m, p, b)).status, 401, `${m} ${p}`);
      assert.equal((await req(h, m, p, b, S)).status, 403, `${m} ${p}`);
    }
    assert.equal(h.metrics.dashboardCalls.length, 0);
  });

  it('todas as rotas do painel estão no OpenAPI', async () => {
    const { h } = await setup();
    const paths = Object.keys((h.openapi as any).paths);
    for (const p of ['/api/v1/admin/dashboard', '/api/v1/admin/reports/sales', '/api/v1/admin/audit-logs']) {
      assert.ok(paths.includes(p), p);
    }
  });
});

describe('Painel: dashboard e relatório', () => {
  it('devolve os números e consulta com a hora do servidor', async () => {
    const { h, A } = await setup();
    h.metrics.dashboardData = { ...EMPTY_DASHBOARD, sales: { ...EMPTY_DASHBOARD.sales, revenueCents: 12345 } };
    const r = await req(h, 'GET', '/admin/dashboard', undefined, A);
    assert.equal(r.status, 200);
    assert.equal(data(r).sales.revenueCents, 12345);
    assert.deepEqual(data(r).supportTickets, { open: 0 }, 'pedidos de suporte em aberto vêm do módulo de suporte');
    assert.equal(h.metrics.dashboardCalls[0]?.getTime(), h.clock.t);
  });

  it('relatório: padrão de 30 dias por dia, no horário de Brasília', async () => {
    const { h, A } = await setup();
    const r = await req(h, 'GET', '/admin/reports/sales', undefined, A);
    assert.equal(r.status, 200);
    // relógio do teste: 2026-01-01 12:00 UTC (09:00 em Brasília)
    assert.deepEqual(h.metrics.reportCalls[0], { from: '2025-12-03', to: '2026-01-01', group: 'day' });
  });

  it('"hoje" respeita Brasília: 01:00 UTC ainda é o dia anterior', () => {
    assert.equal(brasiliaToday(new Date(Date.UTC(2026, 0, 1, 1, 0, 0))), '2025-12-31');
    assert.equal(brasiliaToday(new Date(Date.UTC(2026, 0, 1, 3, 0, 0))), '2026-01-01');
  });

  it('relatório: parâmetros repassados; groupBy=month', async () => {
    const { h, A } = await setup();
    const r = await req(h, 'GET', '/admin/reports/sales?from=2025-01-01&to=2025-12-31&groupBy=month', undefined, A);
    assert.equal(r.status, 200);
    assert.deepEqual(h.metrics.reportCalls[0], { from: '2025-01-01', to: '2025-12-31', group: 'month' });
  });

  it('relatório: datas e agrupamento inválidos → 422 sem consultar', async () => {
    const { h, A } = await setup();
    for (const [qs, field] of [['from=2025-13-01', 'from'], ['to=ontem', 'to'], ['from=2025-02-30&to=2025-03-01', 'from'], ['groupBy=year', 'groupBy'], ['from=2025-05-02&to=2025-05-01', 'to'], ['from=2020-01-01&to=2025-12-31', 'from']] as const) {
      const r = await req(h, 'GET', `/admin/reports/sales?${qs}`, undefined, A);
      assert.equal(r.status, 422, qs);
      assert.ok(field in errs(r), `${qs} → ${JSON.stringify(errs(r))}`);
    }
    assert.equal(h.metrics.reportCalls.length, 0);
  });

  it('por dia o limite é 366 dias; por mês chega a 5 anos', async () => {
    const { h, A } = await setup();
    assert.equal((await req(h, 'GET', '/admin/reports/sales?from=2024-01-01&to=2024-12-31', undefined, A)).status, 200); // 366 dias
    assert.equal((await req(h, 'GET', '/admin/reports/sales?from=2024-01-01&to=2025-01-01', undefined, A)).status, 422); // 367
    assert.equal((await req(h, 'GET', '/admin/reports/sales?from=2021-01-01&to=2025-12-31&groupBy=month', undefined, A)).status, 200);
  });
});

describe('Painel: auditoria', () => {
  it('lista com filtros e não tem rota de escrita', async () => {
    const { h, A, admin } = await setup();
    h.metrics.audit = [
      { id: 'a1', actorUserId: admin.id, action: 'catalog.course_published', entityType: 'course', entityId: 'c1', metadata: { slug: 'x' }, ip: '203.0.113.7', createdAt: new Date(h.clock.t) },
      { id: 'a2', actorUserId: null, action: 'auth.login', entityType: 'user', entityId: null, metadata: {}, ip: null, createdAt: new Date(h.clock.t) },
    ];
    const all = await req(h, 'GET', '/admin/audit-logs', undefined, A);
    assert.equal(all.status, 200);
    assert.equal(data(all).length, 2);
    assert.equal(all.body?.meta.total, 2);
    const f = await req(h, 'GET', `/admin/audit-logs?action=catalog.course_published&entityType=course&actorUserId=${admin.id}`, undefined, A);
    assert.equal(data(f).length, 1);
    assert.equal(data(f)[0].createdAt, new Date(h.clock.t).toISOString());
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await req(h, m, '/admin/audit-logs', {}, A);
      assert.ok(r.status === 404 || r.status === 405, `${m} → ${r.status}`);
    }
  });

  it('filtros inválidos → 422', async () => {
    const { h, A } = await setup();
    for (const qs of ['actorUserId=abc', 'action=' + encodeURIComponent("x'; drop table"), 'pageSize=500']) assert.equal((await req(h, 'GET', `/admin/audit-logs?${qs}`, undefined, A)).status, 422, qs);
    assert.equal(h.metrics.auditCalls.length, 0);
  });
});
