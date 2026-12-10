import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../../src/config.ts';
import { centsToDecimal, createInterGateway, decimalToCents, InterApiError, INTER_BASE_URL, txidFor } from '../../src/payments/inter/gateway.ts';
import type { HttpRequest, HttpResponse } from '../../src/payments/inter/transport.ts';
import { authEnv } from './config.test.ts';

type Handler = (req: HttpRequest) => HttpResponse | undefined;
const json = (status: number, body: unknown): HttpResponse => ({ status, body: JSON.stringify(body) });
const TOKEN = 'tok-1';

/** Inter simulado: responde ao token e delega o resto ao `handler` do teste. */
function rig(handler: Handler, over: { account?: string } = {}) {
  const calls: HttpRequest[] = [];
  let tokens = 0;
  let clock = Date.UTC(2026, 11, 9, 12);
  const gw = createInterGateway({
    env: 'sandbox', clientId: 'cid', clientSecret: 'csecret', pixKey: 'chave-pix@zinidtech.com.br', webhookToken: 'w'.repeat(40), now: () => new Date(clock), ...over,
    transport: async (req) => {
      calls.push(req);
      if (req.url.endsWith('/oauth/v2/token')) {
        tokens++;
        return json(200, { access_token: `${TOKEN}-${tokens}`, expires_in: 3600, scope: 'x' });
      }
      return handler(req) ?? json(500, { title: 'sem handler' });
    },
  });
  return { gw, calls, tokens: () => tokens, advance: (ms: number) => void (clock += ms), clock: () => clock };
}
const api = (calls: HttpRequest[]) => calls.filter((c) => !c.url.endsWith('/oauth/v2/token'));
const charge = (over: Record<string, unknown> = {}) => ({
  orderId: 'o1', amountCents: 19900, method: 'PIX' as const, payer: { name: 'Maria Souza', email: 'm@x.com', cpf: '12345678909' },
  description: 'ZinidTech Academy - pedido abc', expiresAt: new Date(Date.UTC(2026, 11, 11, 12)), idempotencyKey: 'o1:PIX:1', ...over,
});

describe('Inter: valores e identificadores', () => {
  it('converte reais e centavos sem ponto flutuante', () => {
    assert.equal(centsToDecimal(19900), '199.00');
    assert.equal(centsToDecimal(5), '0.05');
    assert.equal(centsToDecimal(14990), '149.90');
    assert.equal(decimalToCents('149.90'), 14990);
    assert.equal(decimalToCents('149.9'), 14990);
    assert.equal(decimalToCents('0.07'), 7);
    assert.equal(decimalToCents('10'), 1000);
    for (const bad of ['1,50', '-1', 'abc', '', 1.5, null, '1.234']) assert.throws(() => decimalToCents(bad), InterApiError);
    assert.throws(() => centsToDecimal(-1));
    assert.throws(() => centsToDecimal(1.5));
  });
  it('txid tem 32 caracteres alfanuméricos e é estável', () => {
    assert.match(txidFor('o1:PIX:1'), /^[a-f0-9]{32}$/);
    assert.equal(txidFor('o1:PIX:1'), txidFor('o1:PIX:1'));
    assert.notEqual(txidFor('o1:PIX:1'), txidFor('o1:PIX:2'));
  });
  it('usa os endereços do sandbox e da produção do Inter', () => {
    assert.equal(INTER_BASE_URL.production, 'https://cdpj.partners.bancointer.com.br');
    assert.equal(INTER_BASE_URL.sandbox, 'https://cdpj-sandbox.partners.uatinter.co');
  });
});

describe('Inter: token', () => {
  it('pede o token por client_credentials e o reutiliza', async () => {
    const r = rig(() => json(200, { status: 'ATIVA', valor: { original: '199.00' } }));
    await r.gw.fetchPayment('abc');
    await r.gw.fetchPayment('abc');
    assert.equal(r.tokens(), 1);
    const t = r.calls[0] as HttpRequest;
    assert.equal(t.method, 'POST');
    assert.equal(t.url, 'https://cdpj-sandbox.partners.uatinter.co/oauth/v2/token');
    assert.equal(t.headers['content-type'], 'application/x-www-form-urlencoded');
    const form = new URLSearchParams(t.body);
    assert.equal(form.get('grant_type'), 'client_credentials');
    assert.equal(form.get('client_id'), 'cid');
    assert.equal(form.get('client_secret'), 'csecret');
    assert.match(form.get('scope') ?? '', /cob\.write/);
    assert.equal(api(r.calls)[0]?.headers.authorization, `Bearer ${TOKEN}-1`);
  });
  it('renova o token perto de vencer e quando o Inter responde 401', async () => {
    let first = true;
    const r = rig(() => {
      if (first) {
        first = false;
        return json(401, {});
      }
      return json(200, { status: 'ATIVA', valor: { original: '1.00' } });
    });
    await r.gw.fetchPayment('abc');
    assert.equal(r.tokens(), 2, 'um 401 renova uma vez');
    assert.equal(api(r.calls).at(-1)?.headers.authorization, `Bearer ${TOKEN}-2`);
    r.advance(3600_000);
    await r.gw.fetchPayment('abc');
    assert.equal(r.tokens(), 3, 'token vencido é renovado');
  });
  it('401 repetido vira erro (sem laço)', async () => {
    const r = rig(() => json(401, {}));
    await assert.rejects(r.gw.fetchPayment('abc'), /401/);
    assert.equal(api(r.calls).length, 2);
  });
  it('token recusado vira erro', async () => {
    const gw = createInterGateway({ env: 'sandbox', clientId: 'a', clientSecret: 'b', pixKey: 'k', webhookToken: 'w'.repeat(40), transport: async () => json(400, { error: 'invalid_client' }) });
    await assert.rejects(gw.fetchPayment('x'), /token/);
  });
  it('envia x-conta-corrente só quando configurada', async () => {
    const a = rig(() => json(200, { status: 'ATIVA', valor: { original: '1.00' } }));
    await a.gw.fetchPayment('x');
    assert.equal(api(a.calls)[0]?.headers['x-conta-corrente'], undefined);
    const b = rig(() => json(200, { status: 'ATIVA', valor: { original: '1.00' } }), { account: '12345' });
    await b.gw.fetchPayment('x');
    assert.equal(api(b.calls)[0]?.headers['x-conta-corrente'], '12345');
  });
});

describe('Inter: criar cobrança PIX', () => {
  const ok = (req: HttpRequest) => {
    const txid = req.url.split('/').at(-1);
    return json(201, { txid, status: 'ATIVA', pixCopiaECola: '000201PIXCODE', calendario: { criacao: '2026-12-09T12:00:00.000Z', expiracao: 172800 } });
  };
  it('monta o PUT /pix/v2/cob/{txid} e devolve o copia e cola', async () => {
    const r = rig(ok);
    const c = await r.gw.createCharge(charge());
    const req = api(r.calls)[0] as HttpRequest;
    const txid = txidFor('o1:PIX:1');
    assert.equal(req.method, 'PUT');
    assert.equal(req.url, `https://cdpj-sandbox.partners.uatinter.co/pix/v2/cob/${txid}`);
    const body = JSON.parse(req.body ?? '{}');
    assert.deepEqual(body.valor, { original: '199.00' });
    assert.equal(body.chave, 'chave-pix@zinidtech.com.br');
    assert.equal(body.calendario.expiracao, 172800);
    assert.deepEqual(body.devedor, { cpf: '12345678909', nome: 'Maria Souza' });
    assert.equal(body.solicitacaoPagador, 'ZinidTech Academy - pedido abc');
    assert.equal(c.providerPaymentId, txid);
    assert.deepEqual(c.instructions, { pixCopyPaste: '000201PIXCODE' });
    assert.equal(c.expiresAt?.toISOString(), '2026-12-11T12:00:00.000Z');
  });
  it('sem CPF válido não envia devedor', async () => {
    for (const cpf of [null, '123']) {
      const r = rig(ok);
      await r.gw.createCharge(charge({ payer: { name: 'Maria', email: 'm@x.com', cpf } }));
      assert.equal(JSON.parse(api(r.calls)[0]?.body ?? '{}').devedor, undefined);
    }
  });
  it('recusa método que não seja PIX e valor não positivo', async () => {
    const r = rig(ok);
    await assert.rejects(r.gw.createCharge(charge({ method: 'BOLETO' })), /método/);
    await assert.rejects(r.gw.createCharge(charge({ amountCents: 0 })), /valor/);
    assert.equal(r.calls.length, 0);
    assert.deepEqual(r.gw.methods, ['PIX']);
  });
  it('repetir a mesma chave devolve a cobrança ativa já existente', async () => {
    const txid = txidFor('o1:PIX:1');
    const r = rig((req) =>
      req.method === 'PUT'
        ? json(409, { title: 'Cobrança já existe' })
        : json(200, { txid, status: 'ATIVA', valor: { original: '199.00' }, pixCopiaECola: '000201PIXCODE', calendario: { criacao: '2026-12-09T12:00:00.000Z', expiracao: 3600 } }),
    );
    assert.equal((await r.gw.createCharge(charge())).providerPaymentId, txid);
  });
  it('repetição com valor diferente falha', async () => {
    const r = rig((req) => (req.method === 'PUT' ? json(409, {}) : json(200, { txid: 'x', status: 'ATIVA', valor: { original: '1.00' }, pixCopiaECola: 'c' })));
    await assert.rejects(r.gw.createCharge(charge()), InterApiError);
  });
  it('erro do Inter não vaza o corpo (dados do pagador) na mensagem', async () => {
    const r = rig(() => json(400, { title: 'Dados inválidos', violacoes: [{ valor: '12345678909' }] }));
    await assert.rejects(r.gw.createCharge(charge()), (e: Error) => /400/.test(e.message) && !e.message.includes('12345678909') && e.name === 'InterApiError');
  });
  it('resposta sem copia e cola é erro', async () => {
    const r = rig(() => json(201, { txid: 'x' }));
    await assert.rejects(r.gw.createCharge(charge()), /pixCopiaECola/);
  });
  it('prazo mínimo de 60 segundos', async () => {
    const r = rig(ok);
    await r.gw.createCharge(charge({ expiresAt: new Date(r.clock() + 5000) }));
    assert.equal(JSON.parse(api(r.calls)[0]?.body ?? '{}').calendario.expiracao, 60);
  });
});

describe('Inter: consultar pagamento (fonte de verdade)', () => {
  const state = (body: unknown) => rig(() => json(200, body)).gw.fetchPayment('t');
  it('ATIVA é pendente', async () => {
    assert.deepEqual(await state({ status: 'ATIVA', valor: { original: '199.00' } }), { status: 'PENDING', amountCents: 19900, paidAt: null });
  });
  it('CONCLUIDA confirma com o valor efetivamente pago e o horário do Pix', async () => {
    const s = await state({ status: 'CONCLUIDA', valor: { original: '199.00' }, pix: [{ endToEndId: 'E1', valor: '199.00', horario: '2026-12-09T13:00:00.000Z' }] });
    assert.equal(s.status, 'CONFIRMED');
    assert.equal(s.amountCents, 19900);
    assert.equal(s.paidAt?.toISOString(), '2026-12-09T13:00:00.000Z');
  });
  it('o valor vem do Pix recebido, não do pedido (divergência aparece)', async () => {
    const s = await state({ status: 'CONCLUIDA', valor: { original: '199.00' }, pix: [{ endToEndId: 'E1', valor: '100.00', horario: '2026-12-09T13:00:00.000Z' }] });
    assert.equal(s.amountCents, 10000);
  });
  it('CONCLUIDA sem registro de Pix não confirma: erro', async () => {
    await assert.rejects(state({ status: 'CONCLUIDA', valor: { original: '199.00' } }), /sem registro/);
    await assert.rejects(state({ status: 'CONCLUIDA', valor: { original: '199.00' }, pix: [] }), /sem registro/);
  });
  it('removida é cancelada', async () => {
    for (const status of ['REMOVIDA_PELO_USUARIO_RECEBEDOR', 'REMOVIDA_PELO_PSP']) assert.equal((await state({ status, valor: { original: '1.00' } })).status, 'CANCELLED');
  });
  it('totalmente devolvido é REFUNDED; devolução parcial ou em processamento segue CONFIRMED', async () => {
    const pix = (devolucoes: unknown[]) => ({ status: 'CONCLUIDA', valor: { original: '199.00' }, pix: [{ endToEndId: 'E1', valor: '199.00', horario: '2026-12-09T13:00:00.000Z', devolucoes }] });
    assert.equal((await state(pix([{ id: 'r', valor: '199.00', status: 'DEVOLVIDO' }]))).status, 'REFUNDED');
    assert.equal((await state(pix([{ id: 'r', valor: '50.00', status: 'DEVOLVIDO' }]))).status, 'CONFIRMED');
    assert.equal((await state(pix([{ id: 'r', valor: '199.00', status: 'EM_PROCESSAMENTO' }]))).status, 'CONFIRMED');
  });
  it('situação desconhecida, HTTP de erro ou valor ilegível: erro (nunca adivinha)', async () => {
    await assert.rejects(state({ status: 'NOVA_SITUACAO', valor: { original: '1.00' } }), /desconhecida/);
    await assert.rejects(rig(() => json(404, { title: 'Não encontrada' })).gw.fetchPayment('t'), /404/);
    await assert.rejects(state({ status: 'ATIVA', valor: { original: 'abc' } }), InterApiError);
  });
});

describe('Inter: cancelar e reembolsar', () => {
  it('cancelar faz PATCH com REMOVIDA_PELO_USUARIO_RECEBEDOR', async () => {
    const r = rig(() => json(200, {}));
    await r.gw.cancelCharge('abc');
    const q = api(r.calls)[0] as HttpRequest;
    assert.equal(q.method, 'PATCH');
    assert.match(q.url, /\/pix\/v2\/cob\/abc$/);
    assert.deepEqual(JSON.parse(q.body ?? '{}'), { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' });
    await assert.rejects(rig(() => json(400, {})).gw.cancelCharge('abc'), /400/);
  });
  const paid = { status: 'CONCLUIDA', valor: { original: '199.00' }, pix: [{ endToEndId: 'E123', valor: '199.00', horario: '2026-12-09T13:00:00.000Z' }] };
  it('devolve o valor total pelo endToEndId do Pix recebido', async () => {
    const r = rig((req) => (req.method === 'GET' ? json(200, paid) : json(201, { status: 'EM_PROCESSAMENTO' })));
    await r.gw.refund('t1', 19900);
    const put = api(r.calls).find((c) => c.method === 'PUT') as HttpRequest;
    assert.match(put.url, /\/pix\/v2\/pix\/E123\/devolucao\/RFt1$/);
    assert.deepEqual(JSON.parse(put.body ?? '{}'), { valor: '199.00' });
  });
  it('recusa reembolso parcial e Pix múltiplos, sem chamar a devolução', async () => {
    const a = rig(() => json(200, paid));
    await assert.rejects(a.gw.refund('t1', 5000), /parcial/);
    const b = rig(() => json(200, { ...paid, pix: [...paid.pix, ...paid.pix] }));
    await assert.rejects(b.gw.refund('t1', 19900), /exatamente um/);
    assert.ok(![...a.calls, ...b.calls].some((c) => c.method === 'PUT'));
  });
  it('NAO_REALIZADO e erros do Inter viram falha', async () => {
    await assert.rejects(rig((q) => (q.method === 'GET' ? json(200, paid) : json(201, { status: 'NAO_REALIZADO' }))).gw.refund('t1', 19900), InterApiError);
    await assert.rejects(rig((q) => (q.method === 'GET' ? json(200, paid) : json(500, {}))).gw.refund('t1', 19900), /500/);
  });
  it('repetir a devolução já feita não falha', async () => {
    const r = rig((q) => (q.method === 'GET' ? json(200, q.url.includes('devolucao') ? { status: 'DEVOLVIDO' } : paid) : json(409, {})));
    await r.gw.refund('t1', 19900);
  });
});

describe('Inter: webhook', () => {
  const T = 'w'.repeat(40);
  const gw = rig(() => undefined).gw;
  const body = { pix: [{ endToEndId: 'E111', txid: 'tx1', valor: '199.00', horario: '2026-12-09T13:00:00.000Z', infoPagador: 'dado pessoal' }] };
  const verify = (query: Record<string, string | string[] | undefined>, b: unknown = body) => gw.verifyWebhook({ headers: {}, query, rawBody: JSON.stringify(b), body: b });
  it('sem token, com token errado ou repetido na URL: não autêntico', () => {
    assert.equal(verify({}), null);
    assert.equal(verify({ token: '' }), null);
    assert.equal(verify({ token: 'errado' }), null);
    assert.equal(verify({ token: ['a', T] }), null);
    assert.equal(verify({ token: `${T}x` }), null);
  });
  it('com o token certo devolve os eventos de Pix, sem dados do pagador', () => {
    const ev = verify({ token: T });
    assert.deepEqual(ev, [{ eventId: 'E111', type: 'PIX', providerPaymentId: 'tx1', payload: { endToEndId: 'E111', txid: 'tx1', valor: '199.00' } }]);
    assert.ok(!JSON.stringify(ev).includes('dado pessoal'));
  });
  it('uma notificação com vários Pix gera vários eventos; entradas inválidas são puladas', () => {
    const ev = verify({ token: T }, { pix: [{ endToEndId: 'E1', txid: 'a' }, { endToEndId: 'E2' }, { txid: 'c' }, null, { endToEndId: 'E3', txid: 'b' }] });
    assert.deepEqual(ev?.map((e) => e.eventId), ['E1', 'E3']);
  });
  it('devolução tem id de evento próprio (não é tomada por repetição do pagamento)', () => {
    const ev = verify({ token: T }, { pix: [{ endToEndId: 'E111', txid: 'tx1', valor: '199.00', devolucoes: [{ id: 'RFa', valor: '199.00', status: 'DEVOLVIDO' }] }] });
    assert.equal(ev?.[0]?.type, 'PIX_REFUND');
    assert.notEqual(ev?.[0]?.eventId, 'E111');
    assert.match(ev?.[0]?.eventId ?? '', /^E111:dev:RFa$/);
  });
  it('corpo autêntico sem lista de Pix: nada a processar', () => {
    assert.deepEqual(verify({ token: T }, {}), []);
    assert.deepEqual(verify({ token: T }, null), []);
  });
  it('cadastra o webhook com o token na URL e só aceita https', async () => {
    const r = rig(() => json(200, {}));
    await r.gw.registerWebhook('https://api.zinidtech.com.br');
    const q = api(r.calls)[0] as HttpRequest;
    assert.equal(q.method, 'PUT');
    assert.match(q.url, /\/pix\/v2\/webhook\/chave-pix%40zinidtech\.com\.br$/);
    assert.equal(JSON.parse(q.body ?? '{}').webhookUrl, `https://api.zinidtech.com.br/api/v1/webhooks/payments/inter?token=${T}`);
    await assert.rejects(r.gw.registerWebhook('http://api.zinidtech.com.br'), /https/);
    await assert.rejects(rig(() => json(400, {})).gw.registerWebhook('https://x.com.br'), /400/);
  });
});

describe('Inter: configuração', () => {
  const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db', ...authEnv };
  const inter = { INTER_CLIENT_ID: 'id', INTER_CLIENT_SECRET: 'segredo-do-inter', INTER_CERT_FILE: '/run/secrets/inter.crt', INTER_KEY_FILE: '/run/secrets/inter.key', INTER_PIX_KEY: 'chave', INTER_WEBHOOK_TOKEN: 'w'.repeat(32) };
  it('sem variáveis INTER_*, não há gateway', () => assert.equal(loadConfig(base).inter, null));
  it('configuração completa: sandbox por padrão', () => {
    const c = loadConfig({ ...base, ...inter });
    assert.equal(c.inter?.env, 'sandbox');
    assert.equal(c.inter?.account, null);
    assert.equal(c.inter?.certFile, '/run/secrets/inter.crt');
  });
  it('configuração parcial é recusada, sem vazar o segredo', () => {
    const { INTER_PIX_KEY: _omit, ...partial } = inter;
    assert.throws(() => loadConfig({ ...base, ...partial }), (e: unknown) => e instanceof ConfigError && /INTER_PIX_KEY/.test(e.message) && !e.message.includes('segredo-do-inter'));
  });
  it('token do webhook curto demais é recusado', () => {
    assert.throws(() => loadConfig({ ...base, ...inter, INTER_WEBHOOK_TOKEN: 'curto' }), /INTER_WEBHOOK_TOKEN/);
  });
});
