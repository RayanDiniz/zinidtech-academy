import { loadConfig, ConfigError } from './config.ts';
import { createCore } from './http/core.ts';
import { createApp } from './app.ts';
import { createSmtpMailer } from './infra/mail/smtp-mailer.ts';
import { createPrisma } from './infra/prisma/client.ts';
import { createArgon2Hasher } from './infra/argon2-hasher.ts';
import { createCatalogRepository, createLearningRepository } from './infra/prisma/catalog-repositories.ts';
import { createExamRepository } from './infra/prisma/exam-repositories.ts';
import { createCertificateRepository } from './infra/prisma/certificate-repositories.ts';
import { createAdminMetricsRepository } from './infra/prisma/admin-repositories.ts';
import { createSupportRepository } from './infra/prisma/support-repositories.ts';
import { createOrderRepository } from './infra/prisma/order-repositories.ts';
import { createGatewayRegistry } from './payments/registry.ts';
import { createInterFromConfig } from './payments/inter/from-config.ts';
import { createMercadoPagoFromConfig } from './payments/mercadopago/from-config.ts';
import { createAuditLog, createAuthRepository, createUserRepository } from './infra/prisma/auth-repositories.ts';
import { CpfProtector } from './security/cpf-protection.ts';
import { createAuthenticator } from './modules/auth/service.ts';
import { createHealthRepository } from './infra/prisma/repositories.ts';
import { createLogger } from './logger.ts';
import { buildRoutes } from './routes.ts';

const VERSION = '0.1.0';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }

  const log = createLogger(config.logLevel);
  const prisma = createPrisma(config.databaseUrl);
  const now = (): number => Date.now();

  const mailer = config.smtp === null ? null : createSmtpMailer(config.smtp);
  const authRepo = createAuthRepository(prisma);
  const audit = createAuditLog(prisma);
  const cpf = new CpfProtector({ encryptionKeyBase64: config.auth.cpfEncryptionKey, hashKeyBase64: config.auth.cpfHashKey });
  const authDeps = {
    auth: authRepo,
    audit,
    hasher: createArgon2Hasher(),
    cpf,
    mailer,
    mailFrom: config.mailFrom,
    settings: config.auth,
    now: () => new Date(),
    log,
    // Envio de e-mail sem esperar; falhas já são tratadas (e logadas) dentro do serviço.
    background: (work: Promise<unknown>) => {
      work.catch(() => undefined);
    },
  };

  const catalogRepo = createCatalogRepository(prisma);
  const orderRepo = createOrderRepository(prisma);
  const supportRepo = createSupportRepository(prisma);
  // Sem gateway configurado, gerar pagamento responde 503 e webhooks, 404. Mercado Pago vem primeiro: é o que atende PIX por padrão.
  const gatewayList = [
    ...(config.mercadoPago === null ? [] : [createMercadoPagoFromConfig(config.mercadoPago)]),
    ...(config.inter === null ? [] : [createInterFromConfig(config.inter)]),
  ];
  const gateways = createGatewayRegistry(gatewayList);
  if (config.mercadoPago !== null) log.info('payments.gateway_enabled', { provider: 'MERCADO_PAGO' });
  if (config.inter !== null) log.info('payments.gateway_enabled', { provider: 'INTER', env: config.inter.env });

  const { routes, openapi } = buildRoutes({
    auth: authDeps,
    catalog: { catalog: catalogRepo, audit, log, now: () => new Date() },
    learning: { learning: createLearningRepository(prisma), now: () => new Date() },
    exams: { exams: createExamRepository(prisma), learning: createLearningRepository(prisma), audit, log, now: () => new Date() },
    orders: { orders: orderRepo, catalog: catalogRepo, gateways, cpf, audit, log, now: () => new Date(), orderTtlHours: config.orderTtlHours },
    enrollments: { orders: orderRepo, catalog: catalogRepo, audit, log, now: () => new Date() },
    certificates: { certs: createCertificateRepository(prisma), audit, log, now: () => new Date(), academyOrigin: config.academyOrigin },
    admin: { metrics: createAdminMetricsRepository(prisma), support: supportRepo, audit, log, now: () => new Date() },
    support: { support: supportRepo, audit, mailer, mail: { from: config.mailFrom, to: config.supportTo, adminUrl: config.academyOrigin }, log, now: () => new Date() },
    users: { auth: authRepo, users: createUserRepository(prisma), audit, cpf, log },
    health: createHealthRepository(prisma),
    startedAt: now(),
    now,
    swaggerEnabled: config.swaggerEnabled,
    version: VERSION,
    serverUrl: '/',
  });

  const core = createCore({ config, routes, log, authenticate: createAuthenticator(authDeps) });
  const app = createApp({ core, config, openapi, log });
  const server = app.listen(config.port, () => log.info('server.listening', { port: config.port, env: config.env }));

  const shutdown = (signal: string): void => {
    log.info('server.shutdown', { signal });
    server.close(() => {
      prisma.$disconnect().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  process.stderr.write(`Falha ao iniciar: ${err instanceof Error ? err.name : 'erro desconhecido'}\n`);
  process.exit(1);
});
