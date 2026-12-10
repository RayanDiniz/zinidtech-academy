import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ConfigError, loadConfig } from '../../src/config.ts';
import { amountToCents, centsToAmount, createMercadoPagoGateway, idempotencyHeader, isoDuration, MercadoPagoApiError } from '../../src/payments/mercadopago/gateway.ts';
import { createGatewayRegistry } from '../../src/payments/registry.ts';
import type { HttpRequest, HttpResponse } from '../../src/payments/inter/transport.ts';
import { authEnv } from './config.test.ts';

type Handler = (req: HttpRequest) => HttpResponse | undefined;
const json = (status: number, body: unknown): HttpResponse => ({ status, body: JSON.stringify(body) });
const SECRET = 'segredo-de-teste-do-webhook-123456';
const TOKEN = 'APP_USR-token-de-teste-1234567890';
const ORD = 'ORD01JQ4S4KY8HWQ6NA5PXB65B3D3';

function rig(handler: Handler) {
  const calls: HttpRequest[] = [];
  const clock = Date.UTC(2026, 11, 10, 12);
  const gw = createMercadoPagoGateway({
    accessToken: TOKEN, webhookSecret: SECRET, now: () => new Date(clock),
    transport: async (req) => {
      calls.push(req);
      return handler(req) ?? json(500, { message: 'sem handler' });
    },
  });
  return { gw, calls };
}
const charge = (over: Record<string, unknown> = {}) => ({
  orderId: '3f2b8c1e-aaaa-bbbb-cccc-1234567890ab', amountCents: 19990, method: 'PIX' as const,
  payer: { name: 'Maria de Souza Lima', email: 'm@x.com', cpf: '12345678909' },
  description: 'ZinidTech Academy - pedido abc', expiresAt: new Date(Date.UTC(2026, 11, 12, 12)), idempotencyKey: 'o1:PIX:1', ...over,
});
const created = (over: Record<string, unknown> = {}) => ({
  id: ORD, type: 'online', status: 'action_required', status_detail: 'waiting_transfer', total_amount: '199.90',
  transactions: { payments: [{ id: 'PAY01HRYFXQ53Q3JPEC48MYWMR0TE', amount: '199.90', status: 'action_required', status_detail: 'waiting_transfer', payment_method: { id: 'pix', type: 'bank_transfer', qr_code: '000201PIXCODE', qr_code_base64: 'AAAA', ticket_url: 'https://www.mercadopago.com.br/x' } }] },
  ...over,
});
const order = (status: string, detail: string, over: Record<string, unknown> = {}) => ({ id: ORD, status, status_detail: detail, total_amount: '199.90', total_paid_amount: status === 'processed' ? '199.90' : '0.00', last_updated_date: '2026-12-10T15:05:00.000Z', ...over });

/** Notificação assinada como o Mercado Pago faz. */
function signed(over: { dataId?: string; requestId?: string; ts?: string; secret?: string; body?: unknown; query?: Record<string, string> } = {}) {
  const dataId = over.dataId ?? ORD;
  const requestId = over.requestId ?? 'req-1';
  const ts = over.ts ?? '1781009491';
  const v1 = createHmac('sha256', over.secret ?? SECRET).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  return {
    headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId } as Record<string, string | undefined>,
    query: { 'data.id': dataId, type: 'order', ...over.query } as Record<string, string | string[] | undefined>,
    rawBody: '', body: over.body ?? { action: 'order.processed', api_version: 'v1', data: { id: dataId, status: 'processed' }, id: '777', live_mode: true, type: 'order', user_id: '1' },
  };
}

describe('Mercado Pago Orders: valores e formatos', () => {
  it('converte reais (texto) e centavos sem ponto flutuante', () => {
    assert.equal(centsToAmount(19990), '199.90');
    assert.equal(centsToAmount(5), '0.05');
    assert.equal(centsToAmount(100), '1.00');
    assert.equal(amountToCents('199.90'), 19990);
    assert.equal(amountToCents('199.9'), 19990);
    assert.equal(amountToCents('50'), 5000);
    assert.equal(amountToCents('0.07'), 7);
    assert.equal(amountToCents(10), 1000); // tolerância: número
    for (const bad of ['1,50', '-1', 'abc', '', '1.234', null, NaN, 1.234, 1e12]) assert.throws(() => amountToCents(bad), MercadoPagoApiError);
    assert.throws(() => centsToAmount(-1));
    assert.throws(() => centsToAmount(1.5));
  });
  it('ida e volta para todos os centavos de 0 a 100000', () => {
    for (let c = 0; c <= 100000; c++) assert.equal(amountToCents(centsToAmount(c)), c);
  });
  it('chave de idempotência tem 64 caracteres e é estável', () => {
    assert.match(idempotencyHeader('o1:PIX:1'), /^[a-f0-9]{64}$/);
    assert.equal(idempotencyHeader('a'), idempotencyHeader('a'));
    assert.notEqual(idempotencyHeader('a'), idempotencyHeader('b'));
  });
  it('duração ISO 8601', () => {
    assert.equal(isoDuration(30), 'P0DT0H30M');
    assert.equal(isoDuration(2880), 'P2DT0H0M');
    assert.equal(isoDuration(1500), 'P1DT1H0M');
    assert.equal(isoDuration(43200), 'P30DT0H0M');
    assert.equal(isoDuration(0.2), 'P0DT0H1M');
  });
});

describe('Mercado Pago Orders: criar cobrança PIX', () => {
  it('envia a order certa, com token e idempotência', async () => {
    const { gw, calls } = rig(() => json(201, created()));
    const r = await gw.createCharge(charge());
    assert.equal(calls.length, 1);
    const c = calls[0] as HttpRequest;
    assert.equal(c.method, 'POST');
    assert.equal(c.url, 'https://api.mercadopago.com/v1/orders');
    assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(c.headers['x-idempotency-key'], idempotencyHeader('o1:PIX:1'));
    const b = JSON.parse(c.body as string);
    assert.equal(b.type, 'online');
    assert.equal(b.processing_mode, 'automatic');
    assert.equal(b.total_amount, '199.90');
    assert.equal(b.external_reference, '3f2b8c1e-aaaa-bbbb-cccc-1234567890ab');
    assert.deepEqual(b.transactions.payments, [{ amount: '199.90', payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: 'P2DT0H0M' }]);
    assert.deepEqual(b.payer, { email: 'm@x.com' });
    assert.equal('expiration_time' in b, false); // só vale no modo manual
    assert.equal(JSON.stringify(b).includes('12345678909'), false); // CPF não é enviado
    assert.equal(r.providerPaymentId, ORD);
    assert.deepEqual(r.instructions, { pixCopyPaste: '000201PIXCODE' });
    assert.equal(r.expiresAt?.toISOString(), '2026-12-12T12:00:00.000Z');
  });
  it('limita o prazo entre 30 minutos e 30 dias', async () => {
    const soon = rig(() => json(201, created()));
    const r1 = await soon.gw.createCharge(charge({ expiresAt: new Date(Date.UTC(2026, 11, 10, 12, 1)) }));
    assert.equal(r1.expiresAt?.toISOString(), '2026-12-10T12:30:00.000Z');
    assert.equal(JSON.parse((soon.calls[0] as HttpRequest).body as string).transactions.payments[0].expiration_time, 'P0DT0H30M');
    const far = rig(() => json(201, created()));
    const r2 = await far.gw.createCharge(charge({ expiresAt: new Date(Date.UTC(2027, 5, 1)) }));
    assert.equal(r2.expiresAt?.toISOString(), '2027-01-09T12:00:00.000Z');
    assert.equal(JSON.parse((far.calls[0] as HttpRequest).body as string).transactions.payments[0].expiration_time, 'P30DT0H0M');
  });
  it('recusa método que não é PIX e valor zero, sem chamar a rede', async () => {
    const { gw, calls } = rig(() => json(201, created()));
    await assert.rejects(gw.createCharge(charge({ method: 'CREDIT_CARD' })));
    await assert.rejects(gw.createCharge(charge({ amountCents: 0 })));
    assert.equal(calls.length, 0);
  });
  it('erro do Mercado Pago vira erro sem vazar dados do pagador nem o token', async () => {
    const { gw } = rig(() => json(400, { errors: [{ code: 'invalid_email', message: 'm@x.com is invalid', details: ['payer 12345678909'] }] }));
    await assert.rejects(gw.createCharge(charge()), (e: unknown) => e instanceof MercadoPagoApiError && e.status === 400 && /invalid_email/.test(e.message) && !e.message.includes('m@x.com') && !e.message.includes('12345678909') && !e.message.includes(TOKEN));
  });
  it('resposta sem código PIX, sem id válido ou já recusada é recusada', async () => {
    await assert.rejects(rig(() => json(201, created({ transactions: { payments: [{ payment_method: {} }] } }))).gw.createCharge(charge()), MercadoPagoApiError);
    await assert.rejects(rig(() => json(201, created({ status: 'failed' }))).gw.createCharge(charge()), MercadoPagoApiError);
    await assert.rejects(rig(() => json(201, created({ id: '../x' }))).gw.createCharge(charge()), MercadoPagoApiError);
    await assert.rejects(rig(() => ({ status: 201, body: 'não é json' })).gw.createCharge(charge()), MercadoPagoApiError);
  });
});

describe('Mercado Pago Orders: consultar', () => {
  const state = async (status: string, detail: string, over: Record<string, unknown> = {}) => rig(() => json(200, order(status, detail, over))).gw.fetchPayment(ORD);
  it('traduz cada situação', async () => {
    for (const [s, d] of [['created', 'created'], ['processing', 'in_process'], ['action_required', 'waiting_transfer'], ['action_required', 'waiting_payment']] as const) {
      assert.deepEqual(await state(s, d), { status: 'PENDING', amountCents: 19990, paidAt: null });
    }
    assert.deepEqual(await state('processed', 'accredited'), { status: 'CONFIRMED', amountCents: 19990, paidAt: new Date('2026-12-10T15:05:00.000Z') });
    assert.equal((await state('processed', 'partially_refunded')).status, 'CONFIRMED');
    assert.equal((await state('processed', 'refunded')).status, 'REFUNDED');
    assert.equal((await state('refunded', 'refunded')).status, 'REFUNDED');
    assert.equal((await state('charged_back', 'settled')).status, 'REFUNDED');
    assert.equal((await state('failed', 'failed')).status, 'FAILED');
    assert.equal((await state('canceled', 'canceled')).status, 'CANCELLED');
    assert.equal((await state('expired', 'expired')).status, 'CANCELLED');
  });
  it('o valor confirmado é o efetivamente pago', async () => {
    assert.equal((await state('processed', 'accredited', { total_paid_amount: '1.00' })).amountCents, 100);
  });
  it('sem data de atualização, usa o relógio', async () => {
    assert.deepEqual((await state('processed', 'accredited', { last_updated_date: undefined })).paidAt, new Date(Date.UTC(2026, 11, 10, 12)));
  });
  it('situação ou detalhe desconhecido e valor estranho viram erro (não adivinha)', async () => {
    await assert.rejects(state('algo_novo', 'x'), MercadoPagoApiError);
    await assert.rejects(state('processed', 'algo_novo'), MercadoPagoApiError);
    await assert.rejects(state('processed', 'accredited', { total_amount: '10.123' }), MercadoPagoApiError);
  });
  it('consulta o endereço certo e rejeita id que não é de order', async () => {
    const { gw, calls } = rig(() => json(200, order('action_required', 'waiting_transfer')));
    await gw.fetchPayment(ORD.toLowerCase()); // aceita minúsculas e usa maiúsculas
    assert.equal((calls[0] as HttpRequest).url, `https://api.mercadopago.com/v1/orders/${ORD}`);
    assert.equal((calls[0] as HttpRequest).method, 'GET');
    for (const bad of ['../x', `${ORD}/refund`, '123456789', 'PAY01JQ4S4KY8HWQ6NA5PXB65B3D3', '']) await assert.rejects(gw.fetchPayment(bad));
    assert.equal(calls.length, 1);
  });
  it('erro HTTP ou corpo inválido na consulta vira erro', async () => {
    await assert.rejects(rig(() => json(404, { errors: [{ code: 'order_not_found' }] })).gw.fetchPayment(ORD), MercadoPagoApiError);
    await assert.rejects(rig(() => ({ status: 200, body: 'não é json' })).gw.fetchPayment(ORD), MercadoPagoApiError);
  });
});

describe('Mercado Pago Orders: cancelar e reembolsar', () => {
  it('cancela com POST /cancel e chave de idempotência', async () => {
    const { gw, calls } = rig(() => json(200, order('canceled', 'canceled')));
    await gw.cancelCharge(ORD);
    const c = calls[0] as HttpRequest;
    assert.equal(c.method, 'POST');
    assert.equal(c.url, `https://api.mercadopago.com/v1/orders/${ORD}/cancel`);
    assert.equal(c.headers['x-idempotency-key'], idempotencyHeader(`cancel:${ORD}`));
  });
  it('cancelar o que já está cancelado ou vencido vale; outro erro falha', async () => {
    await rig((r) => (r.method === 'POST' ? json(409, { errors: [{ code: 'order_already_canceled' }] }) : undefined)).gw.cancelCharge(ORD);
    await rig((r) => (r.method === 'POST' ? json(409, { errors: [{ code: 'cannot_cancel_order' }] }) : json(200, order('expired', 'expired')))).gw.cancelCharge(ORD);
    await assert.rejects(rig((r) => (r.method === 'POST' ? json(409, { errors: [{ code: 'cannot_cancel_order' }] }) : json(200, order('processed', 'accredited')))).gw.cancelCharge(ORD), MercadoPagoApiError);
    await assert.rejects(rig(() => json(500, {})).gw.cancelCharge(ORD), MercadoPagoApiError);
  });
  it('reembolso total: confere valor e situação, sem corpo, com chave de idempotência', async () => {
    const { gw, calls } = rig((r) => (r.method === 'GET' ? json(200, order('processed', 'accredited')) : json(201, { id: ORD, status: 'refunded', status_detail: 'refunded' })));
    await gw.refund(ORD, 19990);
    const post = calls[1] as HttpRequest;
    assert.equal(post.url, `https://api.mercadopago.com/v1/orders/${ORD}/refund`);
    assert.equal(post.body, undefined);
    assert.equal(post.headers['x-idempotency-key'], idempotencyHeader(`refund:${ORD}:19990`));
  });
  it('reembolso parcial ou de order não paga é recusado; já reembolsada vale', async () => {
    const paid = rig(() => json(200, order('processed', 'accredited')));
    await assert.rejects(paid.gw.refund(ORD, 1000), /parcial/);
    assert.equal(paid.calls.length, 1);
    await assert.rejects(rig(() => json(200, order('action_required', 'waiting_transfer'))).gw.refund(ORD, 19990), MercadoPagoApiError);
    for (const [s, d] of [['refunded', 'refunded'], ['processed', 'refunded']] as const) {
      const done = rig(() => json(200, order(s, d)));
      await done.gw.refund(ORD, 19990);
      assert.equal(done.calls.length, 1);
    }
    await assert.rejects(rig((r) => (r.method === 'GET' ? json(200, order('processed', 'accredited')) : json(409, { errors: [{ code: 'refund_period_exceeded' }] }))).gw.refund(ORD, 19990), MercadoPagoApiError);
  });
  it('repetição que o Mercado Pago recusa, mas a order já consta reembolsada, vale', async () => {
    await rig((r) => (r.method === 'GET' ? json(200, order('processed', 'accredited')) : json(409, { errors: [{ code: 'order_already_refunded' }] }))).gw.refund(ORD, 19990);
    let gets = 0;
    await rig((r) => (r.method === 'GET' ? json(200, ++gets === 1 ? order('processed', 'accredited') : order('refunded', 'refunded')) : json(409, { errors: [{ code: 'cannot_refund_order' }] }))).gw.refund(ORD, 19990);
  });
});

describe('Mercado Pago Orders: webhook', () => {
  const { gw } = rig(() => undefined);
  it('aceita notificação com assinatura correta e devolve a order', () => {
    const ev = gw.verifyWebhook(signed());
    assert.equal(ev?.length, 1);
    assert.deepEqual(ev?.[0], { eventId: 'n:777', type: 'order.processed', providerPaymentId: ORD, payload: { orderId: ORD, action: 'order.processed', notificationId: '777' } });
  });
  it('o id vai em minúsculas no manifesto, mas a order volta em maiúsculas', () => {
    const lower = signed({ dataId: ORD.toLowerCase(), body: { type: 'order', data: { id: ORD }, id: 3, action: 'order.processed' } });
    assert.equal(gw.verifyWebhook(lower)?.[0]?.providerPaymentId, ORD);
  });
  it('recusa assinatura errada, segredo errado, manifesto adulterado e cabeçalhos ausentes', () => {
    assert.equal(gw.verifyWebhook(signed({ secret: 'outro-segredo-qualquer-123' })), null);
    const ok = signed();
    assert.equal(gw.verifyWebhook({ ...ok, query: { ...ok.query, 'data.id': 'ORD99999999999999999999999999' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-request-id': 'outro' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-signature': undefined } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-signature': 'lixo' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-signature': 'ts=1,v1=zzzz' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { 'x-request-id': 'req-1' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, query: { type: 'order' } }), null);
  });
  it('o corpo não assinado não pode contradizer a URL', () => {
    assert.equal(gw.verifyWebhook(signed({ body: { type: 'order', data: { id: 'ORD01JQ4S4KY8HWQ6NA5PXB65B9999' }, id: 1 } })), null);
  });
  it('assunto que não é order: autêntico, mas sem nada a fazer', () => {
    assert.deepEqual(gw.verifyWebhook(signed({ query: { type: 'payment' }, body: { type: 'payment', data: { id: ORD } } })), []);
  });
  it('id que não parece de order é recusado', () => {
    assert.equal(gw.verifyWebhook(signed({ dataId: '123456789', body: { type: 'order', data: { id: '123456789' } } })), null);
  });
  it('sem id de notificação, o evento usa order e ts da assinatura (repetição = mesmo evento)', () => {
    const a = gw.verifyWebhook(signed({ body: { type: 'order', data: { id: ORD } } }));
    const b = gw.verifyWebhook(signed({ body: { type: 'order', data: { id: ORD } } }));
    assert.equal(a?.[0]?.eventId, `o:${ORD}:1781009491`);
    assert.equal(a?.[0]?.eventId, b?.[0]?.eventId);
  });
  it('o conteúdo guardado não tem dados pessoais', () => {
    const ev = gw.verifyWebhook(signed({ body: { type: 'order', action: 'order.processed', data: { id: ORD, payer: { email: 'x@y.com' }, transactions: { payments: [{ payment_method: { qr_code: 'SEGREDO' } }] } }, id: 5 } }));
    const txt = JSON.stringify(ev);
    assert.equal(txt.includes('x@y.com') || txt.includes('SEGREDO'), false);
  });
  it('funciona sem x-request-id quando a assinatura foi feita sem ele', () => {
    const v1 = createHmac('sha256', SECRET).update(`id:${ORD.toLowerCase()};ts:5;`).digest('hex');
    const ev = gw.verifyWebhook({ headers: { 'x-signature': `ts=5,v1=${v1}` }, query: { 'data.id': ORD, type: 'order' }, rawBody: '', body: { type: 'order', data: { id: ORD }, id: 1 } });
    assert.equal(ev?.length, 1);
  });
});

describe('Mercado Pago Orders: registro e configuração', () => {
  it('o gateway se registra como MERCADO_PAGO e atende PIX', () => {
    const { gw } = rig(() => undefined);
    const reg = createGatewayRegistry([gw]);
    assert.equal(reg.byProvider('MERCADO_PAGO'), gw);
    assert.equal(reg.forMethod('PIX'), gw);
    assert.equal(reg.forMethod('CREDIT_CARD'), undefined);
  });
  const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', ...authEnv };
  const mp = { MERCADOPAGO_ACCESS_TOKEN: TOKEN, MERCADOPAGO_WEBHOOK_SECRET: SECRET };
  it('sem variáveis, não há gateway do Mercado Pago', () => assert.equal(loadConfig(base).mercadoPago, null));
  it('com as variáveis, monta a configuração', () => assert.deepEqual(loadConfig({ ...base, ...mp }).mercadoPago, { accessToken: TOKEN, webhookSecret: SECRET }));
  it('exige as duas variáveis juntas e não vaza o segredo na mensagem', () => {
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_ACCESS_TOKEN: TOKEN }), (e: unknown) => e instanceof ConfigError && /MERCADOPAGO_WEBHOOK_SECRET/.test(e.message) && !e.message.includes(TOKEN));
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_WEBHOOK_SECRET: SECRET }), ConfigError);
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_ACCESS_TOKEN: 'curto', MERCADOPAGO_WEBHOOK_SECRET: SECRET }), (e: unknown) => e instanceof ConfigError && !e.message.includes('curto,'));
  });
});
