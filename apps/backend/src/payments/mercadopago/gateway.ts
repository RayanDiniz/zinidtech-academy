import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ChargeRequest, ChargeResult, GatewayPaymentState, PaymentGateway, PaymentMethod, VerifiedWebhook, WebhookInput } from '../../ports.ts';
import type { HttpTransport } from '../inter/transport.ts';

/**
 * Adaptador do Mercado Pago: PIX pela API **Orders** (`/v1/orders`, Checkout Transparente), a que o Mercado Pago
 * continua evoluindo (a API de Payments só recebe correções).
 * Cartão e boleto NÃO estão implementados (o cartão exige o formulário seguro do Mercado Pago no site).
 *
 * Escrito a partir da documentação pública do Mercado Pago (criar, consultar, cancelar e reembolsar order; status da
 * order; assinatura do webhook). NUNCA foi executado contra o Mercado Pago: valide com as credenciais de teste antes de
 * usar (ver docs/PAYMENTS.md, "Validação com credenciais de teste do Mercado Pago").
 *
 * O identificador guardado como `providerPaymentId` é o id da ORDER (ORD...): é o que as consultas, o cancelamento, o
 * reembolso e o webhook usam.
 */

export const MERCADO_PAGO_BASE_URL = 'https://api.mercadopago.com';
/** Prazo do PIX aceito pelo Mercado Pago: de 30 minutos a 30 dias (documentação da Orders). */
const MIN_EXPIRY_MS = 30 * 60_000;
const MAX_EXPIRY_MS = 30 * 24 * 3_600_000;

export interface MercadoPagoOptions {
  /** Access token da aplicação (de teste ou de produção). Segredo. */
  accessToken: string;
  /** Assinatura secreta do webhook (painel da aplicação > Webhooks). Segredo. */
  webhookSecret: string;
  transport: HttpTransport;
  now?: () => Date;
}

export class MercadoPagoApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'MercadoPagoApiError';
    this.status = status;
  }
}

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Valor da API (texto "199.90", ou número, por tolerância) para centavos, recusando mais de duas casas. */
export function amountToCents(v: unknown): number {
  let n: number;
  if (typeof v === 'string' && /^\d{1,10}(\.\d{1,2})?$/.test(v)) {
    const [int = '0', frac = ''] = v.split('.');
    return Number(int) * 100 + Number(frac.padEnd(2, '0'));
  }
  if (typeof v === 'number') n = v;
  else throw new MercadoPagoApiError('valor monetário inválido na resposta', 0);
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new MercadoPagoApiError('valor monetário inválido na resposta', 0);
  const cents = Math.round(n * 100);
  if (Math.abs(n * 100 - cents) > 1e-6) throw new MercadoPagoApiError('valor monetário com mais de duas casas', 0);
  return cents;
}
/** Centavos para texto com duas casas ("19990" -> "199.90"), sem ponto flutuante. */
export function centsToAmount(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('valor inválido');
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

/** Chave de idempotência aceita pelo Mercado Pago (1 a 128 caracteres): hash estável da chave lógica. */
export function idempotencyHeader(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** Duração ISO 8601 em minutos inteiros, na forma `P{d}DT{h}H{m}M` (ex.: 2880 min -> `P2DT0H0M`). */
export function isoDuration(minutes: number): string {
  const m = Math.max(1, Math.floor(minutes));
  return `P${Math.floor(m / 1440)}DT${Math.floor((m % 1440) / 60)}H${m % 60}M`;
}

/** Id de order do Mercado Pago (ORD + 26 caracteres, em maiúsculas). Valida também o que entra nos caminhos da API. */
function orderId(v: unknown): string | null {
  return typeof v === 'string' && /^ORD[0-9A-Z]{10,40}$/.test(v.toUpperCase()) ? v.toUpperCase() : null;
}

export function createMercadoPagoGateway(opt: MercadoPagoOptions): PaymentGateway {
  const now = opt.now ?? (() => new Date());

  async function call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown> | null }> {
    const headers: Record<string, string> = { authorization: `Bearer ${opt.accessToken}`, accept: 'application/json', ...extra };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await opt.transport({ method, url: `${MERCADO_PAGO_BASE_URL}${path}`, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, json: obj(safeJson(res.body)) };
  }
  const fail = (what: string, r: { status: number; json: Record<string, unknown> | null }): MercadoPagoApiError => {
    // Só o código HTTP e o código/mensagem curta do erro (sem o corpo, que pode ter dados do pagador).
    const first = Array.isArray(r.json?.errors) ? obj(r.json?.errors[0]) : null;
    const code = str(first?.code) ?? str(r.json?.error) ?? str(r.json?.message);
    return new MercadoPagoApiError(`${what}: HTTP ${r.status}${code !== null ? ` (${code.slice(0, 80)})` : ''}`, r.status);
  };
  const errorCode = (r: { json: Record<string, unknown> | null }): string | null => {
    const first = Array.isArray(r.json?.errors) ? obj(r.json?.errors[0]) : null;
    return str(first?.code);
  };

  async function readOrder(id: string): Promise<Record<string, unknown>> {
    const r = await call('GET', `/v1/orders/${id}`);
    if (r.status !== 200 || r.json === null) throw fail('consulta da order', r);
    return r.json;
  }
  const requireId = (id: string): string => {
    const ok = orderId(id);
    if (ok === null) throw new MercadoPagoApiError('identificador de order inválido', 0);
    return ok;
  };

  return {
    provider: 'MERCADO_PAGO',
    methods: ['PIX'] as readonly PaymentMethod[],

    async createCharge(req: ChargeRequest): Promise<ChargeResult> {
      if (req.method !== 'PIX') throw new Error('método não atendido pelo adaptador do Mercado Pago');
      if (req.amountCents <= 0) throw new Error('valor deve ser positivo');
      const t = now().getTime();
      const expires = new Date(Math.min(Math.max(req.expiresAt.getTime(), t + MIN_EXPIRY_MS), t + MAX_EXPIRY_MS));
      const amount = centsToAmount(req.amountCents);
      const body = {
        type: 'online',
        processing_mode: 'automatic',
        total_amount: amount,
        external_reference: req.orderId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64),
        transactions: { payments: [{ amount, payment_method: { id: 'pix', type: 'bank_transfer' }, expiration_time: isoDuration((expires.getTime() - t) / 60_000) }] },
        // Só o e-mail: é o único campo do pagador marcado como obrigatório na documentação lida.
        payer: { email: req.payer.email },
      };
      const r = await call('POST', '/v1/orders', body, { 'x-idempotency-key': idempotencyHeader(req.idempotencyKey) });
      if (r.status !== 200 && r.status !== 201) throw fail('criação da cobrança', r);
      const j = r.json;
      const id = orderId(j?.id);
      const payments = obj(j?.transactions)?.payments;
      const pm = Array.isArray(payments) ? obj(obj(payments[0])?.payment_method) : null;
      const code = str(pm?.qr_code);
      if (j === null || id === null || code === null) throw new MercadoPagoApiError('resposta do Mercado Pago sem id da order ou código PIX', 0);
      // Cobrança já recusada, cancelada ou vencida na criação não serve para o aluno pagar.
      if (j.status !== 'action_required' && j.status !== 'created' && j.status !== 'processing') throw new MercadoPagoApiError('cobrança PIX não ficou aguardando pagamento', 0);
      return { providerPaymentId: id, expiresAt: expires, instructions: { pixCopyPaste: code } };
    },

    async fetchPayment(rawId: string): Promise<GatewayPaymentState> {
      const j = await readOrder(requireId(rawId));
      const total = amountToCents(j.total_amount);
      const updated = typeof j.last_updated_date === 'string' ? Date.parse(j.last_updated_date) : NaN;
      // A documentação lida não traz a data do pagamento na order: usa a última atualização (ou agora) como aproximação.
      const paidAt = Number.isFinite(updated) ? new Date(updated) : now();
      const detail = str(j.status_detail);
      switch (j.status) {
        case 'created':
        case 'processing':
        case 'action_required':
          return { status: 'PENDING', amountCents: total, paidAt: null };
        case 'processed':
          if (detail === 'accredited') return { status: 'CONFIRMED', amountCents: j.total_paid_amount !== undefined ? amountToCents(j.total_paid_amount) : total, paidAt };
          // Reembolso parcial: o pagamento continua válido (o acesso permanece).
          if (detail === 'partially_refunded') return { status: 'CONFIRMED', amountCents: total, paidAt };
          if (detail === 'refunded') return { status: 'REFUNDED', amountCents: total, paidAt };
          throw new MercadoPagoApiError('detalhe de situação desconhecido', 0);
        case 'refunded':
        // Estorno (chargeback): o dinheiro saiu da conta, então o acesso é cancelado como num reembolso.
        case 'charged_back':
          return { status: 'REFUNDED', amountCents: total, paidAt };
        case 'failed':
          return { status: 'FAILED', amountCents: total, paidAt: null };
        case 'canceled':
        // PIX vencido sem pagamento: equivale a cancelado.
        case 'expired':
          return { status: 'CANCELLED', amountCents: total, paidAt: null };
        default:
          // Situação desconhecida: não adivinha (um erro faz o Mercado Pago reenviar o evento).
          throw new MercadoPagoApiError('situação de order desconhecida', 0);
      }
    },

    async cancelCharge(rawId: string): Promise<void> {
      const id = requireId(rawId);
      const r = await call('POST', `/v1/orders/${id}/cancel`, undefined, { 'x-idempotency-key': idempotencyHeader(`cancel:${id}`) });
      if (r.status >= 200 && r.status < 300) return;
      // Já cancelada ou vencida: vale.
      if (r.status === 409 || r.status === 400) {
        if (errorCode(r) === 'order_already_canceled') return;
        const again = await call('GET', `/v1/orders/${id}`);
        if (again.status === 200 && (again.json?.status === 'canceled' || again.json?.status === 'expired')) return;
      }
      throw fail('cancelamento da cobrança', r);
    },

    async refund(rawId: string, amountCents: number): Promise<void> {
      const id = requireId(rawId);
      const j = await readOrder(id);
      if (j.status === 'refunded' || (j.status === 'processed' && j.status_detail === 'refunded')) return;
      if (j.status !== 'processed') throw new MercadoPagoApiError('só é possível reembolsar order paga', 0);
      if (amountToCents(j.total_amount) !== amountCents) throw new MercadoPagoApiError('reembolso parcial não é suportado', 0);
      // Sem corpo: reembolso total. No PIX o reembolso pode ficar "em processamento"; como no Inter, o pedido já é marcado como reembolsado.
      const r = await call('POST', `/v1/orders/${id}/refund`, undefined, { 'x-idempotency-key': idempotencyHeader(`refund:${id}:${amountCents}`) });
      if (r.status === 200 || r.status === 201) return;
      // Repetição: se a order já consta como reembolsada, vale.
      if (r.status >= 400 && r.status < 500) {
        if (errorCode(r) === 'order_already_refunded') return;
        const again = await call('GET', `/v1/orders/${id}`);
        if (again.status === 200 && (again.json?.status === 'refunded' || again.json?.status_detail === 'refunded')) return;
      }
      throw fail('reembolso', r);
    },

    verifyWebhook({ headers, query, body }: WebhookInput): VerifiedWebhook[] | null {
      // Assinatura: x-signature = "ts=...,v1=...". Manifesto: id:<data.id da URL, minúsculo>;request-id:<x-request-id>;ts:<ts>;
      const sig = headers['x-signature'];
      if (typeof sig !== 'string') return null;
      let ts: string | null = null;
      let v1: string | null = null;
      for (const part of sig.split(',')) {
        const [k, ...v] = part.trim().split('=');
        if (k === 'ts') ts = v.join('=');
        else if (k === 'v1') v1 = v.join('=');
      }
      if (ts === null || ts === '' || v1 === null || !/^[0-9a-f]{64}$/i.test(v1)) return null;
      const rawId = query['data.id'];
      const queryId = typeof rawId === 'string' && rawId !== '' ? rawId : null;
      // Sem data.id na URL não há como saber a que order se refere (e o que a assinatura cobre).
      if (queryId === null) return null;
      const requestId = headers['x-request-id'];
      const manifest = `id:${queryId.toLowerCase()};${typeof requestId === 'string' && requestId !== '' ? `request-id:${requestId};` : ''}ts:${ts};`;
      const expected = createHmac('sha256', opt.webhookSecret).update(manifest).digest();
      const given = Buffer.from(v1.toLowerCase(), 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

      // Autêntica. Só notificações de order interessam; outros assuntos são aceitos e ignorados.
      const b = obj(body);
      const type = str(b?.type) ?? (typeof query.type === 'string' ? query.type : null);
      if (type !== 'order') return [];
      const id = orderId(queryId);
      const bodyId = orderId(obj(b?.data)?.id);
      // O corpo não é assinado: se contradiz a URL (que é), a notificação é recusada.
      if (id === null || (bodyId !== null && bodyId !== id)) return null;
      const notificationId = typeof b?.id === 'number' || typeof b?.id === 'string' ? String(b.id).slice(0, 64) : null;
      const action = str(b?.action) ?? 'order';
      return [
        {
          // Cada notificação tem id próprio; sem ele, usa order + ts da assinatura (a repetição traz o mesmo ts).
          eventId: notificationId !== null ? `n:${notificationId}` : `o:${id}:${ts}`,
          type: action.slice(0, 60),
          providerPaymentId: id,
          payload: { orderId: id, action: action.slice(0, 60), ...(notificationId !== null ? { notificationId } : {}) },
        },
      ];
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
