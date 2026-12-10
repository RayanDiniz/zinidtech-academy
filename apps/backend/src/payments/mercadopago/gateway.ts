import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ChargeRequest, ChargeResult, GatewayPaymentState, PaymentGateway, PaymentMethod, VerifiedWebhook, WebhookInput } from '../../ports.ts';
import type { HttpTransport } from '../inter/transport.ts';

/**
 * Adaptador do Mercado Pago: PIX (Checkout Transparente, API de pagamentos `/v1/payments`).
 * Cartão e boleto NÃO estão implementados (o cartão exige o formulário seguro do Mercado Pago no site).
 *
 * Escrito a partir da documentação pública do Mercado Pago (criar pagamento, cancelar, reembolsar e validar a assinatura
 * do webhook). NUNCA foi executado contra o Mercado Pago: valide com as credenciais de teste antes de usar
 * (ver docs/PAYMENTS.md, "Validação com credenciais de teste do Mercado Pago").
 */

export const MERCADO_PAGO_BASE_URL = 'https://api.mercadopago.com';
/** Mercado Pago usa a mesma URL com credenciais de teste ou de produção; quem decide é o token. */
export const NOTIFICATION_PATH = '/api/v1/webhooks/payments/mercado_pago';
/** Menor e maior prazo que pedimos para o PIX (o limite oficial não está na documentação lida; ver docs/PAYMENTS.md). */
const MIN_EXPIRY_MS = 30 * 60_000;
const MAX_EXPIRY_MS = 30 * 24 * 3_600_000;

export interface MercadoPagoOptions {
  /** Access token da aplicação (de teste ou de produção). Segredo. */
  accessToken: string;
  /** Assinatura secreta do webhook (painel da aplicação > Webhooks). Segredo. */
  webhookSecret: string;
  /** Endereço público https da API; se informado, cada cobrança leva `notification_url` própria. */
  notificationBaseUrl?: string | undefined;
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

/** Reais (número do JSON) para centavos, recusando o que não for valor com no máximo duas casas. */
export function amountToCents(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 10_000_000) throw new MercadoPagoApiError('valor monetário inválido na resposta', 0);
  const cents = Math.round(v * 100);
  if (Math.abs(v * 100 - cents) > 1e-6) throw new MercadoPagoApiError('valor monetário com mais de duas casas', 0);
  return cents;
}
/** Centavos para reais, enviado como número JSON (inteiro dividido por 100 resulta no valor de duas casas mais próximo). */
export function centsToAmount(cents: number): number {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error('valor inválido');
  return cents / 100;
}

/** Chave de idempotência aceita pelo Mercado Pago (1 a 128 caracteres): hash estável da chave lógica. */
export function idempotencyHeader(key: string): string {
  return createHash('sha256').update(key).digest('hex');
}

/** `2026-12-11T12:00:00.000+00:00`: formato com deslocamento, como no exemplo da documentação. */
export function expirationString(d: Date): string {
  return d.toISOString().replace('Z', '+00:00');
}

/** Mercado Pago aceita o id numérico como número ou texto; guardamos sempre texto com dígitos. */
function paymentId(v: unknown): string | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === 'string' && /^\d{1,20}$/.test(v)) return v;
  return null;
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
    const cause = Array.isArray(r.json?.cause) ? obj(r.json?.cause[0]) : null;
    const code = typeof cause?.code === 'number' || typeof cause?.code === 'string' ? ` código ${String(cause?.code).slice(0, 20)}` : '';
    const msg = str(r.json?.error) ?? str(r.json?.message);
    return new MercadoPagoApiError(`${what}: HTTP ${r.status}${msg !== null ? ` (${msg.slice(0, 80)})` : ''}${code}`, r.status);
  };

  async function readPayment(id: string): Promise<Record<string, unknown>> {
    const r = await call('GET', `/v1/payments/${encodeURIComponent(id)}`);
    if (r.status !== 200 || r.json === null) throw fail('consulta do pagamento', r);
    return r.json;
  }

  return {
    provider: 'MERCADO_PAGO',
    methods: ['PIX'] as readonly PaymentMethod[],

    async createCharge(req: ChargeRequest): Promise<ChargeResult> {
      if (req.method !== 'PIX') throw new Error('método não atendido pelo adaptador do Mercado Pago');
      if (req.amountCents <= 0) throw new Error('valor deve ser positivo');
      const t = now().getTime();
      const expires = new Date(Math.min(Math.max(req.expiresAt.getTime(), t + MIN_EXPIRY_MS), t + MAX_EXPIRY_MS));
      const [first = '', ...rest] = req.payer.name.trim().split(/\s+/);
      const body: Record<string, unknown> = {
        transaction_amount: centsToAmount(req.amountCents),
        description: req.description.slice(0, 200),
        payment_method_id: 'pix',
        date_of_expiration: expirationString(expires),
        external_reference: req.orderId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64),
        payer: {
          email: req.payer.email,
          ...(first !== '' ? { first_name: first.slice(0, 80) } : {}),
          ...(rest.length > 0 ? { last_name: rest.join(' ').slice(0, 80) } : {}),
          ...(req.payer.cpf !== null && /^\d{11}$/.test(req.payer.cpf) ? { identification: { type: 'CPF', number: req.payer.cpf } } : {}),
        },
        ...(opt.notificationBaseUrl !== undefined ? { notification_url: new URL(NOTIFICATION_PATH, opt.notificationBaseUrl).toString() } : {}),
      };
      const r = await call('POST', '/v1/payments', body, { 'x-idempotency-key': idempotencyHeader(req.idempotencyKey) });
      if (r.status !== 200 && r.status !== 201) throw fail('criação da cobrança', r);
      const j = r.json;
      const id = paymentId(j?.id);
      const code = str(obj(obj(j?.point_of_interaction)?.transaction_data)?.qr_code);
      if (j === null || id === null || code === null) throw new MercadoPagoApiError('resposta do Mercado Pago sem id ou código PIX', 0);
      // Cobrança já recusada ou cancelada na criação não serve para o aluno pagar.
      if (j.status !== 'pending') throw new MercadoPagoApiError('cobrança PIX não ficou pendente', 0);
      const exp = typeof j.date_of_expiration === 'string' ? Date.parse(j.date_of_expiration) : NaN;
      return { providerPaymentId: id, expiresAt: Number.isFinite(exp) ? new Date(exp) : expires, instructions: { pixCopyPaste: code } };
    },

    async fetchPayment(id: string): Promise<GatewayPaymentState> {
      if (paymentId(id) === null) throw new MercadoPagoApiError('identificador de pagamento inválido', 0);
      const j = await readPayment(id);
      const amountCents = amountToCents(j.transaction_amount);
      const approved = typeof j.date_approved === 'string' ? Date.parse(j.date_approved) : NaN;
      const paidAt = Number.isFinite(approved) ? new Date(approved) : null;
      switch (j.status) {
        case 'pending':
        case 'in_process':
        case 'authorized':
        // Disputa aberta sobre pagamento aprovado: sem ação automática; a decisão é do Mercado Pago e da administração.
        case 'in_mediation':
          return { status: 'PENDING', amountCents, paidAt: null };
        case 'approved':
          if (paidAt === null) throw new MercadoPagoApiError('pagamento aprovado sem data de aprovação', 0);
          return { status: 'CONFIRMED', amountCents, paidAt };
        case 'rejected':
          return { status: 'FAILED', amountCents, paidAt: null };
        case 'cancelled':
          return { status: 'CANCELLED', amountCents, paidAt: null };
        case 'refunded':
        // Estorno (chargeback): o dinheiro saiu da conta, então o acesso é cancelado como num reembolso.
        case 'charged_back':
          return { status: 'REFUNDED', amountCents, paidAt };
        default:
          // Situação desconhecida: não adivinha (um erro faz o Mercado Pago reenviar o evento).
          throw new MercadoPagoApiError('situação de pagamento desconhecida', 0);
      }
    },

    async cancelCharge(id: string): Promise<void> {
      if (paymentId(id) === null) throw new MercadoPagoApiError('identificador de pagamento inválido', 0);
      const r = await call('PUT', `/v1/payments/${id}`, { status: 'cancelled' });
      if (r.status >= 200 && r.status < 300) return;
      // Já cancelado (por exemplo, vencido): vale.
      if (r.status >= 400 && r.status < 500) {
        const again = await call('GET', `/v1/payments/${id}`);
        if (again.status === 200 && again.json?.status === 'cancelled') return;
      }
      throw fail('cancelamento da cobrança', r);
    },

    async refund(id: string, amountCents: number): Promise<void> {
      if (paymentId(id) === null) throw new MercadoPagoApiError('identificador de pagamento inválido', 0);
      const j = await readPayment(id);
      if (j.status === 'refunded') return;
      if (j.status !== 'approved') throw new MercadoPagoApiError('só é possível reembolsar pagamento aprovado', 0);
      if (amountToCents(j.transaction_amount) !== amountCents) throw new MercadoPagoApiError('reembolso parcial não é suportado', 0);
      const r = await call('POST', `/v1/payments/${id}/refunds`, { amount: centsToAmount(amountCents) }, {
        'x-idempotency-key': idempotencyHeader(`refund:${id}:${amountCents}`),
        // No PIX o reembolso pode ficar "em processamento"; com este cabeçalho a resposta diz isso claramente.
        'x-render-in-process-refunds': 'true',
      });
      if (r.status === 200 || r.status === 201) return;
      // Repetição: se o pagamento já consta como reembolsado, vale.
      if (r.status >= 400 && r.status < 500) {
        const again = await call('GET', `/v1/payments/${id}`);
        if (again.status === 200 && again.json?.status === 'refunded') return;
      }
      throw fail('reembolso', r);
    },

    verifyWebhook({ headers, query, body }: WebhookInput): VerifiedWebhook[] | null {
      // Assinatura: x-signature = "ts=...,v1=...". Manifesto: id:<data.id da URL>;request-id:<x-request-id>;ts:<ts>;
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
      // Sem data.id na URL não há como saber a que pagamento se refere: não é uma notificação de pagamento que possamos tratar.
      if (queryId === null) return null;
      const requestId = headers['x-request-id'];
      // Id alfanumérico vai em minúsculas no manifesto (regra da documentação).
      const manifest = `id:${queryId.toLowerCase()};${typeof requestId === 'string' && requestId !== '' ? `request-id:${requestId};` : ''}ts:${ts};`;
      const expected = createHmac('sha256', opt.webhookSecret).update(manifest).digest();
      const given = Buffer.from(v1.toLowerCase(), 'hex');
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

      // Autêntica. Só notificações de pagamento interessam; outros assuntos são aceitos e ignorados.
      const b = obj(body);
      const type = str(b?.type) ?? (typeof query.type === 'string' ? query.type : null);
      if (type !== 'payment') return [];
      const id = paymentId(queryId);
      const bodyId = paymentId(obj(b?.data)?.id);
      // O corpo não é assinado: se contradiz a URL (que é), a notificação é recusada.
      if (id === null || (bodyId !== null && bodyId !== id)) return null;
      const notificationId = typeof b?.id === 'number' || typeof b?.id === 'string' ? String(b.id).slice(0, 64) : null;
      const action = str(b?.action) ?? 'payment';
      return [
        {
          // Cada notificação tem id próprio; sem ele, usa pagamento + ts da assinatura (a repetição traz o mesmo ts).
          eventId: notificationId !== null ? `n:${notificationId}` : `p:${id}:${ts}`,
          type: action.slice(0, 60),
          providerPaymentId: id,
          payload: { paymentId: id, action: action.slice(0, 60), ...(notificationId !== null ? { notificationId } : {}) },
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
