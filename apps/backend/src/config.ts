import { z } from 'zod';
import { toOrigin } from './http/cors.ts';
import { CpfProtector } from './security/cpf-protection.ts';
import { parseDuration } from './security/duration.ts';
import type { LogLevel } from './logger.ts';

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    // Só nomes de variáveis e motivos; nunca os valores (podem conter senhas).
    super(`Configuração inválida:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** Variáveis vazias no .env (`SMTP_USER=`) contam como ausentes. */
const blankToUndefined = (v: unknown): unknown => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const opt = <T extends z.ZodType>(s: T) => z.preprocess(blankToUndefined, s.optional());
const withDefault = <T extends z.ZodType>(s: T, d: z.input<T>) => z.preprocess(blankToUndefined, s.prefault(d));

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

const envSchema = z.object({
  NODE_ENV: withDefault(z.enum(['development', 'test', 'production']), 'development'),
  API_PORT: withDefault(z.coerce.number().int().min(1).max(65535), 3000),
  DATABASE_URL: z.preprocess(blankToUndefined, z.string({ error: (i) => (i.input === undefined ? 'obrigatória' : undefined) }).regex(/^postgres(ql)?:\/\//, 'deve começar com postgresql://')),
  ACADEMY_URL: withDefault(z.string().url(), 'https://cursos.zinidtech.com.br'),
  CORS_ALLOWED_ORIGINS: withDefault(z.string(), ''),
  TRUST_PROXY: withDefault(z.coerce.number().int().min(0).max(10), 0),
  BODY_LIMIT_KB: withDefault(z.coerce.number().int().min(1).max(1024), 32),
  /** Quanto tempo um pedido pendente espera pelo pagamento antes de vencer. */
  ORDER_TTL_HOURS: withDefault(z.coerce.number().int().min(1).max(720), 48),
  // Banco Inter (PIX). Opcional: sem estas variáveis, nenhum gateway é registrado e pagar responde 503.
  INTER_ENV: withDefault(z.enum(['sandbox', 'production']), 'sandbox'),
  INTER_CLIENT_ID: opt(z.string()),
  INTER_CLIENT_SECRET: opt(z.string()),
  INTER_CERT_FILE: opt(z.string()),
  INTER_KEY_FILE: opt(z.string()),
  INTER_PIX_KEY: opt(z.string()),
  INTER_ACCOUNT: opt(z.string()),
  INTER_WEBHOOK_TOKEN: opt(z.string().min(32, 'deve ter ao menos 32 caracteres')),
  // Mercado Pago (PIX, API Orders). Opcional: sem as duas variáveis, o gateway não é registrado.
  MERCADOPAGO_ACCESS_TOKEN: opt(z.string().min(20, 'parece curto demais para um access token')),
  MERCADOPAGO_WEBHOOK_SECRET: opt(z.string().min(16, 'parece curto demais para a assinatura do webhook')),
  LOG_LEVEL: withDefault(z.enum(['debug', 'info', 'warn', 'error', 'silent']), 'info'),
  SWAGGER_ENABLED: opt(bool),

  SMTP_HOST: opt(z.string()),
  SMTP_PORT: withDefault(z.coerce.number().int().min(1).max(65535), 1025),
  SMTP_SECURE: withDefault(bool, 'false'),
  SMTP_USER: opt(z.string()),
  SMTP_PASSWORD: opt(z.string()),
  MAIL_FROM: withDefault(z.string().min(3), 'ZinidTech <nao-responda@zinidtech.com.br>'),
  SUPPORT_TO: opt(z.string().email()),

  RATE_LIMIT_WINDOW_MS: withDefault(z.coerce.number().int().min(1000), 900_000),
  RATE_LIMIT_GLOBAL_MAX: withDefault(z.coerce.number().int().min(1), 300),
  RATE_LIMIT_SUPPORT_MAX: withDefault(z.coerce.number().int().min(1), 5),
  RATE_LIMIT_LOGIN_MAX: withDefault(z.coerce.number().int().min(1), 10),
  RATE_LIMIT_AUTH_MAX: withDefault(z.coerce.number().int().min(1), 10),

  // Autenticação (Fase 5). Segredos: gere valores aleatórios (ver .env.example).
  JWT_ACCESS_SECRET: z.string({ error: (i) => (i.input === undefined ? 'obrigatória' : undefined) }).min(32, 'deve ter ao menos 32 caracteres'),
  JWT_REFRESH_SECRET: z.string({ error: (i) => (i.input === undefined ? 'obrigatória' : undefined) }).min(32, 'deve ter ao menos 32 caracteres'),
  JWT_ACCESS_TTL: withDefault(z.string(), '15m'),
  JWT_REFRESH_TTL: withDefault(z.string(), '30d'),
  EMAIL_VERIFICATION_TTL: withDefault(z.string(), '24h'),
  PASSWORD_RESET_TTL: withDefault(z.string(), '30m'),
  AUTH_MAX_FAILED_LOGINS: withDefault(z.coerce.number().int().min(3).max(20), 5),
  AUTH_LOCK_MINUTES: withDefault(z.coerce.number().int().min(1).max(1440), 15),
  CPF_ENCRYPTION_KEY: z.string({ error: (i) => (i.input === undefined ? 'obrigatória' : undefined) }),
  CPF_HASH_KEY: z.string({ error: (i) => (i.input === undefined ? 'obrigatória' : undefined) }),
  PRIVACY_POLICY_VERSION: opt(z.string().min(1).max(40)),
});

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  academyOrigin: string;
  /** Origens extras liberadas no CORS (já normalizadas). */
  extraOrigins: string[];
  trustProxy: number;
  bodyLimitKb: number;
  orderTtlHours: number;
  /** Banco Inter (PIX); null quando não configurado. Caminhos dos arquivos, nunca o conteúdo. */
  /** Mercado Pago (PIX); null quando não configurado. */
  mercadoPago: { accessToken: string; webhookSecret: string } | null;
  inter: { env: 'sandbox' | 'production'; clientId: string; clientSecret: string; certFile: string; keyFile: string; pixKey: string; account: string | null; webhookToken: string } | null;
  logLevel: LogLevel;
  swaggerEnabled: boolean;
  smtp: { host: string; port: number; secure: boolean; user?: string; password?: string } | null;
  mailFrom: string;
  supportTo: string | null;
  rateLimit: { windowMs: number; globalMax: number; supportMax: number; loginMax: number; authMax: number };
  auth: {
    accessSecret: string;
    /** Também é a chave (HMAC) dos hashes de refresh token e dos tokens de e-mail/senha. */
    tokenSecret: string;
    accessTtlSeconds: number;
    refreshTtlSeconds: number;
    emailVerificationTtlSeconds: number;
    passwordResetTtlSeconds: number;
    maxFailedLogins: number;
    lockMinutes: number;
    issuer: string;
    audience: string;
    /** Endereço do frontend (Academy), usado nos links enviados por e-mail. */
    frontendUrl: string;
    cpfEncryptionKey: string;
    cpfHashKey: string;
    privacyPolicyVersion: string | null;
  };
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  const problems: string[] = [];
  if (!parsed.success) {
    for (const issue of parsed.error.issues) problems.push(`${issue.path.join('.')}: ${issue.message}`);
    throw new ConfigError(problems);
  }
  const e = parsed.data;

  const academyOrigin = toOrigin(e.ACADEMY_URL);
  if (academyOrigin === null) problems.push('ACADEMY_URL: deve ser uma URL http(s)');

  const extraOrigins: string[] = [];
  for (const raw of e.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)) {
    if (raw === '*') {
      problems.push('CORS_ALLOWED_ORIGINS: "*" não é permitido; liste as origens');
      continue;
    }
    const origin = toOrigin(raw);
    if (origin === null) problems.push('CORS_ALLOWED_ORIGINS: contém uma origem inválida (use http(s)://host[:porta])');
    else extraOrigins.push(origin);
  }

  const ttl = (name: string, value: string): number => {
    const seconds = parseDuration(value);
    if (seconds === null) problems.push(`${name}: formato inválido (use número + s, m, h ou d; ex.: 15m)`);
    return seconds ?? 0;
  };
  const accessTtl = ttl('JWT_ACCESS_TTL', e.JWT_ACCESS_TTL);
  const refreshTtl = ttl('JWT_REFRESH_TTL', e.JWT_REFRESH_TTL);
  const verifyTtl = ttl('EMAIL_VERIFICATION_TTL', e.EMAIL_VERIFICATION_TTL);
  const resetTtl = ttl('PASSWORD_RESET_TTL', e.PASSWORD_RESET_TTL);
  if (accessTtl > 3600) problems.push('JWT_ACCESS_TTL: o token de acesso deve durar no máximo 1h');
  if (e.JWT_ACCESS_SECRET === e.JWT_REFRESH_SECRET) problems.push('JWT_ACCESS_SECRET e JWT_REFRESH_SECRET devem ser diferentes');
  try {
    new CpfProtector({ encryptionKeyBase64: e.CPF_ENCRYPTION_KEY, hashKeyBase64: e.CPF_HASH_KEY });
  } catch (err) {
    problems.push(`CPF_ENCRYPTION_KEY/CPF_HASH_KEY: ${err instanceof Error ? err.message : 'chaves inválidas'}`);
  }

  const production = e.NODE_ENV === 'production';
  if (production) {
    if (!e.ACADEMY_URL.startsWith('https://')) problems.push('ACADEMY_URL: em produção deve usar https');
    // Atrás de um proxy reverso, sem TRUST_PROXY=1 todos os usuários parecem ter o IP do proxy e dividem o mesmo limite de tentativas
    // (login e suporte). Com TRUST_PROXY=1 e a API exposta direto, o IP poderia ser forjado. Por isso a escolha é explícita.
    if (env.TRUST_PROXY === undefined || env.TRUST_PROXY.trim() === '') {
      problems.push('TRUST_PROXY: em produção defina explicitamente (1 atrás de um proxy reverso; 0 só se a API receber conexões direto da internet)');
    }
    if (extraOrigins.some((o) => !o.startsWith('https://'))) problems.push('CORS_ALLOWED_ORIGINS: em produção todas as origens devem usar https');
    // Sem e-mail, ninguém consegue confirmar a conta nem recuperar a senha.
    if (e.SMTP_HOST === undefined) problems.push('SMTP_HOST: em produção é obrigatório (confirmação de e-mail e recuperação de senha dependem dele)');
  }
  if (e.SMTP_HOST !== undefined && e.SUPPORT_TO === undefined) {
    problems.push('SUPPORT_TO: obrigatório quando SMTP_HOST está definido (e-mail da equipe que recebe os pedidos de suporte)');
  }
  if ((e.SMTP_USER === undefined) !== (e.SMTP_PASSWORD === undefined)) {
    problems.push('SMTP_USER e SMTP_PASSWORD devem ser definidos juntos');
  }
  const interVars = { INTER_CLIENT_ID: e.INTER_CLIENT_ID, INTER_CLIENT_SECRET: e.INTER_CLIENT_SECRET, INTER_CERT_FILE: e.INTER_CERT_FILE, INTER_KEY_FILE: e.INTER_KEY_FILE, INTER_PIX_KEY: e.INTER_PIX_KEY, INTER_WEBHOOK_TOKEN: e.INTER_WEBHOOK_TOKEN };
  const interMissing = Object.entries(interVars).filter(([, v]) => v === undefined).map(([k]) => k);
  if (interMissing.length > 0 && interMissing.length < Object.keys(interVars).length) {
    problems.push(`Banco Inter: faltam ${interMissing.join(', ')} (defina todas as variáveis INTER_* ou nenhuma)`);
  }
  if ((e.MERCADOPAGO_ACCESS_TOKEN === undefined) !== (e.MERCADOPAGO_WEBHOOK_SECRET === undefined)) {
    problems.push('Mercado Pago: defina MERCADOPAGO_ACCESS_TOKEN e MERCADOPAGO_WEBHOOK_SECRET juntos');
  }
  if (problems.length > 0) throw new ConfigError(problems);

  const smtp: Config['smtp'] =
    e.SMTP_HOST === undefined
      ? null
      : {
          host: e.SMTP_HOST,
          port: e.SMTP_PORT,
          secure: e.SMTP_SECURE,
          ...(e.SMTP_USER !== undefined && e.SMTP_PASSWORD !== undefined ? { user: e.SMTP_USER, password: e.SMTP_PASSWORD } : {}),
        };

  return {
    env: e.NODE_ENV,
    port: e.API_PORT,
    databaseUrl: e.DATABASE_URL,
    academyOrigin: academyOrigin as string,
    extraOrigins,
    trustProxy: e.TRUST_PROXY,
    bodyLimitKb: e.BODY_LIMIT_KB,
    orderTtlHours: e.ORDER_TTL_HOURS,
    mercadoPago:
      e.MERCADOPAGO_ACCESS_TOKEN !== undefined && e.MERCADOPAGO_WEBHOOK_SECRET !== undefined
        ? { accessToken: e.MERCADOPAGO_ACCESS_TOKEN, webhookSecret: e.MERCADOPAGO_WEBHOOK_SECRET }
        : null,
    inter:
      interMissing.length > 0
        ? null
        : {
            env: e.INTER_ENV, clientId: e.INTER_CLIENT_ID as string, clientSecret: e.INTER_CLIENT_SECRET as string, certFile: e.INTER_CERT_FILE as string,
            keyFile: e.INTER_KEY_FILE as string, pixKey: e.INTER_PIX_KEY as string, account: e.INTER_ACCOUNT ?? null, webhookToken: e.INTER_WEBHOOK_TOKEN as string,
          },
    logLevel: e.LOG_LEVEL,
    // Documentação interativa só aparece por padrão fora de produção.
    swaggerEnabled: e.SWAGGER_ENABLED ?? !production,
    smtp,
    mailFrom: e.MAIL_FROM,
    supportTo: e.SUPPORT_TO ?? null,
    rateLimit: {
      windowMs: e.RATE_LIMIT_WINDOW_MS,
      globalMax: e.RATE_LIMIT_GLOBAL_MAX,
      supportMax: e.RATE_LIMIT_SUPPORT_MAX,
      loginMax: e.RATE_LIMIT_LOGIN_MAX,
      authMax: e.RATE_LIMIT_AUTH_MAX,
    },
    auth: {
      accessSecret: e.JWT_ACCESS_SECRET,
      tokenSecret: e.JWT_REFRESH_SECRET,
      accessTtlSeconds: accessTtl,
      refreshTtlSeconds: refreshTtl,
      emailVerificationTtlSeconds: verifyTtl,
      passwordResetTtlSeconds: resetTtl,
      maxFailedLogins: e.AUTH_MAX_FAILED_LOGINS,
      lockMinutes: e.AUTH_LOCK_MINUTES,
      issuer: 'zinidtech-academy-api',
      audience: 'zinidtech-academy-clients',
      frontendUrl: e.ACADEMY_URL.replace(/\/+$/, ''),
      cpfEncryptionKey: e.CPF_ENCRYPTION_KEY,
      cpfHashKey: e.CPF_HASH_KEY,
      privacyPolicyVersion: e.PRIVACY_POLICY_VERSION ?? null,
    },
  };
}
