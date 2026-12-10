import type { PrismaClient } from '@prisma/client';
import type {
  AdminMetricsRepository,
  AuditRow,
  DashboardData,
  SalesReportData,
} from '../../ports.ts';

/**
 * Repositórios do painel (Fase 11). As contas do painel e do relatório são as funções `admin_dashboard` e
 * `admin_sales_report` da migração `20260107000000_admin_reports` (testadas em PostgreSQL real, com datas fixas).
 * Ainda não foram executados através do Prisma Client neste ambiente.
 */
const isCode = (err: unknown, code: string): boolean => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code;

export function createAdminMetricsRepository(prisma: PrismaClient): AdminMetricsRepository {
  return {
    async dashboard(now) {
      const rows = await prisma.$queryRaw<{ j: string }[]>`SELECT admin_dashboard(${now}::timestamptz)::text AS j`;
      return JSON.parse(rows[0]?.j ?? '{}') as DashboardData;
    },
    async salesReport(from, to, group) {
      const rows = await prisma.$queryRaw<{ j: string }[]>`SELECT admin_sales_report(${from}::date, ${to}::date, ${group}::text)::text AS j`;
      return JSON.parse(rows[0]?.j ?? '{}') as SalesReportData;
    },
    async listAudit(filter, p) {
      const where = {
        ...(filter.action ? { action: filter.action } : {}),
        ...(filter.entityType ? { entityType: filter.entityType } : {}),
        ...(filter.entityId ? { entityId: filter.entityId } : {}),
        ...(filter.actorUserId ? { actorUserId: filter.actorUserId } : {}),
      };
      const [rows, total] = await Promise.all([
        prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: p.skip, take: p.take }),
        prisma.auditLog.count({ where }),
      ]);
      const items = rows.map(
        (r: { id: string; actorUserId: string | null; action: string; entityType: string; entityId: string | null; metadata: unknown; ipAddress: string | null; createdAt: Date }): AuditRow => ({
          id: r.id,
          actorUserId: r.actorUserId,
          action: r.action,
          entityType: r.entityType,
          entityId: r.entityId,
          metadata: typeof r.metadata === 'object' && r.metadata !== null && !Array.isArray(r.metadata) ? (r.metadata as Record<string, unknown>) : {},
          ip: r.ipAddress,
          createdAt: r.createdAt,
        }),
      );
      return { items, total };
    },
  };
}
