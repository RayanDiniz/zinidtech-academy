import { randomUUID } from 'node:crypto';
import type {
  AccessType, ApplyPaymentOutcome, CreateOrderOutcome, EnrollmentRecord, EnrollmentSource, EnrollmentStatus, GrantEnrollmentOutcome, OrderRecord, OrderRepository, OrderStatus,
  PaymentMethod, PaymentProviderCode, PaymentRecord, PaymentStatus, RegisterPaymentOutcome, WebhookRecord,
} from '../../src/ports.ts';
import type { FakeAuthRepo } from './auth-fakes.ts';
import type { FakeCatalogStore } from './catalog-fakes.ts';

interface OrderRow { id: string; userId: string; status: OrderStatus; totalCents: number; paidAt: Date | null; cancelledAt: Date | null; expiresAt: Date | null; createdAt: Date }
interface ItemRow { id: string; orderId: string; courseId: string; title: string; unitPriceCents: number }
interface PayRow {
  id: string; orderId: string; provider: PaymentProviderCode; providerPaymentId: string; method: PaymentMethod; status: PaymentStatus; amountCents: number;
  paidAt: Date | null; expiresAt: Date | null; data: Record<string, unknown>; createdAt: Date;
}
export interface WebhookRow { provider: string; eventId: string; type: string; payload: Record<string, unknown>; status: 'RECEIVED' | 'PROCESSED' | 'IGNORED' | 'FAILED'; error: string | null; paymentId: string | null }

/** Reproduz em memória as funções SQL da migração 0005 (testadas à parte no PostgreSQL real). */
export class FakeOrderStore implements OrderRepository {
  orders: OrderRow[] = [];
  items: ItemRow[] = [];
  payments: PayRow[] = [];
  webhooks: WebhookRow[] = [];
  private catalog: FakeCatalogStore;
  private auth: FakeAuthRepo;
  constructor(catalog: FakeCatalogStore, auth: FakeAuthRepo) {
    this.catalog = catalog;
    this.auth = auth;
  }

  private order(id: string): OrderRecord | null {
    const o = this.orders.find((x) => x.id === id);
    if (!o) return null;
    return {
      ...o, currency: 'BRL',
      items: this.items.filter((i) => i.orderId === id).map((i) => ({ id: i.id, courseId: i.courseId, title: i.title, unitPriceCents: i.unitPriceCents })),
      payments: this.payments.filter((p) => p.orderId === id).map((p): PaymentRecord => ({ ...p })),
    };
  }
  async findOrder(id: string) {
    return this.order(id);
  }
  async listOrders(filter: { userId?: string; status?: OrderStatus }, page: { skip: number; take: number }) {
    const all = this.orders.filter((o) => (!filter.userId || o.userId === filter.userId) && (!filter.status || o.status === filter.status)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { items: all.slice(page.skip, page.skip + page.take).map((o) => this.order(o.id) as OrderRecord), total: all.length };
  }
  async findPayer(userId: string) {
    const u = this.auth.users.get(userId);
    return u ? { name: u.name, email: u.email, cpfEncrypted: u.cpfEncrypted } : null;
  }

  private openEnrollment(userId: string, courseId: string, itemId: string | null, adminId: string | null, source: EnrollmentSource, access: AccessType | null, days: number | null, now: Date): string | null {
    const c = this.catalog.courses.get(courseId);
    if (!c) return null;
    for (const e of this.catalog.enrollments) if (e.userId === userId && e.courseId === courseId && e.status === 'ACTIVE' && e.expiresAt !== null && e.expiresAt <= now) e.status = 'EXPIRED';
    if (this.catalog.enrollments.some((e) => e.userId === userId && e.courseId === courseId && (e.status === 'ACTIVE' || e.status === 'SUSPENDED'))) return null;
    const type: AccessType = access ?? c.accessType;
    const d = type === 'TEMPORARY' ? (days ?? c.accessDays) : null;
    if (type === 'TEMPORARY' && d === null) throw new Error('enrollment_missing_days');
    const e = this.catalog.enroll(userId, courseId, {
      accessType: type, startedAt: now, expiresAt: type === 'TEMPORARY' && d !== null ? new Date(now.getTime() + d * 86_400_000) : null,
      source, grantedById: adminId, orderItemId: itemId, cancelledAt: null,
    });
    return e.id;
  }

  async expireStale(userId: string, now: Date) {
    for (const o of this.orders) {
      if (o.userId === userId && o.status === 'PENDING' && o.expiresAt !== null && o.expiresAt <= now) {
        o.status = 'EXPIRED';
        for (const p of this.payments) if (p.orderId === o.id && p.status === 'PENDING') p.status = 'CANCELLED';
      }
    }
  }

  async createOrder({ userId, items, now, expiresAt }: { userId: string; items: { courseId: string; title: string; priceCents: number }[]; now: Date; expiresAt: Date }): Promise<CreateOrderOutcome> {
    if (items.length === 0 || new Set(items.map((i) => i.courseId)).size !== items.length) return { kind: 'invalid' };
    if (this.auth.users.get(userId)?.status !== 'ACTIVE') return { kind: 'no_user' };
    await this.expireStale(userId, now);
    for (const e of this.catalog.enrollments) if (e.userId === userId && items.some((i) => i.courseId === e.courseId) && e.status === 'ACTIVE' && e.expiresAt !== null && e.expiresAt <= now) e.status = 'EXPIRED';
    let total = 0;
    for (const i of items) {
      if (i.priceCents < 0) return { kind: 'invalid' };
      if (this.catalog.courses.get(i.courseId)?.status !== 'PUBLISHED') return { kind: 'unavailable', courseId: i.courseId };
      if (this.catalog.enrollments.some((e) => e.userId === userId && e.courseId === i.courseId && (e.status === 'ACTIVE' || e.status === 'SUSPENDED'))) return { kind: 'already_enrolled', courseId: i.courseId };
      const dup = this.orders.find((o) => o.userId === userId && o.status === 'PENDING' && this.items.some((x) => x.orderId === o.id && x.courseId === i.courseId));
      if (dup) return { kind: 'pending_exists', courseId: i.courseId, orderId: dup.id };
      total += i.priceCents;
    }
    const o: OrderRow = { id: randomUUID(), userId, status: total === 0 ? 'PAID' : 'PENDING', totalCents: total, paidAt: total === 0 ? now : null, cancelledAt: null, expiresAt: total === 0 ? null : expiresAt, createdAt: now };
    this.orders.push(o);
    for (const i of items) {
      const it: ItemRow = { id: randomUUID(), orderId: o.id, courseId: i.courseId, title: i.title, unitPriceCents: i.priceCents };
      this.items.push(it);
      if (total === 0) this.openEnrollment(userId, i.courseId, it.id, null, 'PAYMENT', null, null, now);
    }
    return { kind: total === 0 ? 'paid_free' : 'created', orderId: o.id };
  }

  async registerPayment(i: Parameters<OrderRepository['registerPayment']>[0]): Promise<RegisterPaymentOutcome> {
    const o = this.orders.find((x) => x.id === i.orderId && x.userId === i.userId);
    if (!o) return { kind: 'no_order' };
    if (o.status !== 'PENDING' || (o.expiresAt !== null && o.expiresAt <= i.now)) return { kind: 'not_payable' };
    if (i.amountCents !== o.totalCents) return { kind: 'amount_mismatch' };
    const open = this.payments.find((p) => p.orderId === o.id && p.status === 'PENDING');
    if (open) return { kind: 'pending_exists', paymentId: open.id };
    const p: PayRow = { id: randomUUID(), orderId: o.id, provider: i.provider, providerPaymentId: i.providerPaymentId, method: i.method, status: 'PENDING', amountCents: i.amountCents, paidAt: null, expiresAt: i.expiresAt, data: i.data, createdAt: i.now };
    this.payments.push(p);
    return { kind: 'created', paymentId: p.id };
  }

  async applyPayment(i: Parameters<OrderRepository['applyPayment']>[0]): Promise<ApplyPaymentOutcome> {
    const pay = this.payments.find((p) => p.provider === i.provider && p.providerPaymentId === i.providerPaymentId);
    if (!pay) return 'unknown_payment';
    const ord = this.orders.find((o) => o.id === pay.orderId) as OrderRow;
    if (i.status === 'CONFIRMED') {
      if (pay.status === 'CONFIRMED' || pay.status === 'REFUNDED') return 'unchanged';
      if (i.amountCents !== pay.amountCents) return 'amount_mismatch';
      pay.status = 'CONFIRMED';
      pay.paidAt = i.paidAt ?? i.now;
      if (ord.status === 'PAID') return 'duplicate_payment';
      if (ord.status === 'CANCELLED' || ord.status === 'REFUNDED') return 'order_cancelled';
      ord.status = 'PAID';
      ord.paidAt = i.paidAt ?? i.now;
      ord.expiresAt = null;
      for (const it of this.items.filter((x) => x.orderId === ord.id)) this.openEnrollment(ord.userId, it.courseId, it.id, null, 'PAYMENT', null, null, i.now);
      return 'applied';
    }
    if (i.status === 'FAILED' || i.status === 'CANCELLED') {
      if (pay.status !== 'PENDING') return 'unchanged';
      pay.status = i.status;
      return 'applied';
    }
    if (pay.status !== 'CONFIRMED') return 'unchanged';
    pay.status = 'REFUNDED';
    if (ord.status === 'PAID') {
      ord.status = 'REFUNDED';
      this.cancelOrderEnrollments(ord.id, i.now);
    }
    return 'applied';
  }
  private cancelOrderEnrollments(orderId: string, now: Date): void {
    const itemIds = new Set(this.items.filter((x) => x.orderId === orderId).map((x) => x.id));
    for (const e of this.catalog.enrollments) if (e.orderItemId && itemIds.has(e.orderItemId) && (e.status === 'ACTIVE' || e.status === 'SUSPENDED')) Object.assign(e, { status: 'CANCELLED', cancelledAt: now });
  }

  async cancelOrder(orderId: string, userId: string | null, now: Date) {
    const o = this.orders.find((x) => x.id === orderId && (userId === null || x.userId === userId));
    if (!o) return 'not_found' as const;
    if (o.status !== 'PENDING') return 'not_pending' as const;
    for (const p of this.payments) if (p.orderId === orderId && p.status === 'PENDING') p.status = 'CANCELLED';
    Object.assign(o, { status: 'CANCELLED', cancelledAt: now, expiresAt: null });
    return 'ok' as const;
  }
  async refundOrder(orderId: string, now: Date) {
    const o = this.orders.find((x) => x.id === orderId);
    if (!o) return 'not_found' as const;
    if (o.status !== 'PAID') return 'not_paid' as const;
    for (const p of this.payments) if (p.orderId === orderId && p.status === 'CONFIRMED') p.status = 'REFUNDED';
    o.status = 'REFUNDED';
    this.cancelOrderEnrollments(orderId, now);
    return 'ok' as const;
  }

  async recordWebhook(i: { provider: PaymentProviderCode; eventId: string; type: string; payload: Record<string, unknown> }): Promise<WebhookRecord> {
    const old = this.webhooks.find((w) => w.provider === i.provider && w.eventId === i.eventId);
    if (!old) {
      this.webhooks.push({ provider: i.provider, eventId: i.eventId, type: i.type, payload: i.payload, status: 'RECEIVED', error: null, paymentId: null });
      return 'new';
    }
    return old.status === 'PROCESSED' || old.status === 'IGNORED' ? 'done' : 'retry';
  }
  async finishWebhook(i: { provider: PaymentProviderCode; eventId: string; status: 'PROCESSED' | 'IGNORED' | 'FAILED'; error: string | null; providerPaymentId: string | null }) {
    const w = this.webhooks.find((x) => x.provider === i.provider && x.eventId === i.eventId);
    if (!w) return;
    w.status = i.status;
    w.error = i.error;
    w.paymentId = this.payments.find((p) => p.provider === i.provider && p.providerPaymentId === i.providerPaymentId)?.id ?? null;
  }

  // --- matrículas (administração)
  private record(e: ReturnType<FakeCatalogStore['enroll']>): EnrollmentRecord {
    const item = e.orderItemId ? this.items.find((x) => x.id === e.orderItemId) : undefined;
    return {
      id: e.id, userId: e.userId, courseId: e.courseId, courseTitle: this.catalog.courses.get(e.courseId)?.title ?? '', source: (e.source ?? 'PAYMENT') as EnrollmentSource,
      status: e.status as EnrollmentStatus, accessType: e.accessType, startedAt: e.startedAt, expiresAt: e.expiresAt, cancelledAt: e.cancelledAt ?? null, grantedById: e.grantedById ?? null, orderId: item?.orderId ?? null,
    };
  }
  async grantEnrollment(i: Parameters<OrderRepository['grantEnrollment']>[0]): Promise<GrantEnrollmentOutcome> {
    if (!this.auth.users.has(i.userId) || this.auth.users.get(i.userId)?.status === 'DELETED') return { kind: 'no_user' };
    if (!this.catalog.courses.has(i.courseId)) return { kind: 'no_course' };
    const id = this.openEnrollment(i.userId, i.courseId, null, i.adminId, 'ADMIN', i.accessType, i.accessDays, i.now);
    return id === null ? { kind: 'already_enrolled' } : { kind: 'created', id };
  }
  async setEnrollmentStatus(id: string, status: 'ACTIVE' | 'SUSPENDED' | 'CANCELLED', now: Date) {
    const e = this.catalog.enrollments.find((x) => x.id === id);
    if (!e) return 'not_found' as const;
    if (!((e.status === 'ACTIVE' && (status === 'SUSPENDED' || status === 'CANCELLED')) || (e.status === 'SUSPENDED' && (status === 'ACTIVE' || status === 'CANCELLED')))) return 'invalid_transition' as const;
    e.status = status;
    if (status === 'CANCELLED') e.cancelledAt = now;
    return 'ok' as const;
  }
  async findEnrollment(id: string) {
    const e = this.catalog.enrollments.find((x) => x.id === id);
    return e ? this.record(e) : null;
  }
  async listEnrollments(f: { userId?: string; courseId?: string; status?: EnrollmentStatus; source?: EnrollmentSource }, page: { skip: number; take: number }) {
    const all = this.catalog.enrollments.filter((e) => (!f.userId || e.userId === f.userId) && (!f.courseId || e.courseId === f.courseId) && (!f.status || e.status === f.status) && (!f.source || (e.source ?? 'PAYMENT') === f.source));
    return { items: all.slice(page.skip, page.skip + page.take).map((e) => this.record(e)), total: all.length };
  }
}
