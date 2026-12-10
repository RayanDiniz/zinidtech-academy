import { ok } from '../../http/envelope.ts';
import type { ApiRequest, HandlerContext, Principal, Route } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import * as svc from './service.ts';
import type { Actor, EnrollmentsDeps } from './service.ts';

const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: (ctx.principal as Principal).userId, ip: req.ip });
const COMMON = [{ status: 401, description: 'Não autenticado' }, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const ID = { name: 'id', in: 'path' as const, description: 'UUID da matrícula', required: true, schema: { type: 'string', format: 'uuid' } };
const q = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({ name, in: 'query' as const, description, required: false, schema });
const TAG = ['Matrículas (administração)'];

export function adminEnrollmentRoutes(deps: EnrollmentsDeps): Route[] {
  const base = { cors: 'frontends' as const, auth: { roles: ADMIN_ROLES } };
  return [
    {
      ...base,
      method: 'GET',
      path: '/api/v1/admin/enrollments',
      operationId: 'adminListEnrollments',
      doc: {
        summary: 'Lista matrículas (de qualquer origem e situação)',
        description: '`hasAccess` já considera a data de validade: uma matrícula ACTIVE vencida pela data não dá acesso.',
        tags: TAG,
        parameters: [q('userId', 'UUID do aluno', { type: 'string', format: 'uuid' }), q('courseId', 'UUID do curso', { type: 'string', format: 'uuid' }), q('status', 'ACTIVE, SUSPENDED, EXPIRED ou CANCELLED'), q('source', 'PAYMENT ou ADMIN'), q('page', 'Página', { type: 'integer' }), q('pageSize', 'Itens por página', { type: 'integer' })],
        responses: [{ status: 200, description: 'Matrículas (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }, ...COMMON],
      },
      handler: async (r) => {
        const x = await svc.listEnrollments(deps, r.query);
        return { body: ok(x.items, 'Matrículas', x.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      ...base,
      method: 'GET',
      path: '/api/v1/admin/enrollments/:id',
      operationId: 'adminGetEnrollment',
      doc: { summary: 'Detalha uma matrícula', tags: TAG, parameters: [ID], responses: [{ status: 200, description: 'Matrícula' }, { status: 404, description: 'Matrícula não encontrada' }, ...COMMON] },
      handler: async (_r, c) => ({ body: ok(await svc.getEnrollment(deps, c.params.id ?? ''), 'Matrícula') }),
    },
    {
      ...base,
      method: 'POST',
      path: '/api/v1/admin/enrollments',
      operationId: 'adminGrantEnrollment',
      hasBody: true,
      doc: {
        summary: 'Libera uma matrícula sem pagamento (liberação administrativa)',
        description: 'Sempre auditada. Sem `accessType`/`accessDays` vale o padrão do curso; `accessType: TEMPORARY` com `accessDays` (30, 90, 180, 365 ou personalizado de 1 a 3650) sobrescreve. Permitida para curso em qualquer situação.',
        tags: TAG,
        requestBody: {
          description: 'Quem e o quê',
          schema: { type: 'object', required: ['userId', 'courseId'], properties: { userId: { type: 'string', format: 'uuid' }, courseId: { type: 'string', format: 'uuid' }, accessType: { type: 'string', enum: ['LIFETIME', 'TEMPORARY'] }, accessDays: { type: 'integer', minimum: 1, maximum: 3650 } } },
          example: { userId: '<uuid do aluno>', courseId: '<uuid do curso>', accessType: 'TEMPORARY', accessDays: 90 },
        },
        responses: [{ status: 201, description: 'Matrícula criada' }, { status: 404, description: 'Usuário ou curso não encontrado' }, { status: 409, description: 'Já há matrícula em aberto neste curso' }, ...BODY, ...COMMON],
      },
      handler: async (r, c) => ({ status: 201, body: ok(await svc.grantEnrollment(deps, actor(r, c), r.body), 'Matrícula liberada') }),
    },
    {
      ...base,
      method: 'PATCH',
      path: '/api/v1/admin/enrollments/:id',
      operationId: 'adminChangeEnrollmentStatus',
      hasBody: true,
      doc: {
        summary: 'Suspende, reativa ou cancela uma matrícula',
        description: 'ACTIVE → SUSPENDED ou CANCELLED; SUSPENDED → ACTIVE ou CANCELLED. Cancelada e vencida são definitivas: para voltar, libere uma nova matrícula. Auditada.',
        tags: TAG,
        parameters: [ID],
        requestBody: { description: 'Nova situação', schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ACTIVE', 'SUSPENDED', 'CANCELLED'] } } }, example: { status: 'SUSPENDED' } },
        responses: [{ status: 200, description: 'Matrícula atualizada' }, { status: 404, description: 'Matrícula não encontrada' }, { status: 409, description: 'Mudança não permitida' }, ...BODY, ...COMMON],
      },
      handler: async (r, c) => ({ body: ok(await svc.changeEnrollmentStatus(deps, actor(r, c), c.params.id ?? '', r.body), 'Matrícula atualizada') }),
    },
  ];
}
