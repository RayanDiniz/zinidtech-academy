import { conflict, notFound, validationError } from '../../http/errors.ts';
import { paginationMeta, parsePagination } from '../../http/pagination.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type { AuditLog, Mailer, SupportFilter, SupportMessageRecord, SupportRepository, SupportTicketRecord } from '../../ports.ts';
import { composeSupportMail } from './mail.ts';
import { CATEGORIES, LIMITS, openTicketSchema, replySchema, statusSchema, STATUSES } from './schema.ts';

export interface SupportDeps {
  support: SupportRepository;
  audit: AuditLog;
  /** Nulo quando o envio de e-mail não está configurado. */
  mailer: Mailer | null;
  mail: { from: string; to: string | null; adminUrl: string };
  log: Logger;
  now: () => Date;
}
export interface Actor {
  userId: string;
  ip?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const checkId = (id: string): void => {
  if (!UUID.test(id)) throw notFound('Chamado não encontrado.');
};

async function audit(deps: SupportDeps, actor: Actor, action: string, entityId: string, metadata?: Record<string, string | number | boolean | null>): Promise<void> {
  try {
    await deps.audit.record({ actorUserId: actor.userId, action, entityType: 'support_ticket', entityId, ...(metadata ? { metadata } : {}), ip: actor.ip ?? null });
  } catch (err) {
    deps.log.error('audit.failed', { action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

const iso = (d: Date): string => d.toISOString();
export function ticketDto(t: SupportTicketRecord, admin = false) {
  return {
    id: t.id,
    category: t.category,
    subject: t.subject,
    status: t.status,
    createdAt: iso(t.createdAt),
    updatedAt: iso(t.updatedAt),
    lastMessageAt: iso(t.lastMessageAt),
    closedAt: t.closedAt === null ? null : iso(t.closedAt),
    // Dados do aluno só no painel da equipe.
    ...(admin ? { student: { id: t.userId, name: t.userName ?? null, email: t.userEmail ?? null } } : {}),
  };
}
export function messageDto(m: SupportMessageRecord) {
  return { id: m.id, fromStaff: m.fromStaff, body: m.body, createdAt: iso(m.createdAt) };
}

// ---------------------------------------------------------------------------
// Aluno
// ---------------------------------------------------------------------------
export async function openTicket(deps: SupportDeps, actor: Actor, body: unknown) {
  const v = validate(openTicketSchema, body);
  const r = await deps.support.open({ userId: actor.userId, category: v.category, subject: v.subject, body: v.message, maxOpen: LIMITS.maxOpenPerUser, now: deps.now() });
  if (r.outcome === 'too_many_open') throw conflict(`Você já tem ${LIMITS.maxOpenPerUser} pedidos em aberto. Aguarde a resposta da equipe ou encerre algum antes de abrir outro.`);
  if (r.outcome === 'no_user') throw notFound('Conta não encontrada ou inativa.');
  const found = await deps.support.find(r.ticketId);
  if (found === null) throw notFound('Chamado não encontrado.');
  deps.log.info('support.opened', { id: r.ticketId });
  await audit(deps, actor, 'support.ticket_opened', r.ticketId, { category: v.category });

  if (deps.mailer !== null && deps.mail.to !== null) {
    try {
      await deps.mailer.send(composeSupportMail({ category: v.category, subject: v.subject, id: r.ticketId }, { from: deps.mail.from, to: deps.mail.to, adminUrl: deps.mail.adminUrl }));
    } catch (err) {
      // O chamado já está salvo; o aviso por e-mail é só conveniência. Registra só o tipo do erro.
      deps.log.error('support.email_failed', { id: r.ticketId, error: err instanceof Error ? err.name : 'desconhecido' });
    }
  } else {
    deps.log.warn('support.email_not_configured', { id: r.ticketId });
  }
  return { ...ticketDto(found.ticket), messages: found.messages.map(messageDto) };
}

export async function listMine(deps: SupportDeps, actor: Actor, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query, { pageSize: 20 });
  const r = await deps.support.listByUser(actor.userId, p);
  return { items: r.items.map((t) => ticketDto(t)), meta: paginationMeta(p, r.total) };
}

/** Só o dono vê o chamado. Para os outros, "não encontrado" (não revela que existe). */
export async function getMine(deps: SupportDeps, actor: Actor, id: string) {
  checkId(id);
  const f = await deps.support.find(id);
  if (f === null || f.ticket.userId !== actor.userId) throw notFound('Chamado não encontrado.');
  return { ...ticketDto(f.ticket), messages: f.messages.map(messageDto) };
}

export async function replyMine(deps: SupportDeps, actor: Actor, id: string, body: unknown) {
  checkId(id);
  const v = validate(replySchema, body);
  const r = await deps.support.addMessage({ ticketId: id, authorUserId: actor.userId, fromStaff: false, body: v.message, now: deps.now() });
  if (r === 'not_found') throw notFound('Chamado não encontrado.');
  if (r === 'closed') throw conflict('Este pedido está encerrado. Abra um novo pedido.');
  return getMine(deps, actor, id);
}

// ---------------------------------------------------------------------------
// Equipe (ADMIN e SUPER_ADMIN)
// ---------------------------------------------------------------------------
export async function listAll(deps: SupportDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query, { pageSize: 20 });
  const errors: Record<string, string> = {};
  const filter: SupportFilter = {};
  const status = one(query.status);
  if (status !== undefined && status !== '') {
    if ((STATUSES as readonly string[]).includes(status)) filter.status = status as SupportFilter['status'];
    else errors.status = `Use um destes valores: ${STATUSES.join(', ')}.`;
  }
  const category = one(query.category);
  if (category !== undefined && category !== '') {
    if ((CATEGORIES as readonly string[]).includes(category)) filter.category = category as SupportFilter['category'];
    else errors.category = `Use um destes valores: ${CATEGORIES.join(', ')}.`;
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  const r = await deps.support.list(filter, p);
  return { items: r.items.map((t) => ticketDto(t, true)), meta: paginationMeta(p, r.total) };
}

export async function getAny(deps: SupportDeps, id: string) {
  checkId(id);
  const f = await deps.support.find(id);
  if (f === null) throw notFound('Chamado não encontrado.');
  return { ...ticketDto(f.ticket, true), messages: f.messages.map(messageDto) };
}

export async function replyStaff(deps: SupportDeps, actor: Actor, id: string, body: unknown) {
  checkId(id);
  const v = validate(replySchema, body);
  const r = await deps.support.addMessage({ ticketId: id, authorUserId: actor.userId, fromStaff: true, body: v.message, now: deps.now() });
  if (r === 'not_found') throw notFound('Chamado não encontrado.');
  if (r === 'closed') throw conflict('O pedido está encerrado. Reabra antes de responder.');
  await audit(deps, actor, 'support.ticket_replied', id);
  return getAny(deps, id);
}

export async function changeStatus(deps: SupportDeps, actor: Actor, id: string, body: unknown) {
  checkId(id);
  const v = validate(statusSchema, body);
  const t = await deps.support.setStatus(id, v.status, deps.now());
  if (t === null) throw notFound('Chamado não encontrado.');
  await audit(deps, actor, 'support.ticket_status_changed', id, { status: v.status });
  return getAny(deps, id);
}
