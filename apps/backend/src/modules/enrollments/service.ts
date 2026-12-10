import { conflict, notFound, validationError } from '../../http/errors.ts';
import { paginationMeta, parsePagination } from '../../http/pagination.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type { AuditLog, CatalogRepository, EnrollmentRecord, EnrollmentSource, EnrollmentStatus, OrderRepository } from '../../ports.ts';
import { z } from 'zod';

export interface EnrollmentsDeps {
  orders: OrderRepository;
  catalog: CatalogRepository;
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
const STATUSES = ['ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED'] as const;

const grantSchema = z
  .object({
    userId: z.string().uuid(),
    courseId: z.string().uuid(),
    accessType: z.enum(['LIFETIME', 'TEMPORARY']).optional(),
    /** Prazo em dias: 30, 90, 180 e 365 são os usuais; qualquer valor de 1 a 3650 vale. */
    accessDays: z.number().int().min(1).max(3650).optional(),
  })
  .strict();
const statusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'CANCELLED']) }).strict();

async function audit(deps: EnrollmentsDeps, actor: Actor, action: string, entityId: string, metadata?: Record<string, string | number | boolean | null>): Promise<void> {
  try {
    await deps.audit.record({ actorUserId: actor.userId, action, entityType: 'enrollment', entityId, ...(metadata ? { metadata } : {}), ip: actor.ip ?? null });
  } catch (err) {
    deps.log.error('audit.failed', { action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

export function enrollmentDto(e: EnrollmentRecord, now: Date) {
  return {
    id: e.id,
    userId: e.userId,
    courseId: e.courseId,
    courseTitle: e.courseTitle,
    source: e.source,
    status: e.status,
    /** Matrícula ativa cuja data de validade já passou não dá acesso, mesmo com status ACTIVE. */
    hasAccess: e.status === 'ACTIVE' && (e.expiresAt === null || e.expiresAt.getTime() > now.getTime()),
    accessType: e.accessType,
    startedAt: e.startedAt.toISOString(),
    expiresAt: e.expiresAt?.toISOString() ?? null,
    cancelledAt: e.cancelledAt?.toISOString() ?? null,
    grantedById: e.grantedById,
    orderId: e.orderId,
  };
}

export async function listEnrollments(deps: EnrollmentsDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query);
  const errors: Record<string, string> = {};
  const userId = one(query.userId);
  const courseId = one(query.courseId);
  const status = one(query.status);
  const source = one(query.source);
  if (userId && !UUID.test(userId)) errors.userId = 'Identificador inválido.';
  if (courseId && !UUID.test(courseId)) errors.courseId = 'Identificador inválido.';
  if (status && !(STATUSES as readonly string[]).includes(status)) errors.status = 'Situação inválida.';
  if (source && source !== 'PAYMENT' && source !== 'ADMIN') errors.source = 'Origem inválida.';
  if (Object.keys(errors).length > 0) throw validationError(errors);
  const r = await deps.orders.listEnrollments(
    { ...(userId ? { userId } : {}), ...(courseId ? { courseId } : {}), ...(status ? { status: status as EnrollmentStatus } : {}), ...(source ? { source: source as EnrollmentSource } : {}) },
    p,
  );
  const now = deps.now();
  return { items: r.items.map((e) => enrollmentDto(e, now)), meta: paginationMeta(p, r.total) };
}

export async function getEnrollment(deps: EnrollmentsDeps, id: string) {
  const e = UUID.test(id) ? await deps.orders.findEnrollment(id) : null;
  if (e === null) throw notFound('Matrícula não encontrada.');
  return enrollmentDto(e, deps.now());
}

/** Liberação administrativa: matrícula sem pagamento, sempre auditada (quem liberou fica gravado na matrícula e na trilha). */
export async function grantEnrollment(deps: EnrollmentsDeps, actor: Actor, body: unknown) {
  const input = validate(grantSchema, body);
  const found = await deps.catalog.findCourseById(input.courseId);
  if (found === null) throw notFound('Curso não encontrado.');
  const effective = input.accessType ?? found.course.accessType;
  if (input.accessDays !== undefined && effective !== 'TEMPORARY') throw validationError({ accessDays: 'O prazo só vale para acesso temporário.' });
  if (effective === 'TEMPORARY' && input.accessDays === undefined && found.course.accessDays === null) {
    throw validationError({ accessDays: 'Informe o prazo em dias para acesso temporário.' });
  }
  const r = await deps.orders.grantEnrollment({
    userId: input.userId, courseId: input.courseId, adminId: actor.userId, accessType: input.accessType ?? null, accessDays: input.accessDays ?? null, now: deps.now(),
  });
  if (r.kind === 'no_user') throw notFound('Usuário não encontrado.');
  if (r.kind === 'no_course') throw notFound('Curso não encontrado.');
  if (r.kind === 'already_enrolled') throw conflict('O usuário já tem uma matrícula em aberto neste curso.');
  await audit(deps, actor, 'enrollments.granted_by_admin', r.id, { courseId: input.courseId, accessType: effective, accessDays: input.accessDays ?? null });
  return getEnrollment(deps, r.id);
}

export async function changeEnrollmentStatus(deps: EnrollmentsDeps, actor: Actor, id: string, body: unknown) {
  const { status } = validate(statusSchema, body);
  if (!UUID.test(id)) throw notFound('Matrícula não encontrada.');
  const before = await deps.orders.findEnrollment(id);
  if (before === null) throw notFound('Matrícula não encontrada.');
  const r = await deps.orders.setEnrollmentStatus(id, status, deps.now());
  if (r === 'not_found') throw notFound('Matrícula não encontrada.');
  if (r === 'invalid_transition') throw conflict('Esta mudança de situação não é permitida (matrículas canceladas ou vencidas são definitivas).');
  await audit(deps, actor, 'enrollments.status_changed', id, { from: before.status, to: status });
  return getEnrollment(deps, id);
}
