import type { OrderRecord, PaymentRecord } from '../../ports.ts';

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

function studentPayment(p: PaymentRecord) {
  return {
    id: p.id,
    method: p.method,
    status: p.status,
    amountCents: p.amountCents,
    expiresAt: iso(p.expiresAt),
    createdAt: p.createdAt.toISOString(),
    /** As instruções (PIX copia e cola, linha digitável) só fazem sentido enquanto o pagamento espera. */
    instructions: p.status === 'PENDING' ? p.data : null,
  };
}

/** Visão do aluno: sem ids do gateway. */
export function studentOrder(o: OrderRecord) {
  return {
    id: o.id,
    status: o.status,
    totalCents: o.totalCents,
    currency: o.currency,
    createdAt: o.createdAt.toISOString(),
    paidAt: iso(o.paidAt),
    cancelledAt: iso(o.cancelledAt),
    expiresAt: iso(o.expiresAt),
    items: o.items.map((i) => ({ courseId: i.courseId, title: i.title, unitPriceCents: i.unitPriceCents })),
    payments: o.payments.map(studentPayment),
  };
}

/** Visão administrativa: inclui o dono do pedido e os ids do gateway (para conciliação). */
export function adminOrder(o: OrderRecord) {
  return {
    ...studentOrder(o),
    userId: o.userId,
    items: o.items.map((i) => ({ id: i.id, courseId: i.courseId, title: i.title, unitPriceCents: i.unitPriceCents })),
    payments: o.payments.map((p) => ({ ...studentPayment(p), instructions: p.data, provider: p.provider, providerPaymentId: p.providerPaymentId, paidAt: iso(p.paidAt) })),
  };
}
