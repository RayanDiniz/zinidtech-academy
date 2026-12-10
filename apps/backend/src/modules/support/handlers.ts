import { ok } from '../../http/envelope.ts';
import type { ApiRequest, HandlerContext, Principal, Route } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import { CATEGORIES, LIMITS, STATUSES } from './schema.ts';
import * as svc from './service.ts';
import type { Actor, SupportDeps } from './service.ts';

const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: (ctx.principal as Principal).userId, ip: req.ip });
const AUTH = [{ status: 401, description: 'Não autenticado' }];
const STAFF = [...AUTH, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const id = { name: 'id', in: 'path' as const, description: 'UUID do pedido de suporte', required: true, schema: { type: 'string', format: 'uuid' } };
const q = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({ name, in: 'query' as const, description, required: false, schema });
const PAGE = [q('page', 'Página', { type: 'integer' }), q('pageSize', 'Itens por página', { type: 'integer' })];
const TAG = ['Suporte ao aluno'];
const TAG_ADMIN = ['Suporte (administração)'];
const MESSAGE = { type: 'string', minLength: LIMITS.bodyMin, maxLength: LIMITS.bodyMax };

export function supportRoutes(deps: SupportDeps): Route[] {
  const student = { cors: 'frontends' as const, auth: {} };
  const staff = { cors: 'frontends' as const, auth: { roles: ADMIN_ROLES } };
  const S = '/api/v1/support/tickets';
  const A = '/api/v1/admin/support/tickets';
  return [
    {
      ...student,
      method: 'POST',
      path: S,
      operationId: 'supportOpenTicket',
      rateLimit: 'support',
      hasBody: true,
      doc: {
        summary: 'Abre um pedido de suporte',
        description: `O aluno escolhe o assunto e escreve a mensagem. Cada aluno pode ter até ${LIMITS.maxOpenPerUser} pedidos em aberto. A equipe é avisada por e-mail quando o envio está configurado; o pedido é gravado de qualquer forma.`,
        tags: TAG,
        requestBody: {
          description: 'Assunto e mensagem',
          schema: {
            type: 'object',
            required: ['category', 'subject', 'message'],
            properties: { category: { type: 'string', enum: [...CATEGORIES] }, subject: { type: 'string', minLength: LIMITS.subjectMin, maxLength: LIMITS.subjectMax }, message: MESSAGE },
          },
          example: { category: 'PAYMENT_ACCESS', subject: 'Paguei e o curso não liberou', message: 'Paguei o pedido ontem e ainda não consigo acessar.' },
        },
        responses: [{ status: 201, description: 'Pedido aberto (com a primeira mensagem)' }, { status: 409, description: 'Já há pedidos demais em aberto' }, { status: 429, description: 'Limite de tentativas excedido' }, ...BODY, ...AUTH],
      },
      handler: async (r, c) => ({ status: 201, body: ok(await svc.openTicket(deps, actor(r, c), r.body), 'Pedido de suporte recebido.') }),
    },
    {
      ...student,
      method: 'GET',
      path: S,
      operationId: 'supportListMine',
      doc: { summary: 'Meus pedidos de suporte', description: 'Mais recentes primeiro. Só os do próprio aluno.', tags: TAG, parameters: PAGE, responses: [{ status: 200, description: 'Lista (meta com paginação)' }, ...AUTH] },
      handler: async (r, c) => {
        const x = await svc.listMine(deps, actor(r, c), r.query);
        return { body: ok(x.items, 'Meus pedidos de suporte', x.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      ...student,
      method: 'GET',
      path: `${S}/:id`,
      operationId: 'supportGetMine',
      doc: { summary: 'Um pedido meu, com a conversa', tags: TAG, parameters: [id], responses: [{ status: 200, description: 'Pedido e mensagens' }, { status: 404, description: 'Não existe ou é de outro aluno' }, ...AUTH] },
      handler: async (r, c) => ({ body: ok(await svc.getMine(deps, actor(r, c), c.params.id ?? ''), 'Pedido de suporte') }),
    },
    {
      ...student,
      method: 'POST',
      path: `${S}/:id/messages`,
      operationId: 'supportReplyMine',
      rateLimit: 'support',
      hasBody: true,
      doc: {
        summary: 'Responde no meu pedido',
        description: 'Se a equipe já tinha respondido, o pedido volta a ficar em aberto. Pedido encerrado não recebe mensagem.',
        tags: TAG,
        parameters: [id],
        requestBody: { description: 'Mensagem', schema: { type: 'object', required: ['message'], properties: { message: MESSAGE } } },
        responses: [{ status: 200, description: 'Pedido atualizado' }, { status: 404, description: 'Não existe ou é de outro aluno' }, { status: 409, description: 'Pedido encerrado' }, { status: 429, description: 'Limite de tentativas excedido' }, ...BODY, ...AUTH],
      },
      handler: async (r, c) => ({ body: ok(await svc.replyMine(deps, actor(r, c), c.params.id ?? '', r.body), 'Mensagem enviada.') }),
    },
    {
      ...staff,
      method: 'GET',
      path: A,
      operationId: 'adminSupportList',
      doc: {
        summary: 'Pedidos de suporte (equipe)',
        description: 'Os mais recentes primeiro, com nome e e-mail do aluno.',
        tags: TAG_ADMIN,
        parameters: [q('status', 'OPEN, ANSWERED ou CLOSED', { type: 'string', enum: [...STATUSES] }), q('category', 'Assunto', { type: 'string', enum: [...CATEGORIES] }), ...PAGE],
        responses: [{ status: 200, description: 'Lista (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }, ...STAFF],
      },
      handler: async (r) => {
        const x = await svc.listAll(deps, r.query);
        return { body: ok(x.items, 'Pedidos de suporte', x.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      ...staff,
      method: 'GET',
      path: `${A}/:id`,
      operationId: 'adminSupportGet',
      doc: { summary: 'Um pedido de suporte com a conversa (equipe)', tags: TAG_ADMIN, parameters: [id], responses: [{ status: 200, description: 'Pedido e mensagens' }, { status: 404, description: 'Não encontrado' }, ...STAFF] },
      handler: async (_r, c) => ({ body: ok(await svc.getAny(deps, c.params.id ?? ''), 'Pedido de suporte') }),
    },
    {
      ...staff,
      method: 'POST',
      path: `${A}/:id/messages`,
      operationId: 'adminSupportReply',
      hasBody: true,
      doc: {
        summary: 'Responde ao aluno',
        description: 'O pedido passa a ANSWERED. Registrado na auditoria.',
        tags: TAG_ADMIN,
        parameters: [id],
        requestBody: { description: 'Resposta', schema: { type: 'object', required: ['message'], properties: { message: MESSAGE } } },
        responses: [{ status: 200, description: 'Pedido atualizado' }, { status: 404, description: 'Não encontrado' }, { status: 409, description: 'Pedido encerrado' }, ...BODY, ...STAFF],
      },
      handler: async (r, c) => ({ body: ok(await svc.replyStaff(deps, actor(r, c), c.params.id ?? '', r.body), 'Resposta enviada.') }),
    },
    {
      ...staff,
      method: 'PATCH',
      path: `${A}/:id`,
      operationId: 'adminSupportSetStatus',
      hasBody: true,
      doc: {
        summary: 'Encerra ou reabre um pedido',
        tags: TAG_ADMIN,
        parameters: [id],
        requestBody: { description: 'Novo status', schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['OPEN', 'CLOSED'] } } } },
        responses: [{ status: 200, description: 'Pedido atualizado' }, { status: 404, description: 'Não encontrado' }, ...BODY, ...STAFF],
      },
      handler: async (r, c) => ({ body: ok(await svc.changeStatus(deps, actor(r, c), c.params.id ?? '', r.body), 'Status atualizado.') }),
    },
  ];
}
