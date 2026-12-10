import type { Route } from './http/types.ts';
import { buildOpenApi } from './openapi.ts';
import { ok } from './http/envelope.ts';
import { authRoutes } from './modules/auth/handlers.ts';
import type { AuthDeps } from './modules/auth/service.ts';
import { usersRoutes } from './modules/users/handlers.ts';
import type { UsersDeps } from './modules/users/service.ts';
import { adminCatalogRoutes, publicCatalogRoutes } from './modules/catalog/handlers.ts';
import type { CatalogDeps } from './modules/catalog/service.ts';
import { learningRoutes } from './modules/learning/handlers.ts';
import type { LearningDeps } from './modules/learning/service.ts';
import { adminExamRoutes, examRoutes } from './modules/exams/handlers.ts';
import type { ExamsDeps } from './modules/exams/service.ts';
import { adminOrderRoutes, orderRoutes, paymentWebhookRoutes } from './modules/orders/handlers.ts';
import type { OrdersDeps } from './modules/orders/service.ts';
import { adminEnrollmentRoutes } from './modules/enrollments/handlers.ts';
import type { EnrollmentsDeps } from './modules/enrollments/service.ts';
import { adminCertificateRoutes, certificateRoutes, publicCertificateRoutes } from './modules/certificates/handlers.ts';
import type { CertificatesDeps } from './modules/certificates/service.ts';
import { adminRoutes } from './modules/admin/handlers.ts';
import type { AdminDeps } from './modules/admin/service.ts';
import { supportRoutes } from './modules/support/handlers.ts';
import type { SupportDeps } from './modules/support/service.ts';
import { healthRoutes } from './modules/health/handlers.ts';
import type { HealthRepository } from './ports.ts';

export interface RouteDeps {
  auth: AuthDeps;
  users: UsersDeps;
  catalog: CatalogDeps;
  learning: LearningDeps;
  exams: ExamsDeps;
  orders: OrdersDeps;
  enrollments: EnrollmentsDeps;
  certificates: CertificatesDeps;
  admin: AdminDeps;
  support: SupportDeps;
  health: HealthRepository;
  startedAt: number;
  now: () => number;
  swaggerEnabled: boolean;
  version: string;
  serverUrl: string;
}

/**
 * Tabela única de rotas. A documentação OpenAPI nasce desta tabela.
 * Só entram rotas realmente implementadas (domínios futuros não aparecem aqui).
 */
export function buildRoutes(deps: RouteDeps): { routes: Route[]; openapi: Record<string, unknown> } {
  const routes: Route[] = [
    ...healthRoutes({ health: deps.health, startedAt: deps.startedAt, now: deps.now }),
    ...authRoutes(deps.auth),
    ...usersRoutes(deps.users),
    ...publicCatalogRoutes(deps.catalog),
    ...adminCatalogRoutes(deps.catalog),
    ...learningRoutes(deps.learning),
    ...adminExamRoutes(deps.exams),
    ...examRoutes(deps.exams),
    ...orderRoutes(deps.orders),
    ...paymentWebhookRoutes(deps.orders),
    ...adminOrderRoutes(deps.orders),
    ...adminEnrollmentRoutes(deps.enrollments),
    ...certificateRoutes(deps.certificates),
    ...publicCertificateRoutes(deps.certificates),
    ...adminCertificateRoutes(deps.certificates),
    ...supportRoutes(deps.support),
    ...adminRoutes(deps.admin),
  ];
  let openapi: Record<string, unknown> = {};
  if (deps.swaggerEnabled) {
    routes.push({
      method: 'GET',
      path: '/api/v1/openapi.json',
      operationId: 'getOpenApi',
      cors: 'none',
      doc: { summary: 'Documento OpenAPI desta API', tags: ['Documentação'], responses: [{ status: 200, description: 'Especificação OpenAPI 3.0' }] },
      handler: async () => ({ body: ok(openapi, 'Especificação OpenAPI') }),
    });
  }
  // Gerado depois de montar a tabela completa, para que tudo o que existe esteja documentado.
  openapi = buildOpenApi(routes, { version: deps.version, serverUrl: deps.serverUrl });
  return { routes, openapi };
}
