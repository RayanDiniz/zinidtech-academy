import { createHash, timingSafeEqual } from 'node:crypto';
import type { ChargeRequest, ChargeResult, GatewayPaymentState, PaymentGateway, PaymentMethod, VerifiedWebhook, WebhookInput } from '../../ports.ts';
import type { HttpTransport } from './transport.ts';

/**
 * Adaptador do Banco Inter: PIX (cobrança imediata). Boleto NÃO está implementado.
 *
 * Escrito a partir do padrão da API Pix do Banco Central (que o Inter segue) e de fontes públicas; a documentação
 * oficial completa não pôde ser lida. NUNCA foi executado contra o Inter: valide no sandbox antes de usar
 * (ver docs/PAYMENTS.md, "Validação no sandbox do Inter").
 */

export const INTER_BASE_URL = { sandbox: 'https://cdpj-sandbox.partners.uatinter.co', production: 'https://cdpj.partners.bancointer.com.br' } as const;
/** Escopos pedidos no token. Os nomes devem ser conferidos no portal do Inter. */
export const INTER_SCOPES = 'cob.write cob.read pix.write pix.read webhook.write webhook.read';

export interface InterOptions {
  env: keyof typeof INTER_BASE_URL;
  clientId: string;
  clientSecret: string;
  /** Chave Pix da conta que recebe. */
  pixKey: string;
  /** Número da conta, só se a integração tiver mais de uma (cabeçalho x-conta-corrente). */
  account?: string | undefined;
  /** Segredo que o Inter devolve na URL do webhook (o Inter não assina as notificações). */
  webhookToken: string;
  transport: HttpTransport;
  now?: () => Date;
}
export type InterGateway = PaymentGateway & {
  /** Cadastra no Inter a URL que recebe as notificações de Pix (acrescenta o token). */
  registerWebhook(publicBaseUrl: string): Promise<void>;
};

export class InterApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'InterApiError';
    this.status = status;
  }
}

/** 149.9 reais em centavos, sem ponto flutuante: "149.90" -> 14990. */
export function decimalToCents(v: unknown): number {
  if (typeof v !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(v)) throw new InterApiError('valor monetário inválido na resposta', 0);
  const [int = '0', frac = ''] = v.split('.');
  return Number(int) * 100 + Number(frac.padEnd(2, '0'));
}
export function centsToDecimal(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('valor inválido');
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** txid de 32 caracteres alfanuméricos (faixa aceita: 26 a 35), derivado da chave de idempotência. */
export function txidFor(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 32);
}

export function createInterGateway(opt: InterOptions): InterGateway {
  const now = opt.now ?? (() => new Date());
  const base = INTER_BASE_URL[opt.env];
  let token: { value: string; expiresAt: number } | null = null;

  async function getToken(force: boolean): Promise<string> {
    if (!force && token !== null && token.expiresAt > now().getTime() + 60_000) return token.value;
    const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: opt.clientId, client_secret: opt.clientSecret, scope: INTER_SCOPES });
    const res = await opt.transport({ method: 'POST', url: `${base}/oauth/v2/token`, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: form.toString() });
    const j = res.status === 200 ? safeJson(res.body) : null;
    const access = str(obj(j)?.access_token);
    const ttl = obj(j)?.expires_in;
    if (access === null) throw new InterApiError('Inter recusou o pedido de token', res.status);
    token = { value: access, expiresAt: now().getTime() + (typeof ttl === 'number' && ttl > 0 ? ttl : 3600) * 1000 };
    return access;
  }

  /** Chamada autenticada; se o Inter responder 401, renova o token uma vez. */
  async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers: Record<string, string> = { authorization: `Bearer ${await getToken(attempt === 1)}`, accept: 'application/json' };
      if (opt.account !== undefined) headers['x-conta-corrente'] = opt.account;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await opt.transport({ method, url: `${base}${path}`, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      if (res.status === 401 && attempt === 0) continue;
      return { status: res.status, json: obj(safeJson(res.body)) };
    }
    throw new InterApiError('Inter não autenticou a chamada', 401);
  }
  const fail = (what: string, r: { status: number; json: Record<string, unknown> | null }): InterApiError =>
    // Só o código e o título do erro (sem corpo da resposta, que pode ter dados do pagador).
    new InterApiError(`${what}: HTTP ${r.status}${str(r.json?.title) ? ` (${str(r.json?.title)})` : ''}`, r.status);

  function toCharge(j: Record<string, unknown>, fallbackExpiry: Date): ChargeResult {
    const code = str(j.pixCopiaECola);
    const txid = str(j.txid);
    if (code === null || txid === null) throw new InterApiError('resposta do Inter sem pixCopiaECola/txid', 0);
    const cal = obj(j.calendario);
    const created = typeof cal?.criacao === 'string' ? Date.parse(cal.criacao) : NaN;
    const ttl = cal?.expiracao;
    const expiresAt = Number.isFinite(created) && typeof ttl === 'number' ? new Date(created + ttl * 1000) : fallbackExpiry;
    return { providerPaymentId: txid, expiresAt, instructions: { pixCopyPaste: code } };
  }

  async function readCob(txid: string): Promise<Record<string, unknown>> {
    const r = await call('GET', `/pix/v2/cob/${encodeURIComponent(txid)}`);
    if (r.status !== 200 || r.json === null) throw fail('consulta da cobrança', r);
    return r.json;
  }

  return {
    provider: 'INTER',
    methods: ['PIX'] as readonly PaymentMethod[],

    async createCharge(req: ChargeRequest): Promise<ChargeResult> {
      if (req.method !== 'PIX') throw new Error('método não atendido pelo adaptador do Inter');
      if (req.amountCents <= 0) throw new Error('valor deve ser positivo');
      const txid = txidFor(req.idempotencyKey);
      const seconds = Math.max(60, Math.floor((req.expiresAt.getTime() - now().getTime()) / 1000));
      const original = centsToDecimal(req.amountCents);
      const body: Record<string, unknown> = {
        calendario: { expiracao: seconds },
        valor: { original },
        chave: opt.pixKey,
        solicitacaoPagador: req.description.slice(0, 140),
        ...(req.payer.cpf !== null && /^\d{11}$/.test(req.payer.cpf) ? { devedor: { cpf: req.payer.cpf, nome: req.payer.name.slice(0, 200) } } : {}),
      };
      const r = await call('PUT', `/pix/v2/cob/${txid}`, body);
      if (r.status >= 200 && r.status < 300 && r.json !== null) return toCharge(r.json, req.expiresAt);
      // Repetição da mesma chave: o txid já existe. Se for a mesma cobrança, devolve-a em vez de falhar.
      if (r.status >= 400 && r.status < 500) {
        const existing = await call('GET', `/pix/v2/cob/${txid}`);
        const valor = obj(existing.json?.valor);
        if (existing.status === 200 && existing.json !== null && existing.json.status === 'ATIVA' && valor?.original === original) return toCharge(existing.json, req.expiresAt);
      }
      throw fail('criação da cobrança', r);
    },

    async fetchPayment(txid: string): Promise<GatewayPaymentState> {
      const j = await readCob(txid);
      const requested = decimalToCents(obj(j.valor)?.original);
      switch (j.status) {
        case 'ATIVA':
          return { status: 'PENDING', amountCents: requested, paidAt: null };
        case 'REMOVIDA_PELO_USUARIO_RECEBEDOR':
        case 'REMOVIDA_PELO_PSP':
          return { status: 'CANCELLED', amountCents: requested, paidAt: null };
        case 'CONCLUIDA': {
          // Só confirma com o registro do Pix recebido; o valor é o efetivamente pago, não o pedido.
          const pix = Array.isArray(j.pix) ? j.pix.map(obj).filter((p): p is Record<string, unknown> => p !== null) : [];
          if (pix.length === 0) throw new InterApiError('cobrança concluída sem registro de Pix', 0);
          const paid = pix.reduce((sum, p) => sum + decimalToCents(p.valor), 0);
          const times = pix.map((p) => (typeof p.horario === 'string' ? Date.parse(p.horario) : NaN)).filter(Number.isFinite);
          const refunded = pix.every((p) => {
            const devs = Array.isArray(p.devolucoes) ? p.devolucoes.map(obj) : [];
            const done = devs.reduce((s, d) => (d !== null && d.status === 'DEVOLVIDO' ? s + decimalToCents(d.valor) : s), 0);
            return done >= decimalToCents(p.valor);
          });
          return { status: refunded ? 'REFUNDED' : 'CONFIRMED', amountCents: paid, paidAt: times.length > 0 ? new Date(Math.min(...times)) : null };
        }
        default:
          // Situação desconhecida: não adivinha (um erro faz o gateway reenviar o evento).
          throw new InterApiError('situação de cobrança desconhecida', 0);
      }
    },

    async cancelCharge(txid: string): Promise<void> {
      const r = await call('PATCH', `/pix/v2/cob/${encodeURIComponent(txid)}`, { status: 'REMOVIDA_PELO_USUARIO_RECEBEDOR' });
      if (r.status < 200 || r.status >= 300) throw fail('cancelamento da cobrança', r);
    },

    async refund(txid: string, amountCents: number): Promise<void> {
      const j = await readCob(txid);
      const pix = Array.isArray(j.pix) ? j.pix.map(obj) : [];
      const only = pix.length === 1 ? pix[0] : null;
      const e2e = str(only?.endToEndId);
      if (only === null || only === undefined || e2e === null) throw new InterApiError('reembolso automático exige exatamente um Pix recebido', 0);
      if (decimalToCents(only.valor) !== amountCents) throw new InterApiError('reembolso parcial não é suportado', 0);
      const id = `RF${txid.slice(0, 32)}`;
      const path = `/pix/v2/pix/${encodeURIComponent(e2e)}/devolucao/${id}`;
      const r = await call('PUT', path, { valor: centsToDecimal(amountCents) });
      const ok = (x: { status: number; json: Record<string, unknown> | null }): boolean => x.status >= 200 && x.status < 300 && x.json?.status !== 'NAO_REALIZADO';
      if (ok(r)) return;
      // Repetição: a devolução com este id já existe; se está em curso ou concluída, vale.
      if (r.status >= 400 && r.status < 500) {
        const again = await call('GET', path);
        if (ok(again) && again.json !== null) return;
      }
      throw fail('devolução do Pix', r);
    },

    verifyWebhook({ query, body }: WebhookInput): VerifiedWebhook[] | null {
      // O Inter não assina as notificações: a autenticidade vem do segredo que cadastramos na URL (comparação em tempo constante).
      const given = typeof query.token === 'string' ? query.token : '';
      const a = createHash('sha256').update(given).digest();
      const b = createHash('sha256').update(opt.webhookToken).digest();
      if (given === '' || !timingSafeEqual(a, b)) return null;
      const list = obj(body)?.pix;
      if (!Array.isArray(list)) return [];
      const events: VerifiedWebhook[] = [];
      for (const raw of list) {
        const p = obj(raw);
        const e2e = str(p?.endToEndId);
        const txid = str(p?.txid);
        if (p === null || e2e === null || txid === null) continue;
        const devIds = (Array.isArray(p.devolucoes) ? p.devolucoes : []).map((d) => str(obj(d)?.id)).filter((x): x is string => x !== null);
        // Devolução reusa o endToEndId do Pix original: ganha id de evento próprio, senão seria tomada por repetição.
        const refund = devIds.length > 0;
        events.push({
          eventId: refund ? `${e2e}:dev:${devIds.sort().join(',')}` : e2e,
          type: refund ? 'PIX_REFUND' : 'PIX',
          providerPaymentId: txid,
          // Sem dados do pagador (infoPagador/devedor): só o necessário para auditoria.
          payload: { endToEndId: e2e, txid, ...(typeof p.valor === 'string' ? { valor: p.valor } : {}) },
        });
      }
      return events;
    },

    async registerWebhook(publicBaseUrl: string): Promise<void> {
      const url = new URL('/api/v1/webhooks/payments/inter', publicBaseUrl);
      if (url.protocol !== 'https:') throw new Error('o Inter exige webhook em https');
      url.searchParams.set('token', opt.webhookToken);
      const r = await call('PUT', `/pix/v2/webhook/${encodeURIComponent(opt.pixKey)}`, { webhookUrl: url.toString() });
      if (r.status < 200 || r.status >= 300) throw fail('cadastro do webhook', r);
    },
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
