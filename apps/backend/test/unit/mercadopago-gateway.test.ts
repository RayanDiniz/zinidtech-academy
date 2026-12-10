import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { ConfigError, loadConfig } from '../../src/config.ts';
import { amountToCents, centsToAmount, createMercadoPagoGateway, expirationString, idempotencyHeader, MercadoPagoApiError, NOTIFICATION_PATH } from '../../src/payments/mercadopago/gateway.ts';
import { createGatewayRegistry } from '../../src/payments/registry.ts';
import type { HttpRequest, HttpResponse } from '../../src/payments/inter/transport.ts';
import { authEnv } from './config.test.ts';

type Handler = (req: HttpRequest) => HttpResponse | undefined;
const json = (status: number, body: unknown): HttpResponse => ({ status, body: JSON.stringify(body) });
const SECRET = 'segredo-de-teste-do-webhook-123456';
const TOKEN = 'APP_USR-token-de-teste-1234567890';

function rig(handler: Handler, over: { notificationBaseUrl?: string } = {}) {
  const calls: HttpRequest[] = [];
  const clock = Date.UTC(2026, 11, 10, 12);
  const gw = createMercadoPagoGateway({
    accessToken: TOKEN, webhookSecret: SECRET, now: () => new Date(clock), ...over,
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
  id: 123456789, status: 'pending', transaction_amount: 199.9, date_of_expiration: '2026-12-12T09:00:00.000-03:00',
  point_of_interaction: { transaction_data: { qr_code: '000201PIXCODE', qr_code_base64: 'AAAA', ticket_url: 'https://www.mercadopago.com.br/x' } }, ...over,
});
const payment = (status: string, over: Record<string, unknown> = {}) => ({ id: 123456789, status, transaction_amount: 199.9, date_approved: status === 'approved' || status === 'refunded' ? '2026-12-10T12:05:00.000-03:00' : null, ...over });

/** Notificação assinada como o Mercado Pago faz. */
function signed(over: { dataId?: string; requestId?: string; ts?: string; secret?: string; body?: unknown; query?: Record<string, string> } = {}) {
  const dataId = over.dataId ?? '123456789';
  const requestId = over.requestId ?? 'req-1';
  const ts = over.ts ?? '1781009491';
  const v1 = createHmac('sha256', over.secret ?? SECRET).update(`id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex');
  return {
    headers: { 'x-signature': `ts=${ts},v1=${v1}`, 'x-request-id': requestId } as Record<string, string | undefined>,
    query: { 'data.id': dataId, type: 'payment', ...over.query } as Record<string, string | string[] | undefined>,
    rawBody: '', body: over.body ?? { action: 'payment.updated', api_version: 'v1', data: { id: dataId }, id: 777, live_mode: true, type: 'payment', user_id: '1' },
  };
}

describe('Mercado Pago: valores e formatos', () => {
  it('converte reais e centavos sem erro de arredondamento', () => {
    assert.equal(centsToAmount(19990), 199.9);
    assert.equal(centsToAmount(5), 0.05);
    assert.equal(JSON.stringify({ a: centsToAmount(1999) }), '{"a":19.99}');
    assert.equal(amountToCents(199.9), 19990);
    assert.equal(amountToCents(0.07), 7);
    assert.equal(amountToCents(10), 1000);
    for (const bad of ['1.5', -1, NaN, 1.234, null, 1e12]) assert.throws(() => amountToCents(bad), MercadoPagoApiError);
    assert.throws(() => centsToAmount(-1));
    assert.throws(() => centsToAmount(1.5));
  });
  it('todos os centavos de 0 a 100000 fazem a viagem de ida e volta', () => {
    for (let c = 0; c <= 100000; c++) {
      const txt = JSON.stringify(centsToAmount(c));
      assert.ok(/^\d+(\.\d{1,2})?$/.test(txt), `formato ${txt}`);
      assert.equal(amountToCents(JSON.parse(txt)), c);
    }
  });
  it('chave de idempotência tem 64 caracteres e é estável', () => {
    assert.match(idempotencyHeader('o1:PIX:1'), /^[a-f0-9]{64}$/);
    assert.equal(idempotencyHeader('a'), idempotencyHeader('a'));
    assert.notEqual(idempotencyHeader('a'), idempotencyHeader('b'));
  });
  it('data de expiração leva deslocamento explícito', () => assert.equal(expirationString(new Date(Date.UTC(2026, 11, 12, 12))), '2026-12-12T12:00:00.000+00:00'));
});

describe('Mercado Pago: criar cobrança PIX', () => {
  it('envia o pedido certo, com token, idempotência e notificação própria', async () => {
    const { gw, calls } = rig(() => json(201, created()), { notificationBaseUrl: 'https://api.zinidtech.com.br' });
    const r = await gw.createCharge(charge());
    assert.equal(calls.length, 1);
    const c = calls[0] as HttpRequest;
    assert.equal(c.method, 'POST');
    assert.equal(c.url, 'https://api.mercadopago.com/v1/payments');
    assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(c.headers['x-idempotency-key'], idempotencyHeader('o1:PIX:1'));
    const b = JSON.parse(c.body as string);
    assert.equal(b.transaction_amount, 199.9);
    assert.equal(b.payment_method_id, 'pix');
    assert.equal(b.date_of_expiration, '2026-12-12T12:00:00.000+00:00');
    assert.equal(b.external_reference, '3f2b8c1e-aaaa-bbbb-cccc-1234567890ab');
    assert.equal(b.notification_url, `https://api.zinidtech.com.br${NOTIFICATION_PATH}`);
    assert.deepEqual(b.payer, { email: 'm@x.com', first_name: 'Maria', last_name: 'de Souza Lima', identification: { type: 'CPF', number: '12345678909' } });
    assert.equal(r.providerPaymentId, '123456789');
    assert.deepEqual(r.instructions, { pixCopyPaste: '000201PIXCODE' });
    assert.equal(r.expiresAt?.toISOString(), '2026-12-12T12:00:00.000Z');
  });
  it('sem endereço público, não manda notification_url; sem CPF válido, não manda identificação', async () => {
    const { gw, calls } = rig(() => json(201, created()));
    await gw.createCharge(charge({ payer: { name: 'Maria', email: 'm@x.com', cpf: null } }));
    const b = JSON.parse((calls[0] as HttpRequest).body as string);
    assert.equal('notification_url' in b, false);
    assert.deepEqual(b.payer, { email: 'm@x.com', first_name: 'Maria' });
  });
  it('limita o prazo entre 30 minutos e 30 dias', async () => {
    const soon = rig(() => json(201, created({ date_of_expiration: undefined })));
    const r1 = await soon.gw.createCharge(charge({ expiresAt: new Date(Date.UTC(2026, 11, 10, 12, 1)) }));
    assert.equal(r1.expiresAt?.toISOString(), '2026-12-10T12:30:00.000Z');
    const far = rig(() => json(201, created({ date_of_expiration: undefined })));
    const r2 = await far.gw.createCharge(charge({ expiresAt: new Date(Date.UTC(2027, 5, 1)) }));
    assert.equal(r2.expiresAt?.toISOString(), '2027-01-09T12:00:00.000Z');
  });
  it('recusa método que não é PIX e valor zero', async () => {
    const { gw, calls } = rig(() => json(201, created()));
    await assert.rejects(gw.createCharge(charge({ method: 'CREDIT_CARD' })));
    await assert.rejects(gw.createCharge(charge({ amountCents: 0 })));
    assert.equal(calls.length, 0);
  });
  it('erro do Mercado Pago vira erro sem vazar dados do pagador', async () => {
    const { gw } = rig(() => json(400, { message: 'invalid', error: 'bad_request', status: 400, cause: [{ code: 2067, description: 'Invalid user identification number 12345678909' }] }));
    await assert.rejects(gw.createCharge(charge()), (e: unknown) => e instanceof MercadoPagoApiError && e.status === 400 && /2067/.test(e.message) && !e.message.includes('12345678909') && !e.message.includes(TOKEN));
  });
  it('resposta sem código PIX, ou cobrança que não ficou pendente, é recusada', async () => {
    await assert.rejects(rig(() => json(201, created({ point_of_interaction: {} }))).gw.createCharge(charge()), MercadoPagoApiError);
    await assert.rejects(rig(() => json(201, created({ status: 'rejected' }))).gw.createCharge(charge()), MercadoPagoApiError);
    await assert.rejects(rig(() => json(201, created({ id: 'abc' }))).gw.createCharge(charge()), MercadoPagoApiError);
  });
});

describe('Mercado Pago: consultar pagamento', () => {
  const state = async (status: string, over: Record<string, unknown> = {}) => rig(() => json(200, payment(status, over))).gw.fetchPayment('123456789');
  it('traduz cada situação', async () => {
    for (const s of ['pending', 'in_process', 'authorized', 'in_mediation']) assert.deepEqual(await state(s), { status: 'PENDING', amountCents: 19990, paidAt: null });
    assert.deepEqual(await state('approved'), { status: 'CONFIRMED', amountCents: 19990, paidAt: new Date('2026-12-10T15:05:00.000Z') });
    assert.equal((await state('rejected')).status, 'FAILED');
    assert.equal((await state('cancelled')).status, 'CANCELLED');
    assert.equal((await state('refunded')).status, 'REFUNDED');
    assert.equal((await state('charged_back')).status, 'REFUNDED');
  });
  it('aprovado sem data de aprovação, situação desconhecida e valor estranho viram erro (não adivinha)', async () => {
    await assert.rejects(state('approved', { date_approved: null }), MercadoPagoApiError);
    await assert.rejects(state('algo_novo'), MercadoPagoApiError);
    await assert.rejects(state('approved', { transaction_amount: 10.123 }), MercadoPagoApiError);
  });
  it('consulta o endereço certo e rejeita id que não é número', async () => {
    const { gw, calls } = rig(() => json(200, payment('pending')));
    await gw.fetchPayment('123456789');
    assert.equal((calls[0] as HttpRequest).url, 'https://api.mercadopago.com/v1/payments/123456789');
    assert.equal((calls[0] as HttpRequest).method, 'GET');
    await assert.rejects(gw.fetchPayment('../x'));
    await assert.rejects(gw.fetchPayment('1/refunds'));
    assert.equal(calls.length, 1);
  });
  it('erro HTTP na consulta vira erro', async () => {
    await assert.rejects(rig(() => json(404, { message: 'not found', error: 'not_found' })).gw.fetchPayment('1'), MercadoPagoApiError);
    await assert.rejects(rig(() => ({ status: 200, body: 'não é json' })).gw.fetchPayment('1'), MercadoPagoApiError);
  });
});

describe('Mercado Pago: cancelar e reembolsar', () => {
  it('cancela com PUT status cancelled', async () => {
    const { gw, calls } = rig(() => json(200, payment('cancelled')));
    await gw.cancelCharge('123456789');
    const c = calls[0] as HttpRequest;
    assert.equal(c.method, 'PUT');
    assert.equal(c.url, 'https://api.mercadopago.com/v1/payments/123456789');
    assert.deepEqual(JSON.parse(c.body as string), { status: 'cancelled' });
  });
  it('cancelar o que já está cancelado vale; outro erro falha', async () => {
    let n = 0;
    const ok = rig((r) => (r.method === 'PUT' ? json(400, { message: 'x' }) : (n++, json(200, payment('cancelled')))));
    await ok.gw.cancelCharge('1');
    const bad = rig((r) => (r.method === 'PUT' ? json(400, { message: 'x' }) : json(200, payment('approved'))));
    await assert.rejects(bad.gw.cancelCharge('1'), MercadoPagoApiError);
    assert.equal(n, 1);
  });
  it('reembolso total: confere valor e situação, e envia a chave de idempotência', async () => {
    const { gw, calls } = rig((r) => (r.method === 'GET' ? json(200, payment('approved')) : json(201, { id: 9, payment_id: 123456789, amount: 199.9, status: 'in_process' })));
    await gw.refund('123456789', 19990);
    const post = calls[1] as HttpRequest;
    assert.equal(post.url, 'https://api.mercadopago.com/v1/payments/123456789/refunds');
    assert.deepEqual(JSON.parse(post.body as string), { amount: 199.9 });
    assert.equal(post.headers['x-idempotency-key'], idempotencyHeader('refund:123456789:19990'));
    assert.equal(post.headers['x-render-in-process-refunds'], 'true');
  });
  it('reembolso parcial, de pagamento não aprovado ou falho é recusado; já reembolsado vale', async () => {
    const approved = rig(() => json(200, payment('approved')));
    await assert.rejects(approved.gw.refund('123456789', 1000), /parcial/);
    assert.equal(approved.calls.length, 1);
    const pending = rig(() => json(200, payment('pending')));
    await assert.rejects(pending.gw.refund('123456789', 19990), MercadoPagoApiError);
    const already = rig(() => json(200, payment('refunded')));
    await already.gw.refund('123456789', 19990);
    assert.equal(already.calls.length, 1);
    const failing = rig((r) => (r.method === 'GET' ? json(200, payment('approved')) : json(400, { message: 'no funds', cause: [{ code: 4000 }] })));
    await assert.rejects(failing.gw.refund('123456789', 19990), MercadoPagoApiError);
  });
  it('repetição de reembolso que o Mercado Pago recusa, mas o pagamento já consta reembolsado, vale', async () => {
    let gets = 0;
    const { gw } = rig((r) => (r.method === 'GET' ? json(200, payment(++gets === 1 ? 'approved' : 'refunded')) : json(400, { message: 'already refunded' })));
    await gw.refund('123456789', 19990);
  });
});

describe('Mercado Pago: webhook', () => {
  const { gw } = rig(() => undefined);
  it('aceita notificação com assinatura correta e devolve o pagamento', () => {
    const ev = gw.verifyWebhook(signed());
    assert.equal(ev?.length, 1);
    assert.deepEqual(ev?.[0], { eventId: 'n:777', type: 'payment.updated', providerPaymentId: '123456789', payload: { paymentId: '123456789', action: 'payment.updated', notificationId: '777' } });
  });
  it('recusa assinatura errada, segredo errado, manifesto adulterado e cabeçalhos ausentes', () => {
    assert.equal(gw.verifyWebhook(signed({ secret: 'outro-segredo-qualquer-123' })), null);
    const ok = signed();
    assert.equal(gw.verifyWebhook({ ...ok, query: { ...ok.query, 'data.id': '999' } }), null); // id trocado na URL
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-request-id': 'outro' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-signature': undefined } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-signature': 'lixo' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { ...ok.headers, 'x-signature': 'ts=1,v1=zzzz' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, headers: { 'x-request-id': 'req-1' } }), null);
    assert.equal(gw.verifyWebhook({ ...ok, query: { type: 'payment' } }), null); // sem data.id
  });
  it('o corpo não assinado não pode contradizer a URL', () => {
    assert.equal(gw.verifyWebhook(signed({ body: { type: 'payment', data: { id: '555' }, id: 1 } })), null);
  });
  it('assunto que não é pagamento: autêntico, mas sem nada a fazer', () => {
    assert.deepEqual(gw.verifyWebhook(signed({ query: { type: 'merchant_order' }, body: { type: 'merchant_order', data: { id: '123456789' } } })), []);
  });
  it('id alfanumérico entra em minúsculas no manifesto', () => {
    const ev = gw.verifyWebhook(signed({ dataId: 'ABC123', body: { type: 'payment', data: { id: 'ABC123' } } }));
    // Id de pagamento deve ser numérico: autêntico, mas recusado.
    assert.equal(ev, null);
  });
  it('sem id de notificação, o evento usa pagamento e ts da assinatura (repetição = mesmo evento)', () => {
    const a = gw.verifyWebhook(signed({ body: { type: 'payment', data: { id: '123456789' } } }));
    const b = gw.verifyWebhook(signed({ body: { type: 'payment', data: { id: '123456789' } } }));
    assert.equal(a?.[0]?.eventId, 'p:123456789:1781009491');
    assert.equal(a?.[0]?.eventId, b?.[0]?.eventId);
  });
  it('o conteúdo guardado não tem dados pessoais', () => {
    const ev = gw.verifyWebhook(signed({ body: { type: 'payment', action: 'payment.created', data: { id: '123456789' }, id: 5, payer: { email: 'x@y.com' }, user_id: '99' } }));
    assert.equal(JSON.stringify(ev).includes('x@y.com'), false);
  });
  it('funciona sem x-request-id quando a assinatura foi feita sem ele', () => {
    const v1 = createHmac('sha256', SECRET).update('id:123456789;ts:5;').digest('hex');
    const ev = gw.verifyWebhook({ headers: { 'x-signature': `ts=5,v1=${v1}` }, query: { 'data.id': '123456789', type: 'payment' }, rawBody: '', body: { type: 'payment', data: { id: '123456789' }, id: 1 } });
    assert.equal(ev?.length, 1);
  });
});

describe('Mercado Pago: registro e configuração', () => {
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
  it('com as variáveis, monta a configuração (e tira a barra final da URL)', () => {
    const c = loadConfig({ ...base, ...mp, MERCADOPAGO_NOTIFICATION_BASE_URL: 'https://api.zinidtech.com.br/' });
    assert.deepEqual(c.mercadoPago, { accessToken: TOKEN, webhookSecret: SECRET, notificationBaseUrl: 'https://api.zinidtech.com.br' });
    assert.equal(loadConfig({ ...base, ...mp }).mercadoPago?.notificationBaseUrl, null);
  });
  it('exige as duas variáveis juntas, https, e não vaza o segredo na mensagem', () => {
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_ACCESS_TOKEN: TOKEN }), (e: unknown) => e instanceof ConfigError && /MERCADOPAGO_WEBHOOK_SECRET/.test(e.message) && !e.message.includes(TOKEN));
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_WEBHOOK_SECRET: SECRET }), ConfigError);
    assert.throws(() => loadConfig({ ...base, ...mp, MERCADOPAGO_NOTIFICATION_BASE_URL: 'http://api.zinidtech.com.br' }), /MERCADOPAGO_NOTIFICATION_BASE_URL/);
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_NOTIFICATION_BASE_URL: 'https://api.zinidtech.com.br' }), ConfigError);
    assert.throws(() => loadConfig({ ...base, MERCADOPAGO_ACCESS_TOKEN: 'curto', MERCADOPAGO_WEBHOOK_SECRET: SECRET }), (e: unknown) => e instanceof ConfigError && !e.message.includes('curto,'));
  });
});
