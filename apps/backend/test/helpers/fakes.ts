import type { Config } from '../../src/config.ts';
import { createCore, type ApiCore } from '../../src/http/core.ts';
import type { ApiRequest, ApiResponse } from '../../src/http/types.ts';
import { silentLogger, type Logger } from '../../src/logger.ts';
import type { HealthRepository, MailMessage, Mailer, PaymentGateway } from '../../src/ports.ts';
import { buildRoutes } from '../../src/routes.ts';
import { createAuthenticator } from '../../src/modules/auth/service.ts';
import { CpfProtector } from '../../src/security/cpf-protection.ts';
import { FakeCatalogStore } from './catalog-fakes.ts';
import { FakeExamStore } from './exam-fakes.ts';
import { FakeOrderStore } from './order-fakes.ts';
import { FakeCertStore } from './cert-fakes.ts';
import { FakeMetrics } from './admin-fakes.ts';
import { FakeSupport } from './support-fakes.ts';
import { FakeGateway } from './fake-gateway.ts';
import { createGatewayRegistry } from '../../src/payments/registry.ts';
import { FakeAudit, FakeAuthRepo, FakeHasher } from './auth-fakes.ts';

export class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  fail = false;
  async send(m: MailMessage) {
    if (this.fail) throw new Error('smtp caiu para maria@exemplo.com.br');
    this.sent.push(m);
  }
}

export class FakeHealth implements HealthRepository {
  fail = false;
  hang = false;
  async ping() {
    if (this.fail) throw new Error('db');
    if (this.hang) await new Promise(() => {});
  }
}

export const baseConfig: Pick<Config, 'academyOrigin' | 'extraOrigins' | 'rateLimit' | 'env'> = {
  env: 'production',
  academyOrigin: 'https://cursos.zinidtech.com.br',
  extraOrigins: ['http://localhost:5173'],
  rateLimit: { windowMs: 60_000, globalMax: 100, supportMax: 3, loginMax: 1000, authMax: 1000 },
};

export interface Harness {
  core: ApiCore;
  openapi: Record<string, unknown>;
  mailer: FakeMailer;
  health: FakeHealth;
  authRepo: FakeAuthRepo;
  store: FakeCatalogStore;
  examStore: FakeExamStore;
  orderStore: FakeOrderStore;
  certStore: FakeCertStore;
  gateway: FakeGateway;
  support: FakeSupport;
  metrics: FakeMetrics;
  audit: FakeAudit;
  hasher: FakeHasher;
  /** Aguarda os envios de e-mail feitos em segundo plano. */
  flush(): Promise<void>;
  logs: { event: string; fields: Record<string, unknown> }[];
  clock: { t: number };
  call(method: string, path: string, opts?: Partial<ApiRequest>): Promise<ApiResponse>;
}

export function harness(over: { config?: Partial<typeof baseConfig>; mailer?: boolean; gateway?: boolean; gatewayImpl?: PaymentGateway; swagger?: boolean; healthTimeoutMs?: number } = {}): Harness {
  const clock = { t: Date.UTC(2026, 0, 1, 12, 0, 0) };
  const logs: Harness['logs'] = [];
  const log: Logger = {
    debug: () => {},
    info: (event, fields) => logs.push({ event, fields: fields ?? {} }),
    warn: (event, fields) => logs.push({ event, fields: fields ?? {} }),
    error: (event, fields) => logs.push({ event, fields: fields ?? {} }),
  };
  const mailer = new FakeMailer();
  const health = new FakeHealth();
  const config = { ...baseConfig, ...over.config };
  const authRepo = new FakeAuthRepo(clock);
  const audit = new FakeAudit();
  const hasher = new FakeHasher();
  const cpf = new CpfProtector({ encryptionKeyBase64: Buffer.alloc(32, 1).toString('base64'), hashKeyBase64: Buffer.alloc(32, 2).toString('base64') });
  const store = new FakeCatalogStore(clock);
  const examStore = new FakeExamStore(store);
  const orderStore = new FakeOrderStore(store, authRepo);
  const certStore = new FakeCertStore(store, examStore, orderStore, authRepo);
  const metrics = new FakeMetrics();
  const support = new FakeSupport(authRepo);
  const gateway = new FakeGateway(() => new Date(clock.t));
  const gateways = createGatewayRegistry(over.gateway === false ? [] : [over.gatewayImpl ?? gateway]);
  const pending: Promise<unknown>[] = [];
  const authDeps = {
    auth: authRepo,
    audit,
    hasher,
    cpf,
    mailer: over.mailer === false ? null : mailer,
    mailFrom: 'ZinidTech <nao-responda@zinidtech.com.br>',
    settings: {
      accessSecret: 'a'.repeat(40),
      tokenSecret: 'b'.repeat(40),
      accessTtlSeconds: 900,
      refreshTtlSeconds: 30 * 86400,
      emailVerificationTtlSeconds: 86400,
      passwordResetTtlSeconds: 1800,
      maxFailedLogins: 3,
      lockMinutes: 15,
      issuer: 'zinidtech-academy-api',
      audience: 'zinidtech-academy-clients',
      frontendUrl: 'https://cursos.zinidtech.com.br',
      privacyPolicyVersion: null,
    },
    now: () => new Date(clock.t),
    log,
    background: (w: Promise<unknown>) => void pending.push(w),
  };
  const { routes, openapi } = buildRoutes({
    auth: authDeps,
    admin: { metrics, support, audit, log, now: () => new Date(clock.t) },
    users: { auth: authRepo, users: authRepo, audit, cpf, log },
    catalog: { catalog: store, audit, log, now: () => new Date(clock.t) },
    learning: { learning: store, now: () => new Date(clock.t) },
    exams: { exams: examStore, learning: store, audit, log, now: () => new Date(clock.t) },
    orders: { orders: orderStore, catalog: store, gateways, cpf, audit, log, now: () => new Date(clock.t), orderTtlHours: 48 },
    enrollments: { orders: orderStore, catalog: store, audit, log, now: () => new Date(clock.t) },
    certificates: { certs: certStore, audit, log, now: () => new Date(clock.t), academyOrigin: 'https://cursos.zinidtech.com.br' },
    support: { support, audit, mailer: over.mailer === false ? null : mailer, mail: { from: 'ZinidTech <nao-responda@zinidtech.com.br>', to: 'equipe@zinidtech.com.br', adminUrl: 'https://cursos.zinidtech.com.br' }, log, now: () => new Date(clock.t) },
    health,
    startedAt: clock.t - 5000,
    now: () => clock.t,
    swaggerEnabled: over.swagger ?? true,
    version: '0.1.0',
    serverUrl: '/',
  });
  const core = createCore({ config, routes, log, now: () => clock.t, authenticate: createAuthenticator(authDeps) });
  let n = 0;
  const call = (method: string, path: string, opts: Partial<ApiRequest> = {}): Promise<ApiResponse> =>
    core.handle({ method, path, query: {}, headers: {}, body: undefined, ip: '203.0.113.7', requestId: `req-${++n}`, ...opts });
  return {
    core, openapi, mailer, health, logs, clock, call, authRepo, store, examStore, orderStore, certStore, gateway, support, metrics, audit, hasher,
    flush: async () => void (await Promise.allSettled(pending.splice(0))),
  };
}

export { silentLogger };
