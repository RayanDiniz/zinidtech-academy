import { validationError } from '../../http/errors.ts';
import { paginationMeta, parsePagination } from '../../http/pagination.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type { AdminMetricsRepository, AuditFilter, AuditLog, AuditRow, DashboardData, SupportRepository } from '../../ports.ts';

export interface AdminDeps {
  metrics: AdminMetricsRepository;
  support: Pick<SupportRepository, 'countOpen'>;
  audit: AuditLog;
  log: Logger;
  now: () => Date;
}
export interface Actor {
  userId: string;
  ip?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_REPORT_DAYS_BY_DAY = 366;
const MAX_REPORT_DAYS_BY_MONTH = 366 * 5;

async function audit(deps: AdminDeps, actor: Actor, action: string, entityType: string, entityId: string | undefined, metadata?: Record<string, string | number | boolean | null>): Promise<void> {
  try {
    await deps.audit.record({ actorUserId: actor.userId, action, entityType, ...(entityId ? { entityId } : {}), ...(metadata ? { metadata } : {}), ip: actor.ip ?? null });
  } catch (err) {
    deps.log.error('audit.failed', { action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

// ---------------------------------------------------------------------------
// Painel e relatórios
// ---------------------------------------------------------------------------
export async function getDashboard(deps: AdminDeps): Promise<DashboardData> {
  const [metrics, open] = await Promise.all([deps.metrics.dashboard(deps.now()), deps.support.countOpen()]);
  return { ...metrics, supportTickets: { open } };
}

function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** Hoje, no horário de Brasília (UTC−3, sem horário de verão desde 2019). */
export function brasiliaToday(now: Date): string {
  return new Date(now.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
}

export async function getSalesReport(deps: AdminDeps, query: Record<string, string | string[] | undefined>) {
  const errors: Record<string, string> = {};
  const group = one(query.groupBy) ?? 'day';
  if (group !== 'day' && group !== 'month') errors.groupBy = 'Use day ou month.';
  const today = brasiliaToday(deps.now());
  const to = one(query.to) ?? today;
  if (!validDate(to)) errors.to = 'Data inválida (use AAAA-MM-DD).';
  const given = one(query.from);
  if (given !== undefined && !validDate(given)) errors.from = 'Data inválida (use AAAA-MM-DD).';
  if (Object.keys(errors).length > 0) throw validationError(errors);
  const from = given ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 86400_000).toISOString().slice(0, 10);
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400_000) + 1;
  if (span < 1) throw validationError({ to: 'A data final não pode ser anterior à inicial.' });
  const max = group === 'month' ? MAX_REPORT_DAYS_BY_MONTH : MAX_REPORT_DAYS_BY_DAY;
  if (span > max) throw validationError({ from: group === 'month' ? 'O período máximo é de 5 anos.' : 'O período máximo por dia é de 366 dias; use groupBy=month para períodos maiores.' });
  return deps.metrics.salesReport(from, to, group as 'day' | 'month');
}

// ---------------------------------------------------------------------------
// Auditoria (somente leitura)
// ---------------------------------------------------------------------------
const AUDIT_TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
export function auditDto(a: AuditRow) {
  return { id: a.id, actorUserId: a.actorUserId, action: a.action, entityType: a.entityType, entityId: a.entityId, metadata: a.metadata, ip: a.ip, createdAt: a.createdAt.toISOString() };
}
export async function listAudit(deps: AdminDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query, { pageSize: 50 });
  const errors: Record<string, string> = {};
  const filter: AuditFilter = {};
  for (const k of ['action', 'entityType', 'entityId'] as const) {
    const v = one(query[k]);
    if (v === undefined || v === '') continue;
    if (!AUDIT_TOKEN.test(v)) errors[k] = 'Valor inválido.';
    else filter[k] = v;
  }
  const actor = one(query.actorUserId);
  if (actor) {
    if (!UUID.test(actor)) errors.actorUserId = 'Identificador inválido.';
    else filter.actorUserId = actor;
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  const r = await deps.metrics.listAudit(filter, p);
  return { items: r.items.map(auditDto), meta: paginationMeta(p, r.total) };
}
