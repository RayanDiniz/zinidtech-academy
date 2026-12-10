import { randomUUID } from 'node:crypto';
import type { Role } from '../../src/http/types.ts';
import type { AuditEntry, AuditLog, AuthRepository, RevokeReason, RotateOutcome, SessionRecord, TokenType, UserListFilter, UserRecord, UserRepository, UserStatus } from '../../src/ports.ts';
import type { PasswordHasher } from '../../src/security/password.ts';

/** Hasher de teste: rápido e determinístico. O Argon2id real está em src/infra/argon2-hasher.ts. */
export class FakeHasher implements PasswordHasher {
  calls = 0;
  async hash(p: string) {
    this.calls++;
    return `fake$${Buffer.from(p).toString('base64')}`;
  }
  async verify(h: string, p: string) {
    this.calls++;
    return h === `fake$${Buffer.from(p).toString('base64')}`;
  }
  needsRehash() {
    return false;
  }
}

interface SessionRow extends SessionRecord {
  userId: string;
  hash: string;
  family: string;
}
interface TokenRow {
  userId: string;
  type: TokenType;
  hash: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
}

/** Repositório em memória que reproduz as regras das funções SQL (testadas à parte num PostgreSQL real). */
export class FakeAuthRepo implements AuthRepository, UserRepository {
  users = new Map<string, UserRecord & { cpfHash: string | null }>();
  sessions: SessionRow[] = [];
  tokens: TokenRow[] = [];
  clock: { t: number };
  constructor(clock: { t: number }) {
    this.clock = clock;
  }
  private now = (): Date => new Date(this.clock.t);

  async findUserByEmail(email: string) {
    return [...this.users.values()].find((u) => u.email === email) ?? null;
  }
  async findUserById(id: string) {
    return this.users.get(id) ?? null;
  }
  addUser(over: Partial<UserRecord> & { email: string; passwordHash?: string | null }): UserRecord {
    const u: UserRecord & { cpfHash: string | null } = {
      id: randomUUID(), name: 'Usuário Teste', phone: null, role: 'STUDENT', status: 'ACTIVE', passwordHash: null, emailVerifiedAt: this.now(),
      failedLoginCount: 0, lockedUntil: null, lastLoginAt: null, createdAt: this.now(), cpfEncrypted: null, cpfHash: null, ...over,
    };
    this.users.set(u.id, u);
    return u;
  }
  async createUser(i: Parameters<AuthRepository['createUser']>[0]) {
    if ([...this.users.values()].some((u) => u.email === i.email || u.cpfHash === i.cpfHash)) return { kind: 'duplicate' as const };
    const u = this.addUser({ name: i.name, email: i.email, passwordHash: i.passwordHash, status: 'PENDING', emailVerifiedAt: null, cpfEncrypted: i.cpfEncrypted });
    (this.users.get(u.id) as { cpfHash: string | null }).cpfHash = i.cpfHash;
    return { kind: 'created' as const, id: u.id };
  }
  async createPrivilegedUser(i: Parameters<AuthRepository['createPrivilegedUser']>[0]) {
    if ([...this.users.values()].some((u) => u.email === i.email)) return { kind: 'duplicate' as const };
    return { kind: 'created' as const, id: this.addUser({ name: i.name, email: i.email, passwordHash: i.passwordHash, role: i.role }).id };
  }

  async issueToken(userId: string, type: TokenType, hash: string, expiresAt: Date) {
    for (const t of this.tokens) if (t.userId === userId && t.type === type && t.usedAt === null) t.usedAt = this.now();
    this.tokens.push({ userId, type, hash, createdAt: this.now(), expiresAt, usedAt: null });
  }
  async lastTokenAt(userId: string, type: TokenType) {
    const l = this.tokens.filter((t) => t.userId === userId && t.type === type).at(-1);
    return l?.createdAt ?? null;
  }
  async consumeToken(hash: string, type: TokenType) {
    const t = this.tokens.find((x) => x.hash === hash && x.type === type);
    if (!t || t.usedAt !== null || t.expiresAt.getTime() <= this.clock.t) return null;
    t.usedAt = this.now();
    return t.userId;
  }
  async markEmailVerified(userId: string, now: Date) {
    const u = this.users.get(userId);
    if (!u) return;
    u.emailVerifiedAt ??= now;
    if (u.status === 'PENDING') u.status = 'ACTIVE';
  }

  private add(userId: string, hash: string, expiresAt: Date, family: string, ip: string | null, ua: string | null): SessionRow {
    const s: SessionRow = { id: randomUUID(), userId, hash, family, userAgent: ua, ipAddress: ip, createdAt: this.now(), lastUsedAt: null, expiresAt, revokedAt: null, revokedReason: null };
    this.sessions.push(s);
    return s;
  }
  async createSession(i: Parameters<AuthRepository['createSession']>[0]) {
    return { id: this.add(i.userId, i.refreshHash, i.expiresAt, randomUUID(), i.ip, i.userAgent).id };
  }
  async rotateSession(i: Parameters<AuthRepository['rotateSession']>[0]): Promise<RotateOutcome> {
    const s = this.sessions.find((x) => x.hash === i.oldHash);
    if (!s) return { outcome: 'invalid' };
    if (s.revokedAt) {
      if (s.revokedReason !== 'ROTATED') return { outcome: 'invalid' };
      for (const x of this.sessions) if (x.family === s.family && !x.revokedAt) Object.assign(x, { revokedAt: this.now(), revokedReason: 'REUSE_DETECTED' });
      return { outcome: 'reused', userId: s.userId };
    }
    if (s.expiresAt.getTime() <= this.clock.t) return { outcome: 'invalid' };
    if (this.users.get(s.userId)?.status !== 'ACTIVE') return { outcome: 'invalid' };
    const n = this.add(s.userId, i.newHash, i.expiresAt, s.family, i.ip, i.userAgent);
    Object.assign(s, { revokedAt: this.now(), revokedReason: 'ROTATED', lastUsedAt: this.now() });
    return { outcome: 'rotated', userId: s.userId, sessionId: n.id };
  }
  async findActiveSession(sessionId: string, userId: string) {
    const s = this.sessions.find((x) => x.id === sessionId && x.userId === userId);
    const u = this.users.get(userId);
    if (!s || !u || s.revokedAt || s.expiresAt.getTime() <= this.clock.t) return null;
    return { role: u.role, status: u.status };
  }
  async revokeSession(sessionId: string, userId: string, reason: RevokeReason) {
    const s = this.sessions.find((x) => x.id === sessionId && x.userId === userId && !x.revokedAt);
    if (!s) return false;
    Object.assign(s, { revokedAt: this.now(), revokedReason: reason });
    return true;
  }
  async revokeUserSessions(userId: string, reason: RevokeReason, except?: string) {
    let n = 0;
    for (const s of this.sessions) if (s.userId === userId && !s.revokedAt && s.id !== except) (Object.assign(s, { revokedAt: this.now(), revokedReason: reason }), n++);
    return n;
  }
  async listSessions(userId: string, limit: number) {
    return this.sessions.filter((s) => s.userId === userId).reverse().slice(0, limit);
  }

  async registerFailedLogin(userId: string, max: number, lockMinutes: number) {
    const u = this.users.get(userId);
    if (!u) return null;
    u.failedLoginCount++;
    if (u.failedLoginCount >= max) {
      u.failedLoginCount = 0;
      u.lockedUntil = new Date(this.clock.t + lockMinutes * 60_000);
      return u.lockedUntil;
    }
    return null;
  }
  async recordSuccessfulLogin(userId: string, now: Date) {
    Object.assign(this.users.get(userId) ?? {}, { lastLoginAt: now, failedLoginCount: 0, lockedUntil: null });
  }
  async clearLock(userId: string) {
    Object.assign(this.users.get(userId) ?? {}, { failedLoginCount: 0, lockedUntil: null });
  }
  async setPassword(userId: string, passwordHash: string) {
    Object.assign(this.users.get(userId) ?? {}, { passwordHash });
  }

  // UserRepository
  async updateProfile(userId: string, changes: { name?: string; phone?: string | null }) {
    const u = this.users.get(userId);
    if (!u) return null;
    Object.assign(u, changes);
    return u;
  }
  async list(f: UserListFilter, p: { skip: number; take: number }) {
    let items = [...this.users.values()].filter((u) => u.status !== 'DELETED' || f.status === 'DELETED');
    if (f.status) items = items.filter((u) => u.status === f.status);
    if (f.role) items = items.filter((u) => u.role === f.role);
    if (f.q) items = items.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes((f.q as string).toLowerCase()));
    const key = f.sort.field;
    items.sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (f.sort.direction === 'asc' ? 1 : -1));
    return { items: items.slice(p.skip, p.skip + p.take), total: items.length };
  }
  async setStatus(userId: string, status: UserStatus) {
    Object.assign(this.users.get(userId) ?? {}, { status });
  }
  async setRole(userId: string, role: Role) {
    Object.assign(this.users.get(userId) ?? {}, { role });
  }
  async countActiveByRole(role: Role) {
    return [...this.users.values()].filter((u) => u.role === role && u.status === 'ACTIVE').length;
  }
}

export class FakeAudit implements AuditLog {
  entries: AuditEntry[] = [];
  fail = false;
  async record(e: AuditEntry) {
    if (this.fail) throw new Error('auditoria fora do ar');
    this.entries.push(e);
  }
  actions = (): string[] => this.entries.map((e) => e.action);
}
