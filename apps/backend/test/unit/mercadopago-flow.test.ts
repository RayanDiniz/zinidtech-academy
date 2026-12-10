import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { API, data, PASS, req, setup } from '../helpers/api.ts';
import { createMercadoPagoGateway } from '../../src/payments/mercadopago/gateway.ts';
import type { HttpRequest, HttpResponse } from '../../src/payments/inter/transport.ts';

const SECRET = 'segredo-de-teste-do-webhook-123456';

/** Mercado Pago (API Orders) simulado: guarda orders e responde no formato documentado. */
function fakeMp() {
  const orders = new Map<string, { status: string; detail: string; amount: string; updated: string }>();
  let n = 0;
  const calls: HttpRequest[] = [];
  const j = (status: number, body: unknown): HttpResponse => ({ status, body: JSON.stringify(body) });
  const transport = async (r: HttpRequest): Promise<HttpResponse> => {
    calls.push(r);
    const u = new URL(r.url);
    if (r.method === 'POST' && u.pathname === '/v1/orders') {
      const b = JSON.parse(r.body as string);
      const id = `ORD01TESTE${String(++n).padStart(16, '0')}`;
      orders.set(id, { status: 'action_required', detail: 'waiting_transfer', amount: b.total_amount, updated: '2026-12-10T12:00:00.000Z' });
      return j(201, { id, status: 'action_required', status_detail: 'waiting_transfer', total_amount: b.total_amount, transactions: { payments: [{ id: 'PAY1', payment_method: { id: 'pix', type: 'bank_transfer', qr_code: `000201MP${id}` } }] } });
    }
    const m = /^\/v1\/orders\/(ORD[0-9A-Z]+)(\/cancel|\/refund)?$/.exec(u.pathname);
    const o = m ? orders.get(m[1] as string) : undefined;
    if (!m || !o) return j(404, { errors: [{ code: 'order_not_found' }] });
    if (r.method === 'GET') return j(200, { id: m[1], status: o.status, status_detail: o.detail, total_amount: o.amount, total_paid_amount: o.status === 'processed' ? o.amount : '0.00', last_updated_date: o.updated });
    if (r.method === 'POST' && m[2] === '/cancel') { o.status = 'canceled'; o.detail = 'canceled'; return j(200, { id: m[1], status: 'canceled' }); }
    if (r.method === 'POST' && m[2] === '/refund') { o.status = 'refunded'; o.detail = 'refunded'; return j(201, { id: m[1], status: 'refunded' }); }
    return j(500, {});
  };
  return { transport, orders, calls, pay: (id: string, at = '2026-12-10T15:05:00.000Z') => { const o = orders.get(id); if (o) { o.status = 'processed'; o.detail = 'accredited'; o.updated = at; } } };
}

async function shop() {
  const mp = fakeMp();
  const gw = createMercadoPagoGateway({ accessToken: 'APP_USR-token-de-teste-1234567890', webhookSecret: SECRET, transport: mp.transport });
  const s = await setup({ gatewayImpl: gw });
  const c = await s.course({ priceCents: 19990 });
  await s.lesson(await s.mod(c.id));
  await s.publish(c.id);
  const { h, S, A } = s;
  const order = data(await req(h, 'POST', '/me/orders', { courseIds: [c.id] }, S));
  const pay = await req(h, 'POST', `/me/orders/${order.id}/payments`, { method: 'PIX' }, S);
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const mpId = [...mp.orders.keys()][0] as string;
  const hook = (over: { secret?: string; id?: string; notification?: number } = {}) => {
    const dataId = over.id ?? mpId;
    const ts = '1781009491';
    const v1 = createHmac('sha256', over.secret ?? SECRET).update(`id:${dataId.toLowerCase()};request-id:rq-${over.notification ?? 1};ts:${ts};`).digest('hex');
    const body = { action: 'order.processed', type: 'order', data: { id: dataId }, id: over.notification ?? 1, live_mode: false };
    return h.call('POST', `${API}/webhooks/payments/mercado_pago`, {
      headers: { 'content-type': 'application/json', 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': `rq-${over.notification ?? 1}` }, body, rawBody: JSON.stringify(body),
      query: { 'data.id': dataId, type: 'order' },
    });
  };
  const enrolled = () => h.store.enrollments.filter((e) => e.userId === s.student.id && e.status === 'ACTIVE').length;
  const orderStatus = async () => data(await req(h, 'GET', `/me/orders/${order.id}`, undefined, S)).status as string;
  return { ...s, mp, order, pay, mpId, hook, enrolled, orderStatus, c, gw, PASS, A };
}

describe('Mercado Pago Orders: fluxo completo pela API (com Mercado Pago simulado)', () => {
  it('pagar gera o PIX do Mercado Pago e mostra só o código copia e cola', async () => {
    const t = await shop();
    const o = data(await req(t.h, 'GET', `/me/orders/${t.order.id}`, undefined, t.S));
    assert.equal(data(await req(t.h, 'GET', `/admin/orders/${t.order.id}`, undefined, t.A)).payments[0].provider, 'MERCADO_PAGO');
    assert.equal(o.payments[0].instructions.pixCopyPaste, `000201MP${t.mpId}`);
    assert.equal(t.mp.orders.get(t.mpId)?.amount, '199.90');
  });
  it('webhook assinado + consulta aprovada confirma o pedido e libera a matrícula', async () => {
    const t = await shop();
    assert.equal(await t.orderStatus(), 'PENDING');
    assert.equal(t.enrolled(), 0);
    t.mp.pay(t.mpId);
    const r = await t.hook();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await t.orderStatus(), 'PAID');
    assert.equal(t.enrolled(), 1);
  });
  it('notificação repetida não duplica nada', async () => {
    const t = await shop();
    t.mp.pay(t.mpId);
    await t.hook();
    const again = await t.hook();
    assert.equal(again.status, 200);
    assert.equal((again.body?.data as { duplicate?: boolean } | undefined)?.duplicate, true);
    assert.equal(t.enrolled(), 1);
  });
  it('assinatura errada: 401 e nada muda, mesmo com o pagamento aprovado lá', async () => {
    const t = await shop();
    t.mp.pay(t.mpId);
    assert.equal((await t.hook({ secret: 'segredo-errado-de-teste-123' })).status, 401);
    assert.equal(await t.orderStatus(), 'PENDING');
    assert.equal(t.enrolled(), 0);
  });
  it('notificação autêntica mas com pagamento ainda pendente no Mercado Pago não libera', async () => {
    const t = await shop();
    assert.equal((await t.hook()).status, 200);
    assert.equal(t.enrolled(), 0);
  });
  it('pagamento de valor diferente do pedido não libera (precisa de revisão)', async () => {
    const t = await shop();
    const p = t.mp.orders.get(t.mpId);
    if (p) p.amount = '0.01';
    t.mp.pay(t.mpId);
    assert.equal((await t.hook()).status, 200);
    assert.equal(t.enrolled(), 0);
    assert.equal(await t.orderStatus(), 'PENDING');
  });
  it('notificação de um pagamento que não é nosso é ignorada', async () => {
    const t = await shop();
    t.mp.orders.set('ORD01OUTRAORDEMDECLIENTE0001', { status: 'processed', detail: 'accredited', amount: '199.90', updated: '2026-12-10T15:05:00.000Z' });
    assert.equal((await t.hook({ id: 'ORD01OUTRAORDEMDECLIENTE0001', notification: 2 })).status, 200);
    assert.equal(t.enrolled(), 0);
  });
  it('reembolso pelo painel chama o Mercado Pago e cancela a matrícula', async () => {
    const t = await shop();
    t.mp.pay(t.mpId);
    await t.hook();
    assert.equal(t.enrolled(), 1);
    const r = await req(t.h, 'POST', `/admin/orders/${t.order.id}/refund`, { reason: 'Pedido do aluno' }, t.A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(t.mp.orders.get(t.mpId)?.status, 'refunded');
    assert.equal(t.enrolled(), 0);
    assert.ok(t.mp.calls.some((c) => c.method === 'POST' && c.url.endsWith(`/v1/orders/${t.mpId}/refund`)));
  });
});
