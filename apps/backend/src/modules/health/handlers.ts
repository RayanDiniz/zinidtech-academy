import { ok } from '../../http/envelope.ts';
import { unavailable } from '../../http/errors.ts';
import type { Route } from '../../http/types.ts';
import type { HealthRepository } from '../../ports.ts';

export function healthRoutes(deps: { health: HealthRepository; startedAt: number; now: () => number; timeoutMs?: number }): Route[] {
  const timeoutMs = deps.timeoutMs ?? 2000;
  return [
    {
      method: 'GET',
      path: '/api/v1/health',
      operationId: 'getHealth',
      cors: 'none',
      doc: {
        summary: 'Verifica se a API está no ar',
        description: 'Não consulta o banco. Use para verificação de processo (liveness).',
        tags: ['Saúde'],
        responses: [{ status: 200, description: 'API em funcionamento' }],
      },
      handler: async () => ({ body: ok({ status: 'ok', uptimeSeconds: Math.floor((deps.now() - deps.startedAt) / 1000) }, 'API em funcionamento') }),
    },
    {
      method: 'GET',
      path: '/api/v1/health/ready',
      operationId: 'getReadiness',
      cors: 'none',
      doc: {
        summary: 'Verifica se a API consegue falar com o banco',
        description: 'Executa uma consulta simples no PostgreSQL. Use para verificação de prontidão (readiness).',
        tags: ['Saúde'],
        responses: [
          { status: 200, description: 'API e banco disponíveis' },
          { status: 503, description: 'Banco indisponível' },
        ],
      },
      handler: async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            deps.health.ping(),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
            }),
          ]);
        } catch {
          throw unavailable('Banco de dados indisponível.');
        } finally {
          clearTimeout(timer);
        }
        return { body: ok({ status: 'ready' }, 'API pronta') };
      },
    },
  ];
}
