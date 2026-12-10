import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { API, data, PASS, req, setup } from '../helpers/api.ts';
import { createMercadoPagoGateway } from '../../src/payments/mercadopago/gateway.ts';
import type { HttpRequest, HttpResponse } from '../../src/payments/inter/transport.ts';

const SECRET = 'segredo-de-teste-do-webhook-123456';

/** Mercado Pago simulado: guarda cobranças e responde no formato documentado. */
function fakeMp() {
  const pays = new Map<string, { status: string; amount: number; approvedAt: string | null }>();
  let n = 1000;
  const calls: HttpRequest[] = [];
  const j = (status: number, body: unknown): HttpResponse => ({ status, body: JSON.stringify(body) });
  const transport = async (r: HttpRequest): Promise<HttpResponse> => {
    calls.push(r);
    const u = new URL(r.url);
    if (r.method === 'POST' && u.pathname === '/v1/payments') {
      const b = JSON.parse(r.body as string);
      const id = String(++n);
      pays.set(id, { status: 'pending', amount: b.transaction_amount, approvedAt: null });
      return j(201, { id: Number(id), status: 'pending', transaction_amount: b.transaction_amount, date_of_expiration: b.date_of_expiration, point_of_interaction: { transaction_data: { qr_code: `000201MP${id}` } } });
    }
    const m = /^\/v1\/payments\/(\d+)(\/refunds)?$/.exec(u.pathname);
    const p = m ? pays.get(m[1] as string) : undefined;
    if (!m || !p) return j(404, { message: 'Payment not found' });
    if (r.method === 'GET') return j(200, { id: Number(m[1]), status: p.status, transaction_amount: p.amount, date_approved: p.approvedAt });
    if (r.method === 'PUT') { p.status = 'cancelled'; return j(200, { id: Number(m[1]), status: 'cancelled' }); }
    if (r.method === 'POST' && m[2]) { p.status = 'refunded'; return j(201, { id: 1, status: 'approved' }); }
    return j(500, {});
  };
  return { transport, pays, calls, pay: (id: string, at = '2026-12-10T12:05:00.000-03:00') => { const p = pays.get(id); if (p) { p.status = 'approved'; p.approvedAt = at; } } };
}

async function shop() {
  const mp = fakeMp();
  const gw = createMercadoPagoGateway({ accessToken: 'APP_USR-token-de-teste-1234567890', webhookSecret: SECRET, transport: mp.transport, notificationBaseUrl: 'https://api.zinidtech.com.br' });
  const s = await setup({ gatewayImpl: gw });
  const c = await s.course({ priceCents: 19990 });
  await s.lesson(await s.mod(c.id));
  await s.publish(c.id);
  const { h, S, A } = s;
  const order = data(await req(h, 'POST', '/me/orders', { courseIds: [c.id] }, S));
  const pay = await req(h, 'POST', `/me/orders/${order.id}/payments`, { method: 'PIX' }, S);
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const mpId = [...mp.pays.keys()][0] as string;
  const hook = (over: { secret?: string; id?: string; notification?: number } = {}) => {
    const dataId = over.id ?? mpId;
    const ts = '1781009491';
    const v1 = createHmac('sha256', over.secret ?? SECRET).update(`id:${dataId};request-id:rq-${over.notification ?? 1};ts:${ts};`).digest('hex');
    const body = { action: 'payment.updated', type: 'payment', data: { id: dataId }, id: over.notification ?? 1, live_mode: false };
    return h.call('POST', `${API}/webhooks/payments/mercado_pago`, {
      headers: { 'content-type': 'application/json', 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': `rq-${over.notification ?? 1}` }, body, rawBody: JSON.stringify(body),
      query: { 'data.id': dataId, type: 'payment' },
    });
  };
  const enrolled = () => h.store.enrollments.filter((e) => e.userId === s.student.id && e.status === 'ACTIVE').length;
  const orderStatus = async () => data(await req(h, 'GET', `/me/orders/${order.id}`, undefined, S)).status as string;
  return { ...s, mp, order, pay, mpId, hook, enrolled, orderStatus, c, gw, PASS, A };
}

describe('Mercado Pago: fluxo completo pela API (com Mercado Pago simulado)', () => {
  it('pagar gera o PIX do Mercado Pago e mostra só o código copia e cola', async () => {
    const t = await shop();
    const o = data(await req(t.h, 'GET', `/me/orders/${t.order.id}`, undefined, t.S));
    assert.equal(data(await req(t.h, 'GET', `/admin/orders/${t.order.id}`, undefined, t.A)).payments[0].provider, 'MERCADO_PAGO');
    assert.equal(o.payments[0].instructions.pixCopyPaste, `000201MP${t.mpId}`);
    assert.equal(t.mp.pays.get(t.mpId)?.amount, 199.9);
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
    const p = t.mp.pays.get(t.mpId);
    if (p) p.amount = 1;
    t.mp.pay(t.mpId);
    assert.equal((await t.hook()).status, 200);
    assert.equal(t.enrolled(), 0);
    assert.equal(await t.orderStatus(), 'PENDING');
  });
  it('notificação de um pagamento que não é nosso é ignorada', async () => {
    const t = await shop();
    t.mp.pays.set('4242', { status: 'approved', amount: 199.9, approvedAt: '2026-12-10T12:05:00.000-03:00' });
    assert.equal((await t.hook({ id: '4242', notification: 2 })).status, 200);
    assert.equal(t.enrolled(), 0);
  });
  it('reembolso pelo painel chama o Mercado Pago e cancela a matrícula', async () => {
    const t = await shop();
    t.mp.pay(t.mpId);
    await t.hook();
    assert.equal(t.enrolled(), 1);
    const r = await req(t.h, 'POST', `/admin/orders/${t.order.id}/refund`, { reason: 'Pedido do aluno' }, t.A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(t.mp.pays.get(t.mpId)?.status, 'refunded');
    assert.equal(t.enrolled(), 0);
    assert.ok(t.mp.calls.some((c) => c.method === 'POST' && c.url.endsWith(`/v1/payments/${t.mpId}/refunds`)));
  });
});
