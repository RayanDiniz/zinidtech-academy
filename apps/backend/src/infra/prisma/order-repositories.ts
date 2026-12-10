import type { PrismaClient } from '@prisma/client';
import type {
  AccessType, ApplyPaymentOutcome, CreateOrderOutcome, EnrollmentRecord, GrantEnrollmentOutcome, OrderRecord, OrderRepository, PaymentRecord, RegisterPaymentOutcome, WebhookRecord,
} from '../../ports.ts';

/**
 * Repositório de pedidos, pagamentos e matrículas.
 * Criar pedido, registrar/aplicar pagamento, cancelar, reembolsar, gravar webhooks e liberar matrículas são funções
 * PL/pgSQL da migração `20260105000000_orders` (testadas em PostgreSQL real); aqui só as chamamos.
 * Ainda não foi executado através do Prisma Client neste ambiente (ver docs/PAYMENTS.md).
 */

const ORDER_SELECT = {
  id: true, userId: true, status: true, totalCents: true, currency: true, paidAt: true, cancelledAt: true, expiresAt: true, createdAt: true,
  items: { select: { id: true, courseId: true, titleSnapshot: true, unitPriceCents: true } },
  payments: {
    orderBy: { createdAt: 'asc' as const },
    select: { id: true, orderId: true, provider: true, providerPaymentId: true, method: true, status: true, amountCents: true, paidAt: true, expiresAt: true, paymentData: true, createdAt: true },
  },
} as const;

interface OrderRow {
  id: string; userId: string; status: OrderRecord['status']; totalCents: number; currency: string; paidAt: Date | null; cancelledAt: Date | null; expiresAt: Date | null; createdAt: Date;
  items: { id: string; courseId: string; titleSnapshot: string; unitPriceCents: number }[];
  payments: (Omit<PaymentRecord, 'data'> & { paymentData: unknown })[];
}
const toOrder = (r: OrderRow): OrderRecord => ({
  id: r.id, userId: r.userId, status: r.status, totalCents: r.totalCents, currency: r.currency, paidAt: r.paidAt, cancelledAt: r.cancelledAt, expiresAt: r.expiresAt, createdAt: r.createdAt,
  items: r.items.map((i) => ({ id: i.id, courseId: i.courseId, title: i.titleSnapshot, unitPriceCents: i.unitPriceCents })),
  payments: r.payments.map((p) => ({
    id: p.id, orderId: p.orderId, provider: p.provider, providerPaymentId: p.providerPaymentId, method: p.method, status: p.status, amountCents: p.amountCents,
    paidAt: p.paidAt, expiresAt: p.expiresAt, data: (p.paymentData ?? {}) as Record<string, unknown>, createdAt: p.createdAt,
  })),
});

const ENROLLMENT_SELECT = {
  id: true, userId: true, courseId: true, source: true, status: true, accessType: true, startedAt: true, expiresAt: true, cancelledAt: true, grantedById: true,
  course: { select: { title: true } }, orderItem: { select: { orderId: true } },
} as const;
interface EnrollmentRow {
  id: string; userId: string; courseId: string; source: EnrollmentRecord['source']; status: EnrollmentRecord['status']; accessType: AccessType; startedAt: Date;
  expiresAt: Date | null; cancelledAt: Date | null; grantedById: string | null; course: { title: string }; orderItem: { orderId: string } | null;
}
const toEnrollment = (r: EnrollmentRow): EnrollmentRecord => ({
  id: r.id, userId: r.userId, courseId: r.courseId, courseTitle: r.course.title, source: r.source, status: r.status, accessType: r.accessType, startedAt: r.startedAt,
  expiresAt: r.expiresAt, cancelledAt: r.cancelledAt, grantedById: r.grantedById, orderId: r.orderItem?.orderId ?? null,
});

export function createOrderRepository(prisma: PrismaClient): OrderRepository {
  const findOrder = async (id: string): Promise<OrderRecord | null> => {
    const r = await prisma.order.findUnique({ where: { id }, select: ORDER_SELECT });
    return r === null ? null : toOrder(r as unknown as OrderRow);
  };
  return {
    async createOrder({ userId, items, now, expiresAt }): Promise<CreateOrderOutcome> {
      const rows = await prisma.$queryRaw<{ outcome: string; order_id: string | null; course_id: string | null }[]>`
        SELECT outcome, order_id, course_id FROM order_create(
          ${userId}::uuid, ${items.map((i) => i.courseId)}::uuid[], ${items.map((i) => i.title)}::text[], ${items.map((i) => i.priceCents)}::integer[],
          ${now}::timestamptz, ${expiresAt}::timestamptz)`;
      const r = rows[0];
      if (r === undefined) return { kind: 'invalid' };
      if ((r.outcome === 'created' || r.outcome === 'paid_free') && r.order_id !== null) return { kind: r.outcome, orderId: r.order_id };
      if ((r.outcome === 'unavailable' || r.outcome === 'already_enrolled') && r.course_id !== null) return { kind: r.outcome, courseId: r.course_id };
      if (r.outcome === 'pending_exists' && r.course_id !== null && r.order_id !== null) return { kind: 'pending_exists', courseId: r.course_id, orderId: r.order_id };
      return r.outcome === 'no_user' ? { kind: 'no_user' } : { kind: 'invalid' };
    },
    findOrder,
    async listOrders(filter, page) {
      const where = { ...(filter.userId ? { userId: filter.userId } : {}), ...(filter.status ? { status: filter.status } : {}) };
      const [items, total] = await Promise.all([
        prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, skip: page.skip, take: page.take, select: ORDER_SELECT }),
        prisma.order.count({ where }),
      ]);
      return { items: (items as unknown as OrderRow[]).map(toOrder), total };
    },
    async expireStale(userId, now) {
      await prisma.$queryRaw`SELECT orders_expire_stale(${userId}::uuid, ${now}::timestamptz) AS n`;
    },
    async findPayer(userId) {
      return prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true, cpfEncrypted: true } });
    },
    async registerPayment(i): Promise<RegisterPaymentOutcome> {
      const data = JSON.stringify(i.data);
      const rows = await prisma.$queryRaw<{ outcome: string; payment_id: string | null }[]>`
        SELECT outcome, payment_id FROM payment_register(
          ${i.orderId}::uuid, ${i.userId}::uuid, ${i.provider}::text, ${i.providerPaymentId}::text, ${i.method}::text, ${i.amountCents}::integer,
          ${data}::jsonb, ${i.expiresAt}::timestamptz, ${i.now}::timestamptz)`;
      const r = rows[0];
      if ((r?.outcome === 'created' || r?.outcome === 'pending_exists') && r.payment_id !== null) return { kind: r.outcome, paymentId: r.payment_id };
      if (r?.outcome === 'not_payable' || r?.outcome === 'amount_mismatch') return { kind: r.outcome };
      return { kind: 'no_order' };
    },
    async applyPayment(i): Promise<ApplyPaymentOutcome> {
      const rows = await prisma.$queryRaw<{ r: string }[]>`
        SELECT payment_apply(${i.provider}::text, ${i.providerPaymentId}::text, ${i.status}::text, ${i.amountCents}::integer, ${i.paidAt}::timestamptz, ${i.now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'applied' || r === 'unchanged' || r === 'amount_mismatch' || r === 'duplicate_payment' || r === 'order_cancelled' ? r : 'unknown_payment';
    },
    async cancelOrder(orderId, userId, now) {
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT order_cancel(${orderId}::uuid, ${userId}::uuid, ${now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'not_pending' ? r : 'not_found';
    },
    async refundOrder(orderId, now) {
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT order_refund(${orderId}::uuid, ${now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'not_paid' ? r : 'not_found';
    },
    async recordWebhook(i): Promise<WebhookRecord> {
      const payload = JSON.stringify(i.payload);
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT webhook_record(${i.provider}::text, ${i.eventId}::text, ${i.type}::text, ${payload}::jsonb) AS r`;
      const r = rows[0]?.r;
      return r === 'new' || r === 'done' ? r : 'retry';
    },
    async finishWebhook(i) {
      await prisma.$queryRaw`
        SELECT webhook_finish(${i.provider}::text, ${i.eventId}::text, ${i.status}::text, ${i.error}::text, ${i.providerPaymentId}::text, ${i.now}::timestamptz)`;
    },
    async grantEnrollment(i): Promise<GrantEnrollmentOutcome> {
      const rows = await prisma.$queryRaw<{ outcome: string; enrollment_id: string | null }[]>`
        SELECT outcome, enrollment_id FROM enrollment_admin_grant(
          ${i.userId}::uuid, ${i.courseId}::uuid, ${i.adminId}::uuid, ${i.accessType}::text, ${i.accessDays}::integer, ${i.now}::timestamptz)`;
      const r = rows[0];
      if (r?.outcome === 'created' && r.enrollment_id !== null) return { kind: 'created', id: r.enrollment_id };
      if (r?.outcome === 'no_course' || r?.outcome === 'already_enrolled') return { kind: r.outcome };
      return { kind: 'no_user' };
    },
    async setEnrollmentStatus(id, status, now) {
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT enrollment_set_status(${id}::uuid, ${status}::text, ${now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'invalid_transition' ? r : 'not_found';
    },
    async findEnrollment(id) {
      const r = await prisma.enrollment.findUnique({ where: { id }, select: ENROLLMENT_SELECT });
      return r === null ? null : toEnrollment(r as unknown as EnrollmentRow);
    },
    async listEnrollments(filter, page) {
      const where = {
        ...(filter.userId ? { userId: filter.userId } : {}), ...(filter.courseId ? { courseId: filter.courseId } : {}),
        ...(filter.status ? { status: filter.status } : {}), ...(filter.source ? { source: filter.source } : {}),
      };
      const [items, total] = await Promise.all([
        prisma.enrollment.findMany({ where, orderBy: { createdAt: 'desc' }, skip: page.skip, take: page.take, select: ENROLLMENT_SELECT }),
        prisma.enrollment.count({ where }),
      ]);
      return { items: (items as unknown as EnrollmentRow[]).map(toEnrollment), total };
    },
  };
}
