import { randomBytes } from 'node:crypto';
import { AppError, unauthorized, validationError } from '../../http/errors.ts';
import type { Role } from '../../http/types.ts';
import type { Logger } from '../../logger.ts';
import type { AuditLog, AuthRepository, Mailer, MailMessage, UserRecord } from '../../ports.ts';
import type { CpfProtector } from '../../security/cpf-protection.ts';
import { signAccessToken, verifyAccessToken } from '../../security/jwt.ts';
import { generateToken, hashToken, isWellFormedToken } from '../../security/opaque-token.ts';
import { validatePassword, type PasswordHasher } from '../../security/password.ts';
import { accountExistsMail, passwordChangedMail, resetMail, verificationMail } from './mail.ts';
import { parseChangePassword, parseEmailOnly, parseLogin, parseRefresh, parseRegister, parseResetPassword, parseToken, emailError, nameError, cleanName } from './schema.ts';

export interface AuthDeps {
  auth: AuthRepository;
  audit: AuditLog;
  hasher: PasswordHasher;
  cpf: CpfProtector;
  /** Null: sem SMTP configurado (os links não saem; o log avisa). */
  mailer: Mailer | null;
  mailFrom: string;
  settings: {
    accessSecret: string;
    tokenSecret: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
    emailVerificationTtlSeconds: number;
    passwordResetTtlSeconds: number;
    maxFailedLogins: number;
    lockMinutes: number;
    issuer: string;
    audience: string;
    frontendUrl: string;
    privacyPolicyVersion: string | null;
  };
  now: () => Date;
  log: Logger;
  /** Executa trabalho sem esperar (envio de e-mail), para que o tempo de resposta não revele se a conta existe. */
  background: (work: Promise<unknown>) => void;
}

export interface RequestInfo {
  ip: string | null;
  userAgent: string | null;
}

export interface SessionTokens {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: string;
  user: { id: string; name: string; email: string; role: Role };
}

const RESEND_COOLDOWN_MS = 60_000;
const ua = (v: string | null): string | null => (v === null ? null : v.slice(0, 300));

const publicUser = (u: UserRecord): SessionTokens['user'] => ({ id: u.id, name: u.name, email: u.email, role: u.role });

/** Hash "de mentira" para que login de e-mail inexistente gaste o mesmo tempo que um login real. */
let dummyHash: Promise<string> | null = null;
function dummy(deps: AuthDeps): Promise<string> {
  dummyHash ??= deps.hasher.hash(randomBytes(18).toString('base64url'));
  return dummyHash;
}

function sendMail(deps: AuthDeps, message: MailMessage, kind: string): void {
  if (deps.mailer === null) {
    deps.log.warn('auth.email_not_configured', { kind });
    return;
  }
  const mailer = deps.mailer;
  deps.background(
    mailer.send(message).catch((err: unknown) => {
      deps.log.error('auth.email_failed', { kind, error: err instanceof Error ? err.name : 'desconhecido' });
    }),
  );
}

async function audit(deps: AuthDeps, entry: Parameters<AuditLog['record']>[0]): Promise<void> {
  try {
    await deps.audit.record(entry);
  } catch (err) {
    // A ação já aconteceu; a falha de auditoria é alerta operacional (sem dados pessoais).
    deps.log.error('audit.failed', { action: entry.action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

async function issueSessionTokens(deps: AuthDeps, user: UserRecord, info: RequestInfo): Promise<SessionTokens> {
  const now = deps.now();
  const refreshToken = generateToken();
  const refreshExpires = new Date(now.getTime() + deps.settings.refreshTtlSeconds * 1000);
  const session = await deps.auth.createSession({
    userId: user.id,
    refreshHash: hashToken(refreshToken, deps.settings.tokenSecret),
    expiresAt: refreshExpires,
    ip: info.ip,
    userAgent: ua(info.userAgent),
  });
  return buildTokens(deps, user, session.id, refreshToken, refreshExpires);
}

function buildTokens(deps: AuthDeps, user: UserRecord, sessionId: string, refreshToken: string, refreshExpires: Date): SessionTokens {
  const accessToken = signAccessToken({ sub: user.id, sid: sessionId, role: user.role }, deps.settings.accessSecret, {
    ttlSeconds: deps.settings.accessTtlSeconds,
    issuer: deps.settings.issuer,
    audience: deps.settings.audience,
    nowSeconds: Math.floor(deps.now().getTime() / 1000),
  });
  return {
    accessToken,
    tokenType: 'Bearer',
    expiresIn: deps.settings.accessTtlSeconds,
    refreshToken,
    refreshExpiresAt: refreshExpires.toISOString(),
    user: publicUser(user),
  };
}

async function sendVerification(deps: AuthDeps, user: { id: string; name: string; email: string }): Promise<void> {
  const token = generateToken();
  await deps.auth.issueToken(user.id, 'EMAIL_VERIFICATION', hashToken(token, deps.settings.tokenSecret), new Date(deps.now().getTime() + deps.settings.emailVerificationTtlSeconds * 1000));
  const link = `${deps.settings.frontendUrl}/verificar-email?token=${token}`;
  sendMail(deps, verificationMail({ from: deps.mailFrom, to: user.email }, user.name, link, Math.round(deps.settings.emailVerificationTtlSeconds / 3600)), 'verification');
}

async function sendReset(deps: AuthDeps, user: { id: string; name: string; email: string }): Promise<void> {
  const token = generateToken();
  await deps.auth.issueToken(user.id, 'PASSWORD_RESET', hashToken(token, deps.settings.tokenSecret), new Date(deps.now().getTime() + deps.settings.passwordResetTtlSeconds * 1000));
  const link = `${deps.settings.frontendUrl}/redefinir-senha?token=${token}`;
  sendMail(deps, resetMail({ from: deps.mailFrom, to: user.email }, user.name, link, Math.round(deps.settings.passwordResetTtlSeconds / 60)), 'reset');
}

// ---------------------------------------------------------------------------

/**
 * Cadastro. A resposta é SEMPRE a mesma para dados válidos, exista ou não conta com o e-mail/CPF,
 * para não permitir descobrir quem é cliente. Quem já tem conta recebe um e-mail avisando.
 */
export async function register(deps: AuthDeps, body: unknown, info: RequestInfo): Promise<void> {
  const parsed = parseRegister(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  const v = parsed.value;
  const now = deps.now();

  // O hash é calculado em todos os casos, para o tempo de resposta não revelar duplicidade.
  const passwordHash = await deps.hasher.hash(v.password);
  const protectedCpf = deps.cpf.protect(v.cpf);
  const created = await deps.auth.createUser({
    name: v.name,
    email: v.email,
    passwordHash,
    cpfHash: protectedCpf.hash,
    cpfEncrypted: protectedCpf.encrypted,
    consentAt: now,
    policyVersion: deps.settings.privacyPolicyVersion,
  });

  if (created.kind === 'created') {
    await sendVerification(deps, { id: created.id, name: v.name, email: v.email });
    await audit(deps, { actorUserId: created.id, action: 'auth.registered', entityType: 'user', entityId: created.id, ip: info.ip });
    return;
  }
  const existing = await deps.auth.findUserByEmail(v.email);
  if (existing !== null && existing.status !== 'DELETED') {
    const token = generateToken();
    await deps.auth.issueToken(existing.id, 'PASSWORD_RESET', hashToken(token, deps.settings.tokenSecret), new Date(now.getTime() + deps.settings.passwordResetTtlSeconds * 1000));
    sendMail(deps, accountExistsMail({ from: deps.mailFrom, to: existing.email }, existing.name, `${deps.settings.frontendUrl}/redefinir-senha?token=${token}`), 'account_exists');
  }
  deps.log.info('auth.register_duplicate', {});
}

export async function verifyEmail(deps: AuthDeps, body: unknown, info: RequestInfo): Promise<void> {
  const parsed = parseToken(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  if (!isWellFormedToken(parsed.value.token)) throw invalidLink();
  const userId = await deps.auth.consumeToken(hashToken(parsed.value.token, deps.settings.tokenSecret), 'EMAIL_VERIFICATION');
  if (userId === null) throw invalidLink();
  await deps.auth.markEmailVerified(userId, deps.now());
  await audit(deps, { actorUserId: userId, action: 'auth.email_verified', entityType: 'user', entityId: userId, ip: info.ip });
}

const invalidLink = (): AppError => new AppError(400, 'INVALID_TOKEN', 'Link inválido ou expirado. Solicite um novo.');

export async function resendVerification(deps: AuthDeps, body: unknown): Promise<void> {
  const parsed = parseEmailOnly(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  const user = await deps.auth.findUserByEmail(parsed.value.email);
  if (user === null || user.status !== 'PENDING' || user.emailVerifiedAt !== null) return;
  const last = await deps.auth.lastTokenAt(user.id, 'EMAIL_VERIFICATION');
  if (last !== null && deps.now().getTime() - last.getTime() < RESEND_COOLDOWN_MS) return;
  await sendVerification(deps, user);
}

export async function login(deps: AuthDeps, body: unknown, info: RequestInfo): Promise<SessionTokens> {
  const parsed = parseLogin(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  const { email, password } = parsed.value;
  const generic = (): AppError => unauthorized('E-mail ou senha inválidos.', 'INVALID_CREDENTIALS');
  const now = deps.now();

  const user = await deps.auth.findUserByEmail(email);
  if (user === null || user.passwordHash === null) {
    await deps.hasher.verify(await dummy(deps), password);
    throw generic();
  }
  if (user.lockedUntil !== null && user.lockedUntil.getTime() > now.getTime()) {
    await deps.hasher.verify(await dummy(deps), password);
    deps.log.warn('auth.login_while_locked', { userId: user.id });
    throw generic();
  }

  const valid = await deps.hasher.verify(user.passwordHash, password);
  if (!valid) {
    const lockedUntil = await deps.auth.registerFailedLogin(user.id, deps.settings.maxFailedLogins, deps.settings.lockMinutes);
    await audit(deps, { actorUserId: user.id, action: lockedUntil ? 'auth.account_locked' : 'auth.login_failed', entityType: 'user', entityId: user.id, ip: info.ip });
    throw generic();
  }

  if (user.status === 'PENDING') {
    throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Confirme o seu e-mail para entrar. Você pode solicitar um novo link de confirmação.');
  }
  if (user.status !== 'ACTIVE') {
    throw new AppError(403, 'FORBIDDEN', 'Conta indisponível. Entre em contato com o suporte.');
  }

  await deps.auth.recordSuccessfulLogin(user.id, now);
  if (deps.hasher.needsRehash(user.passwordHash)) {
    await deps.auth.setPassword(user.id, await deps.hasher.hash(password), user.createdAt > now ? user.createdAt : now).catch(() => undefined);
  }
  const tokens = await issueSessionTokens(deps, user, info);
  await audit(deps, { actorUserId: user.id, action: 'auth.login', entityType: 'user', entityId: user.id, ip: info.ip });
  return tokens;
}

export async function refresh(deps: AuthDeps, body: unknown, info: RequestInfo): Promise<SessionTokens> {
  const parsed = parseRefresh(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  const bad = (): AppError => unauthorized('Sessão inválida ou expirada. Entre novamente.');
  if (!isWellFormedToken(parsed.value.refreshToken)) throw bad();

  const now = deps.now();
  const newToken = generateToken();
  const expiresAt = new Date(now.getTime() + deps.settings.refreshTtlSeconds * 1000);
  const result = await deps.auth.rotateSession({
    oldHash: hashToken(parsed.value.refreshToken, deps.settings.tokenSecret),
    newHash: hashToken(newToken, deps.settings.tokenSecret),
    expiresAt,
    ip: info.ip,
    userAgent: ua(info.userAgent),
  });
  if (result.outcome === 'reused') {
    // Um token já usado voltou: provável roubo. A família inteira foi revogada no banco.
    deps.log.warn('auth.refresh_reuse_detected', { userId: result.userId });
    await audit(deps, { actorUserId: result.userId, action: 'auth.refresh_reuse_detected', entityType: 'user', entityId: result.userId, ip: info.ip });
    throw unauthorized('Sessão encerrada por segurança. Entre novamente.');
  }
  if (result.outcome !== 'rotated') throw bad();
  const user = await deps.auth.findUserById(result.userId);
  if (user === null || user.status !== 'ACTIVE') throw bad();
  return buildTokens(deps, user, result.sessionId, newToken, expiresAt);
}

export async function logout(deps: AuthDeps, principal: { userId: string; sessionId: string }, info: RequestInfo): Promise<void> {
  await deps.auth.revokeSession(principal.sessionId, principal.userId, 'LOGOUT');
  await audit(deps, { actorUserId: principal.userId, action: 'auth.logout', entityType: 'session', entityId: principal.sessionId, ip: info.ip });
}

export async function logoutAll(deps: AuthDeps, principal: { userId: string }, info: RequestInfo): Promise<number> {
  const n = await deps.auth.revokeUserSessions(principal.userId, 'LOGOUT_ALL');
  await audit(deps, { actorUserId: principal.userId, action: 'auth.logout_all', entityType: 'user', entityId: principal.userId, metadata: { sessions: n }, ip: info.ip });
  return n;
}

export async function forgotPassword(deps: AuthDeps, body: unknown): Promise<void> {
  const parsed = parseEmailOnly(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  const user = await deps.auth.findUserByEmail(parsed.value.email);
  if (user === null || user.status !== 'ACTIVE') return;
  const last = await deps.auth.lastTokenAt(user.id, 'PASSWORD_RESET');
  if (last !== null && deps.now().getTime() - last.getTime() < RESEND_COOLDOWN_MS) return;
  await sendReset(deps, user);
}

export async function resetPassword(deps: AuthDeps, body: unknown, info: RequestInfo): Promise<void> {
  const parsed = parseResetPassword(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  if (!isWellFormedToken(parsed.value.token)) throw invalidLink();
  const passwordHash = await deps.hasher.hash(parsed.value.password);
  const userId = await deps.auth.consumeToken(hashToken(parsed.value.token, deps.settings.tokenSecret), 'PASSWORD_RESET');
  if (userId === null) throw invalidLink();
  const user = await deps.auth.findUserById(userId);
  if (user === null || user.status === 'DELETED' || user.status === 'SUSPENDED') throw invalidLink();
  const now = deps.now();
  await deps.auth.setPassword(userId, passwordHash, now);
  await deps.auth.clearLock(userId);
  // Quem recebeu o e-mail comprovou que controla o endereço.
  if (user.status === 'PENDING') await deps.auth.markEmailVerified(userId, now);
  await deps.auth.revokeUserSessions(userId, 'PASSWORD_RESET');
  await audit(deps, { actorUserId: userId, action: 'auth.password_reset', entityType: 'user', entityId: userId, ip: info.ip });
  sendMail(deps, passwordChangedMail({ from: deps.mailFrom, to: user.email }, user.name), 'password_changed');
}

export async function changePassword(deps: AuthDeps, principal: { userId: string; sessionId: string }, body: unknown, info: RequestInfo): Promise<void> {
  const parsed = parseChangePassword(body);
  if (!parsed.ok) throw validationError(parsed.errors);
  const user = await deps.auth.findUserById(principal.userId);
  if (user === null || user.passwordHash === null) throw unauthorized();
  const valid = await deps.hasher.verify(user.passwordHash, parsed.value.currentPassword);
  if (!valid) {
    // Falhas aqui também contam para o bloqueio: um token de acesso roubado não pode ser usado para adivinhar a senha.
    await deps.auth.registerFailedLogin(user.id, deps.settings.maxFailedLogins, deps.settings.lockMinutes);
    throw validationError({ currentPassword: 'Senha atual incorreta.' });
  }
  const policy = validatePassword(parsed.value.newPassword, { email: user.email, name: user.name });
  if (policy) throw validationError({ newPassword: policy });
  if (parsed.value.newPassword === parsed.value.currentPassword) throw validationError({ newPassword: 'A nova senha deve ser diferente da atual.' });

  await deps.auth.setPassword(user.id, await deps.hasher.hash(parsed.value.newPassword), deps.now());
  await deps.auth.revokeUserSessions(user.id, 'PASSWORD_CHANGED', principal.sessionId);
  await audit(deps, { actorUserId: user.id, action: 'auth.password_changed', entityType: 'user', entityId: user.id, ip: info.ip });
  sendMail(deps, passwordChangedMail({ from: deps.mailFrom, to: user.email }, user.name), 'password_changed');
}

/** Valida o token de acesso E a sessão no banco (logout, suspensão e troca de papel valem na hora). */
export function createAuthenticator(deps: Pick<AuthDeps, 'auth' | 'settings' | 'now'>): (token: string) => Promise<{ userId: string; sessionId: string; role: Role } | null> {
  return async (token) => {
    const r = verifyAccessToken(token, deps.settings.accessSecret, {
      issuer: deps.settings.issuer,
      audience: deps.settings.audience,
      nowSeconds: Math.floor(deps.now().getTime() / 1000),
    });
    if (!r.ok) return null;
    const live = await deps.auth.findActiveSession(r.claims.sid, r.claims.sub);
    if (live === null || live.status !== 'ACTIVE') return null;
    return { userId: r.claims.sub, sessionId: r.claims.sid, role: live.role };
  };
}

/** Criação de administradores fora da API pública (script de implantação). */
export async function createPrivilegedUser(
  deps: Pick<AuthDeps, 'auth' | 'hasher' | 'audit' | 'now' | 'log'>,
  input: { name: string; email: string; password: string; role: Role },
): Promise<string> {
  const name = cleanName(input.name);
  const email = input.email.trim().toLowerCase();
  const errors: Record<string, string> = {};
  const ne = nameError(name, false);
  if (ne) errors.name = ne;
  const ee = emailError(email);
  if (ee) errors.email = ee;
  const pe = validatePassword(input.password, { email, name });
  if (pe) errors.password = pe;
  if (input.role === 'STUDENT') errors.role = 'Use o cadastro normal para alunos.';
  if (Object.keys(errors).length > 0) throw validationError(errors);
  const created = await deps.auth.createPrivilegedUser({ name, email, passwordHash: await deps.hasher.hash(input.password), role: input.role, now: deps.now() });
  if (created.kind === 'duplicate') throw validationError({ email: 'Já existe um usuário com este e-mail.' });
  try {
    await deps.audit.record({ actorUserId: null, action: 'user.privileged_created', entityType: 'user', entityId: created.id, metadata: { role: input.role } });
  } catch {
    deps.log.error('audit.failed', { action: 'user.privileged_created' });
  }
  return created.id;
}
