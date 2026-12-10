import { ok } from '../../http/envelope.ts';
import type { ApiRequest, HandlerContext, Principal, Route } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import * as svc from './service.ts';
import type { Actor, AdminDeps } from './service.ts';

const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: (ctx.principal as Principal).userId, ip: req.ip });
const COMMON = [{ status: 401, description: 'Não autenticado' }, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const q = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({ name, in: 'query' as const, description, required: false, schema });
const PAGE = [q('page', 'Página', { type: 'integer' }), q('pageSize', 'Itens por página', { type: 'integer' })];
const idParam = (what: string) => ({ name: 'id', in: 'path' as const, description: `UUID d${what}`, required: true, schema: { type: 'string', format: 'uuid' } });

/** Painel administrativo da Academy: métricas, relatórios de vendas e trilha de auditoria. */
export function adminRoutes(deps: AdminDeps): Route[] {
  const base = { cors: 'frontends' as const, auth: { roles: ADMIN_ROLES } };
  const P = '/api/v1/admin';
  const PAINEL = ['Painel administrativo'];
  return [
    {
      ...base,
      method: 'GET',
      path: `${P}/dashboard`,
      operationId: 'adminDashboard',
      doc: {
        summary: 'Números do painel',
        description:
          'Alunos, cursos, matrículas, faturamento, vendas, pagamentos pendentes, certificados e cursos mais vendidos. ' +
          '**Venda** é pedido PAID com valor maior que zero (matrícula gratuita não é venda). **Faturamento** soma os pedidos PAID; pedido reembolsado sai do faturamento e aparece em `refundedCents`. ' +
          '**Pendente** é pedido aguardando pagamento ainda dentro do prazo. Valores em centavos.',
        tags: PAINEL,
        responses: [{ status: 200, description: 'Números atuais' }, ...COMMON],
      },
      handler: async () => ({ body: ok(await svc.getDashboard(deps), 'Painel') }),
    },
    {
      ...base,
      method: 'GET',
      path: `${P}/reports/sales`,
      operationId: 'adminSalesReport',
      doc: {
        summary: 'Relatório de vendas por dia ou mês',
        description:
          'Período no horário de Brasília; `to` é inclusivo. Sem parâmetros: últimos 30 dias, por dia. Só aparecem períodos com movimento. ' +
          'O banco não guarda a data do reembolso: um pedido reembolsado é atribuído ao dia do pagamento original.',
        tags: PAINEL,
        parameters: [q('from', 'Data inicial AAAA-MM-DD'), q('to', 'Data final AAAA-MM-DD (inclusiva)'), q('groupBy', 'day (padrão) ou month', { type: 'string', enum: ['day', 'month'] })],
        responses: [{ status: 200, description: 'Séries, totais e cursos mais vendidos do período' }, { status: 422, description: 'Datas inválidas ou período grande demais' }, ...COMMON],
      },
      handler: async (r) => ({ body: ok(await svc.getSalesReport(deps, r.query), 'Relatório de vendas') }),
    },
    {
      ...base,
      method: 'GET',
      path: `${P}/audit-logs`,
      operationId: 'adminListAuditLogs',
      doc: {
        summary: 'Consulta a trilha de auditoria (somente leitura)',
        description: 'Mais recentes primeiro. A trilha não tem rota de alteração nem de exclusão.',
        tags: PAINEL,
        parameters: [q('action', 'Ação exata (ex.: catalog.course_published)'), q('entityType', 'Tipo da entidade (ex.: course)'), q('entityId', 'Identificador da entidade'), q('actorUserId', 'UUID de quem agiu', { type: 'string', format: 'uuid' }), ...PAGE],
        responses: [{ status: 200, description: 'Registros (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }, ...COMMON],
      },
      handler: async (r) => {
        const x = await svc.listAudit(deps, r.query);
        return { body: ok(x.items, 'Trilha de auditoria', x.meta as unknown as Record<string, unknown>) };
      },
    },
  ];
}
