import type { ChargeRequest, ChargeResult, GatewayPaymentState, PaymentGateway, PaymentMethod, VerifiedWebhook, WebhookInput } from '../../src/ports.ts';

interface Charge { request: ChargeRequest; state: GatewayPaymentState; refunded: boolean; cancelled: boolean }

/**
 * Gateway de TESTE. Existe só em test/: não faz parte do produto (nenhum gateway real está implementado).
 * A "assinatura" é o cabeçalho x-fake-signature igual ao segredo; o corpo não decide nada (a consulta decide).
 */
export class FakeGateway implements PaymentGateway {
  readonly provider = 'INTER' as const;
  readonly methods: readonly PaymentMethod[] = ['PIX', 'BOLETO'];
  readonly secret = 'segredo-de-teste';
  charges = new Map<string, Charge>();
  byKey = new Map<string, string>();
  failCreate = false;
  failFetch = false;
  failRefund = false;
  failCancel = false;
  fetchCalls = 0;
  private n = 0;
  now: () => Date;
  constructor(now: () => Date) {
    this.now = now;
  }

  async createCharge(request: ChargeRequest): Promise<ChargeResult> {
    if (this.failCreate) throw new Error('gateway fora do ar');
    const known = this.byKey.get(request.idempotencyKey);
    if (known !== undefined) return { providerPaymentId: known, expiresAt: request.expiresAt, instructions: { pixCopyPaste: '000201PIXREPETIDO' } };
    const id = `fake_${++this.n}`;
    this.charges.set(id, { request, state: { status: 'PENDING', amountCents: request.amountCents, paidAt: null }, refunded: false, cancelled: false });
    this.byKey.set(request.idempotencyKey, id);
    return {
      providerPaymentId: id,
      expiresAt: request.expiresAt,
      instructions: request.method === 'PIX' ? { pixCopyPaste: `000201PIX${this.n}` } : { boletoDigitableLine: `34191.BOL${this.n}` },
    };
  }
  async fetchPayment(id: string): Promise<GatewayPaymentState> {
    this.fetchCalls++;
    if (this.failFetch) throw new Error('gateway fora do ar');
    const c = this.charges.get(id);
    if (!c) throw new Error('cobrança desconhecida');
    return { ...c.state };
  }
  async cancelCharge(id: string): Promise<void> {
    if (this.failCancel) throw new Error('gateway fora do ar');
    const c = this.charges.get(id);
    if (c) c.cancelled = true;
  }
  async refund(id: string, amountCents: number): Promise<void> {
    if (this.failRefund) throw new Error('gateway recusou');
    const c = this.charges.get(id);
    if (!c || c.state.status !== 'CONFIRMED' || amountCents !== c.state.amountCents) throw new Error('reembolso inválido');
    c.refunded = true;
    c.state = { ...c.state, status: 'REFUNDED' };
  }
  verifyWebhook({ headers, body }: WebhookInput): VerifiedWebhook[] | null {
    if (headers['x-fake-signature'] !== this.secret) return null;
    const b = body as { eventId?: unknown; type?: unknown; paymentId?: unknown; batch?: unknown } | null;
    // Notificação em lote: { batch: [{ eventId, paymentId }] }
    if (Array.isArray(b?.batch)) {
      return (b.batch as { eventId: string; paymentId: string | null }[]).map((e) => ({ eventId: e.eventId, type: 'PAYMENT', providerPaymentId: e.paymentId, payload: { paymentId: e.paymentId } }));
    }
    if (typeof b?.eventId !== 'string' || typeof b.type !== 'string') return null;
    const providerPaymentId = typeof b.paymentId === 'string' ? b.paymentId : null;
    return [{ eventId: b.eventId, type: b.type, providerPaymentId, payload: { type: b.type, paymentId: providerPaymentId } }];
  }

  // --- apoio de teste
  /** O pagador pagou (no "banco"). Não avisa ninguém: o webhook é separado. */
  pay(id: string, over: Partial<GatewayPaymentState> = {}): void {
    const c = this.charges.get(id) as Charge;
    c.state = { status: 'CONFIRMED', amountCents: c.state.amountCents, paidAt: this.now(), ...over };
  }
  setStatus(id: string, status: GatewayPaymentState['status']): void {
    const c = this.charges.get(id) as Charge;
    c.state = { ...c.state, status };
  }
  lastId(): string {
    return `fake_${this.n}`;
  }
  webhook(eventId: string, paymentId: string | null, type = 'PAYMENT', signature: string | null = this.secret) {
    return { headers: signature === null ? {} : { 'x-fake-signature': signature }, body: { eventId, type, paymentId } };
  }
}
