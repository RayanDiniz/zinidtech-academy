import { ok } from '../../http/envelope.ts';
import { paginationMeta, parsePagination } from '../../http/pagination.ts';
import type { Principal, Route } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import { changeRole, changeStatus, getMe, getUser, listMySessions, listUsers, parseUserFilter, revokeMySession, updateMe, type UsersDeps } from './service.ts';

const ID = { name: 'id', in: 'path' as const, description: 'UUID', required: true, schema: { type: 'string', format: 'uuid' } };
const P = (c: { principal?: Principal }): Principal => c.principal as Principal;
const AUTH = [{ status: 401, description: 'Não autenticado' }];
const ADMIN = [...AUTH, { status: 403, description: 'Papel sem permissão' }];

export function usersRoutes(deps: UsersDeps): Route[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/users/me',
      operationId: 'usersGetMe',
      cors: 'frontends',
      auth: {},
      doc: { summary: 'Perfil do usuário autenticado', description: 'O CPF é devolvido mascarado (`cpfMasked`); o número completo nunca sai da API.', tags: ['Usuários'], responses: [{ status: 200, description: 'Perfil' }, ...AUTH] },
      handler: async (_req, ctx) => ({ body: ok(await getMe(deps, P(ctx)), 'Perfil') }),
    },
    {
      method: 'PATCH',
      path: '/api/v1/users/me',
      operationId: 'usersUpdateMe',
      cors: 'frontends',
      auth: {},
      hasBody: true,
      doc: {
        summary: 'Atualiza nome e/ou telefone do próprio perfil',
        description: 'Só `name` e `phone` podem ser alterados. E-mail, CPF, papel e situação não.',
        tags: ['Usuários'],
        requestBody: { description: 'Campos a alterar', schema: { type: 'object', properties: { name: { type: 'string' }, phone: { type: 'string', nullable: true } } }, example: { name: 'Maria S. Souza' } },
        responses: [{ status: 200, description: 'Perfil atualizado' }, { status: 400, description: 'Corpo inválido' }, { status: 415, description: 'Content-Type inválido' }, { status: 422, description: 'Dados inválidos' }, ...AUTH],
      },
      handler: async (req, ctx) => ({ body: ok(await updateMe(deps, P(ctx), req.body), 'Perfil atualizado') }),
    },
    {
      method: 'GET',
      path: '/api/v1/users/me/sessions',
      operationId: 'usersListMySessions',
      cors: 'frontends',
      auth: {},
      doc: { summary: 'Histórico das últimas 50 sessões do usuário', description: 'Inclui dispositivo (user-agent), IP, datas e motivo de encerramento. `current` marca a sessão do token usado.', tags: ['Usuários'], responses: [{ status: 200, description: 'Sessões' }, ...AUTH] },
      handler: async (_req, ctx) => ({ body: ok(await listMySessions(deps, P(ctx)), 'Sessões') }),
    },
    {
      method: 'DELETE',
      path: '/api/v1/users/me/sessions/:id',
      operationId: 'usersRevokeMySession',
      cors: 'frontends',
      auth: {},
      doc: { summary: 'Encerra uma sessão do próprio usuário', tags: ['Usuários'], parameters: [ID], responses: [{ status: 200, description: 'Sessão encerrada' }, { status: 404, description: 'Sessão não encontrada (ou de outro usuário)' }, ...AUTH] },
      handler: async (_req, ctx) => {
        await revokeMySession(deps, P(ctx), ctx.params.id ?? '');
        return { body: ok(null, 'Sessão encerrada') };
      },
    },
    {
      method: 'GET',
      path: '/api/v1/users',
      operationId: 'usersList',
      cors: 'frontends',
      auth: { roles: ADMIN_ROLES },
      doc: {
        summary: 'Lista usuários (ADMIN, SUPER_ADMIN)',
        description: 'Paginada. Filtros: `q` (nome ou e-mail), `role`, `status`; ordenação `sort` (createdAt, name, email; prefixo `-` para decrescente).',
        tags: ['Usuários (administração)'],
        parameters: [
          { name: 'page', in: 'query', description: 'Página (a partir de 1)', required: false, schema: { type: 'integer', minimum: 1, default: 1 } },
          { name: 'pageSize', in: 'query', description: 'Itens por página (máx. 100)', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          { name: 'q', in: 'query', description: 'Busca por nome ou e-mail', required: false, schema: { type: 'string' } },
          { name: 'role', in: 'query', description: 'Papel', required: false, schema: { type: 'string', enum: ['SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'STUDENT'] } },
          { name: 'status', in: 'query', description: 'Situação', required: false, schema: { type: 'string', enum: ['PENDING', 'ACTIVE', 'SUSPENDED', 'DELETED'] } },
          { name: 'sort', in: 'query', description: 'Ordenação', required: false, schema: { type: 'string', example: '-createdAt' } },
        ],
        responses: [{ status: 200, description: 'Usuários (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }, ...ADMIN],
      },
      handler: async (req) => {
        const p = parsePagination(req.query);
        const r = await listUsers(deps, parseUserFilter(req.query), p);
        return { body: ok(r.items, 'Usuários', paginationMeta(p, r.total) as unknown as Record<string, unknown>) };
      },
    },
    {
      method: 'GET',
      path: '/api/v1/users/:id',
      operationId: 'usersGet',
      cors: 'frontends',
      auth: { roles: ADMIN_ROLES },
      doc: { summary: 'Detalha um usuário (ADMIN, SUPER_ADMIN)', description: 'Sem CPF.', tags: ['Usuários (administração)'], parameters: [ID], responses: [{ status: 200, description: 'Usuário' }, { status: 404, description: 'Não encontrado' }, ...ADMIN] },
      handler: async (_req, ctx) => ({ body: ok(await getUser(deps, ctx.params.id ?? ''), 'Usuário') }),
    },
    {
      method: 'PATCH',
      path: '/api/v1/users/:id/status',
      operationId: 'usersSetStatus',
      cors: 'frontends',
      auth: { roles: ADMIN_ROLES },
      hasBody: true,
      doc: {
        summary: 'Suspende ou reativa um usuário',
        description: 'ADMIN gerencia INSTRUCTOR e STUDENT; SUPER_ADMIN gerencia qualquer um. Ninguém altera a si mesmo. Suspender encerra todas as sessões. Auditado.',
        tags: ['Usuários (administração)'],
        parameters: [ID],
        requestBody: { description: 'Nova situação', schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ACTIVE', 'SUSPENDED'] } } }, example: { status: 'SUSPENDED' } },
        responses: [{ status: 200, description: 'Usuário atualizado' }, { status: 404, description: 'Não encontrado' }, { status: 409, description: 'Transição não permitida' }, { status: 422, description: 'Dados inválidos' }, ...ADMIN],
      },
      handler: async (req, ctx) => ({ body: ok(await changeStatus(deps, P(ctx), ctx.params.id ?? '', req.body, req.ip), 'Situação atualizada') }),
    },
    {
      method: 'PATCH',
      path: '/api/v1/users/:id/role',
      operationId: 'usersSetRole',
      cors: 'frontends',
      auth: { roles: ['SUPER_ADMIN'] },
      hasBody: true,
      doc: {
        summary: 'Altera o papel de um usuário (somente SUPER_ADMIN)',
        description: 'Não é possível alterar o próprio papel nem remover o último SUPER_ADMIN. O papel vale na hora (é lido do banco a cada requisição). Auditado.',
        tags: ['Usuários (administração)'],
        parameters: [ID],
        requestBody: { description: 'Novo papel', schema: { type: 'object', required: ['role'], properties: { role: { type: 'string', enum: ['SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'STUDENT'] } } }, example: { role: 'INSTRUCTOR' } },
        responses: [{ status: 200, description: 'Usuário atualizado' }, { status: 404, description: 'Não encontrado' }, { status: 409, description: 'Operação não permitida' }, { status: 422, description: 'Dados inválidos' }, ...ADMIN],
      },
      handler: async (req, ctx) => ({ body: ok(await changeRole(deps, P(ctx), ctx.params.id ?? '', req.body, req.ip), 'Papel atualizado') }),
    },
  ];
}
