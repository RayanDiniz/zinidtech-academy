import { conflict, forbidden, notFound, validationError } from '../../http/errors.ts';
import type { Role } from '../../http/types.ts';
import type { Pagination } from '../../http/pagination.ts';
import type { AuditLog, AuthRepository, SessionRecord, UserListFilter, UserRecord, UserRepository, UserStatus } from '../../ports.ts';
import type { Logger } from '../../logger.ts';
import type { CpfProtector } from '../../security/cpf-protection.ts';
import { maskCpf } from '../../security/cpf.ts';
import { canChangeRoles, canManageUser, isRole } from '../../security/rbac.ts';
import { cleanName, nameError } from '../auth/schema.ts';

export interface UsersDeps {
  auth: AuthRepository;
  users: UserRepository;
  audit: AuditLog;
  cpf: CpfProtector;
  log: Logger;
}

type Actor = { userId: string; sessionId: string; role: Role };

export interface UserView {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export const toView = (u: UserRecord): UserView => ({
  id: u.id,
  name: u.name,
  email: u.email,
  phone: u.phone,
  role: u.role,
  status: u.status,
  emailVerified: u.emailVerifiedAt !== null,
  lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  createdAt: u.createdAt.toISOString(),
});

async function audit(deps: UsersDeps, entry: Parameters<AuditLog['record']>[0]): Promise<void> {
  try {
    await deps.audit.record(entry);
  } catch (err) {
    deps.log.error('audit.failed', { action: entry.action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

/** Perfil próprio. O CPF só aparece mascarado; se a decifragem falhar, o campo some (não derruba o perfil). */
export async function getMe(deps: UsersDeps, actor: Actor): Promise<UserView & { cpfMasked: string | null }> {
  const user = await deps.auth.findUserById(actor.userId);
  if (user === null) throw notFound('Usuário não encontrado.');
  let cpfMasked: string | null = null;
  if (user.cpfEncrypted !== null) {
    try {
      cpfMasked = maskCpf(deps.cpf.decrypt(user.cpfEncrypted));
    } catch {
      deps.log.error('users.cpf_decrypt_failed', { userId: user.id });
    }
  }
  return { ...toView(user), cpfMasked };
}

export async function updateMe(deps: UsersDeps, actor: Actor, body: unknown): Promise<UserView> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw validationError({ body: 'Envie um objeto JSON.' });
  const b = body as Record<string, unknown>;
  const errors: Record<string, string> = {};
  const changes: { name?: string; phone?: string | null } = {};
  for (const k of Object.keys(b)) if (k !== 'name' && k !== 'phone') errors[k] = 'Campo não pode ser alterado.';
  if (b.name !== undefined) {
    if (typeof b.name !== 'string') errors.name = 'Valor inválido.';
    else {
      const name = cleanName(b.name);
      const e = nameError(name, false);
      if (e) errors.name = e;
      else changes.name = name;
    }
  }
  if (b.phone !== undefined) {
    if (b.phone === null || b.phone === '') changes.phone = null;
    else if (typeof b.phone !== 'string') errors.phone = 'Valor inválido.';
    else {
      const digits = b.phone.replace(/[\s().-]/g, '');
      if (!/^\+?\d{10,15}$/.test(digits)) errors.phone = 'Informe um telefone válido com DDD.';
      else changes.phone = digits;
    }
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  if (Object.keys(changes).length === 0) throw validationError({ body: 'Informe ao menos um campo para alterar.' });
  const updated = await deps.users.updateProfile(actor.userId, changes);
  if (updated === null) throw notFound('Usuário não encontrado.');
  await audit(deps, { actorUserId: actor.userId, action: 'user.profile_updated', entityType: 'user', entityId: actor.userId, metadata: { fields: Object.keys(changes).join(',') } });
  return toView(updated);
}

export interface SessionView {
  id: string;
  current: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

const sessionView = (s: SessionRecord, currentId: string): SessionView => ({
  id: s.id,
  current: s.id === currentId,
  userAgent: s.userAgent,
  ipAddress: s.ipAddress,
  createdAt: s.createdAt.toISOString(),
  lastUsedAt: s.lastUsedAt?.toISOString() ?? null,
  expiresAt: s.expiresAt.toISOString(),
  revokedAt: s.revokedAt?.toISOString() ?? null,
  revokedReason: s.revokedReason,
});

export async function listMySessions(deps: UsersDeps, actor: Actor): Promise<SessionView[]> {
  return (await deps.auth.listSessions(actor.userId, 50)).map((s) => sessionView(s, actor.sessionId));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function revokeMySession(deps: UsersDeps, actor: Actor, sessionId: string): Promise<void> {
  if (!UUID.test(sessionId)) throw notFound('Sessão não encontrada.');
  // Só revoga sessão do próprio usuário (a consulta filtra por user_id).
  const done = await deps.auth.revokeSession(sessionId, actor.userId, 'SESSION_REVOKED');
  if (!done) throw notFound('Sessão não encontrada.');
  await audit(deps, { actorUserId: actor.userId, action: 'user.session_revoked', entityType: 'session', entityId: sessionId });
}

// --- Administração -----------------------------------------------------------

const STATUSES: readonly UserStatus[] = ['PENDING', 'ACTIVE', 'SUSPENDED', 'DELETED'];
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

export function parseUserFilter(query: Record<string, string | string[] | undefined>): UserListFilter {
  const errors: Record<string, string> = {};
  const filter: UserListFilter = { sort: { field: 'createdAt', direction: 'desc' } };
  const q = one(query.q)?.trim();
  if (q) {
    if (q.length > 100) errors.q = 'Busca longa demais.';
    else filter.q = q;
  }
  const role = one(query.role);
  if (role !== undefined && role !== '') {
    if (isRole(role)) filter.role = role;
    else errors.role = 'Papel inválido.';
  }
  const status = one(query.status);
  if (status !== undefined && status !== '') {
    if ((STATUSES as readonly string[]).includes(status)) filter.status = status as UserStatus;
    else errors.status = 'Situação inválida.';
  }
  const sort = one(query.sort);
  if (sort !== undefined && sort !== '') {
    const m = /^(-?)(createdAt|name|email)$/.exec(sort);
    if (m) filter.sort = { field: m[2] as 'createdAt' | 'name' | 'email', direction: m[1] === '-' ? 'desc' : 'asc' };
    else errors.sort = 'Use createdAt, name ou email (prefixe com - para decrescente).';
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  return filter;
}

export async function listUsers(deps: UsersDeps, filter: UserListFilter, p: Pagination): Promise<{ items: UserView[]; total: number }> {
  const r = await deps.users.list(filter, { skip: p.skip, take: p.take });
  return { items: r.items.map(toView), total: r.total };
}

export async function getUser(deps: UsersDeps, id: string): Promise<UserView> {
  if (!UUID.test(id)) throw notFound('Usuário não encontrado.');
  const u = await deps.auth.findUserById(id);
  if (u === null) throw notFound('Usuário não encontrado.');
  return toView(u);
}

async function loadTarget(deps: UsersDeps, actor: Actor, id: string): Promise<UserRecord> {
  if (!UUID.test(id)) throw notFound('Usuário não encontrado.');
  const target = await deps.auth.findUserById(id);
  if (target === null) throw notFound('Usuário não encontrado.');
  if (!canManageUser({ id: actor.userId, role: actor.role }, { id: target.id, role: target.role })) {
    throw forbidden('Você não pode gerenciar este usuário.');
  }
  return target;
}

export async function changeStatus(deps: UsersDeps, actor: Actor, id: string, body: unknown, ip: string | null): Promise<UserView> {
  const status = body !== null && typeof body === 'object' ? (body as Record<string, unknown>).status : undefined;
  if (status !== 'ACTIVE' && status !== 'SUSPENDED') throw validationError({ status: 'Use ACTIVE ou SUSPENDED.' });
  const target = await loadTarget(deps, actor, id);
  if (target.status === 'DELETED') throw conflict('Conta excluída não pode ser alterada.');
  if (target.status === 'PENDING' && status === 'ACTIVE') throw conflict('O usuário ainda não confirmou o e-mail.');
  await deps.users.setStatus(target.id, status);
  if (status === 'SUSPENDED') await deps.auth.revokeUserSessions(target.id, 'ADMIN');
  await audit(deps, { actorUserId: actor.userId, action: status === 'SUSPENDED' ? 'admin.user_suspended' : 'admin.user_reactivated', entityType: 'user', entityId: target.id, ip });
  const updated = await deps.auth.findUserById(target.id);
  return toView(updated ?? { ...target, status });
}

export async function changeRole(deps: UsersDeps, actor: Actor, id: string, body: unknown, ip: string | null): Promise<UserView> {
  if (!canChangeRoles(actor.role)) throw forbidden('Apenas o SUPER_ADMIN altera papéis.');
  const role = body !== null && typeof body === 'object' ? (body as Record<string, unknown>).role : undefined;
  if (!isRole(role)) throw validationError({ role: 'Papel inválido.' });
  const target = await loadTarget(deps, actor, id);
  if (target.status !== 'ACTIVE') throw conflict('Só é possível alterar o papel de contas ativas.');
  if (target.role === 'SUPER_ADMIN' && role !== 'SUPER_ADMIN' && (await deps.users.countActiveByRole('SUPER_ADMIN')) <= 1) {
    throw conflict('Deve existir ao menos um SUPER_ADMIN.');
  }
  await deps.users.setRole(target.id, role);
  await audit(deps, { actorUserId: actor.userId, action: 'admin.role_changed', entityType: 'user', entityId: target.id, metadata: { from: target.role, to: role }, ip });
  const updated = await deps.auth.findUserById(target.id);
  return toView(updated ?? { ...target, role });
}
