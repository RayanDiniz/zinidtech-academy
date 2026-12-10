import type { AdminMetricsRepository, AuditFilter, AuditRow, DashboardData, SalesReportData } from '../../src/ports.ts';

export const EMPTY_DASHBOARD: Omit<DashboardData, 'supportTickets'> = {
  generatedAt: '2026-01-01T12:00:00.000Z',
  students: { total: 0, active: 0, newLast30Days: 0 },
  courses: { total: 0, published: 0, draft: 0, archived: 0 },
  enrollments: { total: 0, active: 0, newLast30Days: 0 },
  sales: { paidOrders: 0, revenueCents: 0, last30DaysOrders: 0, last30DaysCents: 0, refundedOrders: 0, refundedCents: 0 },
  pendingPayments: { orders: 0, cents: 0 },
  certificates: { issued: 0, revoked: 0 },
  topCourses: [],
};

/**
 * As contas de verdade ficam no SQL (testadas em PostgreSQL real). Aqui o fake devolve números fixos e
 * registra os argumentos recebidos, para provar que a camada HTTP valida e repassa corretamente.
 */
export class FakeMetrics implements AdminMetricsRepository {
  dashboardData: Omit<DashboardData, 'supportTickets'> = EMPTY_DASHBOARD;
  dashboardCalls: Date[] = [];
  reportCalls: { from: string; to: string; group: string }[] = [];
  audit: AuditRow[] = [];
  auditCalls: AuditFilter[] = [];
  async dashboard(now: Date) {
    this.dashboardCalls.push(now);
    return this.dashboardData;
  }
  async salesReport(from: string, to: string, group: 'day' | 'month'): Promise<SalesReportData> {
    this.reportCalls.push({ from, to, group });
    return { from, to, group, rows: [], totals: { paidOrders: 0, revenueCents: 0, refundedOrders: 0, refundedCents: 0 }, topCourses: [] };
  }
  async listAudit(filter: AuditFilter, p: { skip: number; take: number }) {
    this.auditCalls.push(filter);
    const items = this.audit.filter((a) => (!filter.action || a.action === filter.action) && (!filter.entityType || a.entityType === filter.entityType) && (!filter.actorUserId || a.actorUserId === filter.actorUserId));
    return { items: items.slice(p.skip, p.skip + p.take), total: items.length };
  }
}
