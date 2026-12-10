import type { PrismaClient } from '@prisma/client';
import type { Role } from '../../http/types.ts';
import type { AuditLog, AuthRepository, RotateOutcome, SessionRecord, UserListFilter, UserRecord, UserRepository, UserStatus } from '../../ports.ts';

/**
 * Repositórios de autenticação e usuários.
 * As operações que precisam ser atômicas (rotação de refresh token, uso único de token, bloqueio de conta)
 * são funções PL/pgSQL da migração `20260102000000_auth`, testadas num PostgreSQL real; aqui só as chamamos.
 * Ainda não foram executadas através do Prisma Client neste ambiente (ver docs/DATABASE.md).
 */

interface UserRow {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  cpfEncrypted: string | null;
  role: { code: string };
}

const USER_SELECT = {
  id: true, name: true, email: true, phone: true, status: true, passwordHash: true, emailVerifiedAt: true,
  failedLoginCount: true, lockedUntil: true, lastLoginAt: true, createdAt: true, cpfEncrypted: true,
  role: { select: { code: true } },
} as const;

const toUser = (r: UserRow): UserRecord => ({
  id: r.id, name: r.name, email: r.email, phone: r.phone, role: r.role.code as Role, status: r.status,
  passwordHash: r.passwordHash, emailVerifiedAt: r.emailVerifiedAt, failedLoginCount: r.failedLoginCount,
  lockedUntil: r.lockedUntil, lastLoginAt: r.lastLoginAt, createdAt: r.createdAt, cpfEncrypted: r.cpfEncrypted,
});

const isUniqueViolation = (err: unknown): boolean => typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';

export function createAuthRepository(prisma: PrismaClient): AuthRepository {
  return {
    async findUserByEmail(email) {
      const r = await prisma.user.findUnique({ where: { email }, select: USER_SELECT });
      return r === null ? null : toUser(r as UserRow);
    },
    async findUserById(id) {
      const r = await prisma.user.findUnique({ where: { id }, select: USER_SELECT });
      return r === null ? null : toUser(r as UserRow);
    },
    async createUser(input) {
      try {
        const u = await prisma.user.create({
          data: {
            name: input.name, email: input.email, passwordHash: input.passwordHash, cpfHash: input.cpfHash, cpfEncrypted: input.cpfEncrypted,
            status: 'PENDING', privacyConsentAt: input.consentAt, privacyPolicyVersion: input.policyVersion, passwordChangedAt: input.consentAt,
            role: { connect: { code: 'STUDENT' } },
          },
          select: { id: true },
        });
        return { kind: 'created', id: u.id };
      } catch (err) {
        if (isUniqueViolation(err)) return { kind: 'duplicate' };
        throw err;
      }
    },
    async createPrivilegedUser(input) {
      try {
        const u = await prisma.user.create({
          data: { name: input.name, email: input.email, passwordHash: input.passwordHash, status: 'ACTIVE', emailVerifiedAt: input.now, passwordChangedAt: input.now, role: { connect: { code: input.role } } },
          select: { id: true },
        });
        return { kind: 'created', id: u.id };
      } catch (err) {
        if (isUniqueViolation(err)) return { kind: 'duplicate' };
        throw err;
      }
    },

    async issueToken(userId, type, tokenHash, expiresAt) {
      await prisma.$queryRaw`SELECT auth_issue_token(${userId}::uuid, ${type}::auth_token_type, ${tokenHash}, ${expiresAt}::timestamptz)`;
    },
    async lastTokenAt(userId, type) {
      const r = await prisma.authToken.findFirst({ where: { userId, type }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
      return r?.createdAt ?? null;
    },
    async consumeToken(tokenHash, type) {
      const rows = await prisma.$queryRaw<{ id: string | null }[]>`SELECT auth_consume_token(${tokenHash}, ${type}::auth_token_type) AS id`;
      return rows[0]?.id ?? null;
    },
    async markEmailVerified(userId, now) {
      // Só PENDING vira ACTIVE; conta suspensa continua suspensa.
      await prisma.$executeRaw`UPDATE users SET email_verified_at = COALESCE(email_verified_at, ${now}::timestamptz), status = CASE WHEN status = 'PENDING' THEN 'ACTIVE'::user_status ELSE status END, updated_at = now() WHERE id = ${userId}::uuid`;
    },

    async createSession(input) {
      const s = await prisma.userSession.create({
        data: { userId: input.userId, refreshTokenHash: input.refreshHash, expiresAt: input.expiresAt, ipAddress: input.ip, userAgent: input.userAgent, lastUsedAt: new Date() },
        select: { id: true },
      });
      return { id: s.id };
    },
    async rotateSession(input): Promise<RotateOutcome> {
      const rows = await prisma.$queryRaw<{ outcome: string; r_user_id: string | null; r_session_id: string | null }[]>`
        SELECT outcome, r_user_id, r_session_id FROM auth_rotate_session(${input.oldHash}, ${input.newHash}, ${input.expiresAt}::timestamptz, ${input.ip}::inet, ${input.userAgent})`;
      const r = rows[0];
      if (r === undefined || r.r_user_id === null) return { outcome: 'invalid' };
      if (r.outcome === 'rotated' && r.r_session_id !== null) return { outcome: 'rotated', userId: r.r_user_id, sessionId: r.r_session_id };
      if (r.outcome === 'reused') return { outcome: 'reused', userId: r.r_user_id };
      return { outcome: 'invalid' };
    },
    async findActiveSession(sessionId, userId) {
      const rows = await prisma.$queryRaw<{ role: string; status: UserStatus }[]>`
        SELECT r.code AS role, u.status::text AS status
        FROM user_sessions s JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id
        WHERE s.id = ${sessionId}::uuid AND s.user_id = ${userId}::uuid AND s.revoked_at IS NULL AND s.expires_at > now()`;
      const r = rows[0];
      return r === undefined ? null : { role: r.role as Role, status: r.status };
    },
    async revokeSession(sessionId, userId, reason) {
      const rows = await prisma.$queryRaw<{ id: string }[]>`
        UPDATE user_sessions SET revoked_at = now(), revoked_reason = ${reason}
        WHERE id = ${sessionId}::uuid AND user_id = ${userId}::uuid AND revoked_at IS NULL RETURNING id`;
      return rows.length > 0;
    },
    async revokeUserSessions(userId, reason, exceptSessionId) {
      const rows = await prisma.$queryRaw<{ n: number }[]>`SELECT auth_revoke_user_sessions(${userId}::uuid, ${reason}, ${exceptSessionId ?? null}::uuid)::int AS n`;
      return rows[0]?.n ?? 0;
    },
    async listSessions(userId, limit) {
      const rows = await prisma.userSession.findMany({
        where: { userId }, orderBy: { createdAt: 'desc' }, take: limit,
        select: { id: true, userAgent: true, ipAddress: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true, revokedReason: true },
      });
      return rows as SessionRecord[];
    },

    async registerFailedLogin(userId, maxFailures, lockMinutes) {
      const rows = await prisma.$queryRaw<{ locked: Date | null }[]>`SELECT auth_register_failed_login(${userId}::uuid, ${maxFailures}::int, ${lockMinutes}::int) AS locked`;
      return rows[0]?.locked ?? null;
    },
    async recordSuccessfulLogin(userId, now) {
      await prisma.user.update({ where: { id: userId }, data: { lastLoginAt: now, failedLoginCount: 0, lockedUntil: null } });
    },
    async clearLock(userId) {
      await prisma.user.update({ where: { id: userId }, data: { failedLoginCount: 0, lockedUntil: null } });
    },
    async setPassword(userId, passwordHash, now) {
      await prisma.user.update({ where: { id: userId }, data: { passwordHash, passwordChangedAt: now } });
    },
  };
}

export function createUserRepository(prisma: PrismaClient): UserRepository {
  return {
    async updateProfile(userId, changes) {
      try {
        const r = await prisma.user.update({ where: { id: userId }, data: changes, select: USER_SELECT });
        return toUser(r as UserRow);
      } catch (err) {
        if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2025') return null;
        throw err;
      }
    },
    async list(filter: UserListFilter, p) {
      const where = {
        deletedAt: null,
        ...(filter.status !== undefined ? { status: filter.status } : {}),
        ...(filter.role !== undefined ? { role: { code: filter.role } } : {}),
        ...(filter.q !== undefined ? { OR: [{ name: { contains: filter.q, mode: 'insensitive' as const } }, { email: { contains: filter.q, mode: 'insensitive' as const } }] } : {}),
      };
      const [rows, total] = await Promise.all([
        prisma.user.findMany({ where, orderBy: [{ [filter.sort.field]: filter.sort.direction }, { id: 'asc' }], skip: p.skip, take: p.take, select: USER_SELECT }),
        prisma.user.count({ where }),
      ]);
      return { items: (rows as UserRow[]).map(toUser), total };
    },
    async setStatus(userId, status) {
      await prisma.user.update({ where: { id: userId }, data: { status } });
    },
    async setRole(userId, role) {
      await prisma.user.update({ where: { id: userId }, data: { role: { connect: { code: role } } } });
    },
    async countActiveByRole(role) {
      return prisma.user.count({ where: { status: 'ACTIVE', deletedAt: null, role: { code: role } } });
    },
  };
}

export function createAuditLog(prisma: PrismaClient): AuditLog {
  return {
    async record(e) {
      await prisma.auditLog.create({
        data: { actorUserId: e.actorUserId, action: e.action, entityType: e.entityType, entityId: e.entityId ?? null, metadata: e.metadata ?? {}, ipAddress: e.ip ?? null },
      });
    },
  };
}
