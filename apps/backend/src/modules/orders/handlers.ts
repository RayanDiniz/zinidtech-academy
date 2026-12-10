import { ok } from '../../http/envelope.ts';
import type { ApiRequest, HandlerContext, Principal, Route } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import * as svc from './service.ts';
import type { Actor, OrdersDeps } from './service.ts';

const P = (c: { principal?: Principal }): Principal => c.principal as Principal;
const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: P(ctx).userId, ip: req.ip });
const AUTH = [{ status: 401, description: 'Não autenticado' }];
const ADMIN_COMMON = [...AUTH, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const ORDER = { name: 'id', in: 'path' as const, description: 'UUID do pedido', required: true, schema: { type: 'string', format: 'uuid' } };
const q = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({ name, in: 'query' as const, description, required: false, schema });
const PAGING = [q('page', 'Página', { type: 'integer' }), q('pageSize', 'Itens por página', { type: 'integer' })];
const NF = { status: 404, description: 'Pedido inexistente ou de outra pessoa' };

export function orderRoutes(deps: OrdersDeps): Route[] {
  const base = { cors: 'frontends' as const, auth: {} };
  const tags = ['Pedidos e pagamentos'];
  return [
    {
      ...base, method: 'POST', path: '/api/v1/me/orders', operationId: 'ordersCreate', hasBody: true,
      doc: {
        summary: 'Cria um pedido de curso(s)',
        description: 'O cliente informa só **quais cursos**; o valor é calculado no servidor (preço e promoção vigentes) e fixado no pedido. O pedido fica pendente até o pagamento e vence (padrão 48 h). Pedido de valor zero já nasce pago e matriculado. Acesso só é liberado depois da confirmação do pagamento pelo gateway.',
        tags,
        requestBody: { description: 'Cursos do pedido (1 a 10)', schema: { type: 'object', required: ['courseIds'], properties: { courseIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1, maxItems: 10 } } }, example: { courseIds: ['<uuid do curso>'] } },
        responses: [{ status: 201, description: 'Pedido criado' }, { status: 403, description: 'E-mail ainda não confirmado' }, { status: 409, description: 'Já tem acesso, ou já há pedido pendente do curso (details.orderId)' }, ...BODY, ...AUTH],
      },
      handler: async (r, c) => ({ status: 201, body: ok(await svc.createOrder(deps, P(c), r.body), 'Pedido criado') }),
    },
    {
      ...base, method: 'GET', path: '/api/v1/me/orders', operationId: 'ordersList',
      doc: { summary: 'Meus pedidos', tags, parameters: PAGING, responses: [{ status: 200, description: 'Pedidos (meta com paginação)' }, ...AUTH] },
      handler: async (r, c) => {
        const x = await svc.listMyOrders(deps, P(c), r.query);
        return { body: ok(x.items, 'Pedidos', x.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      ...base, method: 'GET', path: '/api/v1/me/orders/:id', operationId: 'ordersGet',
      doc: { summary: 'Detalhe de um pedido meu, com as instruções do pagamento pendente', tags, parameters: [ORDER], responses: [{ status: 200, description: 'Pedido' }, NF, ...AUTH] },
      handler: async (_r, c) => ({ body: ok(await svc.getMyOrder(deps, P(c), c.params.id ?? ''), 'Pedido') }),
    },
    {
      ...base, method: 'POST', path: '/api/v1/me/orders/:id/payments', operationId: 'ordersPay', hasBody: true,
      doc: {
        summary: 'Gera o pagamento do pedido (PIX, boleto ou cartão, conforme o gateway)',
        description: 'Devolve o pedido com as instruções do pagamento. Repetir a chamada com um pagamento pendente devolve o mesmo (200). Só PIX é atendido (adaptador do Banco Inter); sem gateway configurado para o método, responde 503. O acesso só é liberado quando o gateway confirma o pagamento; nunca por este endpoint.',
        tags,
        parameters: [ORDER],
        requestBody: { description: 'Meio de pagamento', schema: { type: 'object', required: ['method'], properties: { method: { type: 'string', enum: ['PIX', 'BOLETO', 'CREDIT_CARD'] } } }, example: { method: 'PIX' } },
        responses: [{ status: 201, description: 'Pagamento criado' }, { status: 200, description: 'Já havia pagamento pendente' }, NF, { status: 409, description: 'O pedido não está esperando pagamento' }, { status: 502, description: 'O gateway não gerou a cobrança' }, { status: 503, description: 'Meio de pagamento indisponível (nenhum gateway configurado para ele)' }, ...BODY, ...AUTH],
      },
      handler: async (r, c) => {
        const x = await svc.createPayment(deps, P(c), c.params.id ?? '', r.body);
        return { status: x.created ? 201 : 200, body: ok(x.order, x.created ? 'Pagamento gerado' : 'Pagamento pendente existente') };
      },
    },
    {
      ...base, method: 'POST', path: '/api/v1/me/orders/:id/cancel', operationId: 'ordersCancel',
      doc: { summary: 'Cancela um pedido que ainda espera pagamento', tags, parameters: [ORDER], responses: [{ status: 200, description: 'Cancelado' }, NF, { status: 409, description: 'O pedido não está pendente' }, ...AUTH] },
      handler: async (_r, c) => (await svc.cancelMyOrder(deps, P(c), c.params.id ?? ''), { body: ok(null, 'Pedido cancelado') }),
    },
  ];
}

export function paymentWebhookRoutes(deps: OrdersDeps): Route[] {
  return [
    {
      method: 'POST',
      path: '/api/v1/webhooks/payments/:provider',
      operationId: 'paymentsWebhook',
      cors: 'none',
      hasBody: true,
      doc: {
        summary: 'Notificação de pagamento enviada pelo gateway',
        description:
          'Não é chamada por navegadores. A autenticidade é conferida pelo adaptador do gateway; notificação sem autenticidade é recusada (401) e **não** é gravada. ' +
          'O corpo **não decide nada**: o estado do pagamento é consultado diretamente no gateway, e só essa consulta confirma o pagamento e libera a matrícula. ' +
          'Idempotente por provedor + id do evento. No Mercado Pago a autenticidade é a assinatura HMAC do cabeçalho `x-signature` (segredo do painel da aplicação). No Inter é um segredo na URL (`?token=`), pois o Inter não assina as notificações. Provedor sem gateway configurado responde 404.',
        tags: ['Pedidos e pagamentos'],
        parameters: [{ name: 'provider', in: 'path', description: 'Provedor (ex.: mercado_pago, inter)', required: true, schema: { type: 'string' } }],
        responses: [{ status: 200, description: 'Recebida (processada, ignorada ou repetida)' }, { status: 401, description: 'Autenticidade não comprovada' }, { status: 404, description: 'Provedor não configurado' }, { status: 502, description: 'Não foi possível consultar o gateway; o gateway deve reenviar' }],
      },
      handler: async (r, c) => ({ body: ok(await svc.receiveWebhook(deps, c.params.provider ?? '', { headers: r.headers, query: r.query, rawBody: r.rawBody ?? '', body: r.body }), 'Notificação recebida') }),
    },
  ];
}

export function adminOrderRoutes(deps: OrdersDeps): Route[] {
  const base = { cors: 'frontends' as const, auth: { roles: ADMIN_ROLES } };
  const tags = ['Pedidos (administração)'];
  return [
    {
      ...base, method: 'GET', path: '/api/v1/admin/orders', operationId: 'adminListOrders',
      doc: { summary: 'Lista pedidos', tags, parameters: [q('status', 'PENDING, PAID, CANCELLED, REFUNDED ou EXPIRED'), q('userId', 'UUID do comprador', { type: 'string', format: 'uuid' }), ...PAGING], responses: [{ status: 200, description: 'Pedidos (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }, ...ADMIN_COMMON] },
      handler: async (r) => {
        const x = await svc.listAdminOrders(deps, r.query);
        return { body: ok(x.items, 'Pedidos', x.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      ...base, method: 'GET', path: '/api/v1/admin/orders/:id', operationId: 'adminGetOrder',
      doc: { summary: 'Detalha um pedido, com pagamentos e ids do gateway', tags, parameters: [ORDER], responses: [{ status: 200, description: 'Pedido' }, { status: 404, description: 'Pedido não encontrado' }, ...ADMIN_COMMON] },
      handler: async (_r, c) => ({ body: ok(await svc.getAdminOrder(deps, c.params.id ?? ''), 'Pedido') }),
    },
    {
      ...base, method: 'POST', path: '/api/v1/admin/orders/:id/cancel', operationId: 'adminCancelOrder',
      doc: { summary: 'Cancela um pedido pendente', tags, parameters: [ORDER], responses: [{ status: 200, description: 'Cancelado' }, { status: 404, description: 'Pedido não encontrado' }, { status: 409, description: 'O pedido não está pendente' }, ...ADMIN_COMMON] },
      handler: async (r, c) => (await svc.adminCancelOrder(deps, actor(r, c), c.params.id ?? ''), { body: ok(null, 'Pedido cancelado') }),
    },
    {
      ...base, method: 'POST', path: '/api/v1/admin/orders/:id/refund', operationId: 'adminRefundOrder', hasBody: true,
      doc: {
        summary: 'Reembolsa integralmente um pedido pago',
        description: 'Devolve o dinheiro no gateway e só então marca o pedido como reembolsado e cancela as matrículas dele. Se o gateway recusar, nada muda. Reembolso parcial não existe. Auditado. A política de reembolso (prazos, direito de arrependimento) é decisão do negócio e **não** é aplicada automaticamente.',
        tags,
        parameters: [ORDER],
        requestBody: { description: 'Motivo (opcional, vai para a auditoria)', schema: { type: 'object', properties: { reason: { type: 'string', minLength: 3, maxLength: 200 } } }, example: { reason: 'Pedido do aluno dentro de 7 dias' } },
        responses: [{ status: 200, description: 'Reembolsado' }, { status: 404, description: 'Pedido não encontrado' }, { status: 409, description: 'O pedido não está pago' }, { status: 502, description: 'O gateway não concluiu o reembolso (nada foi alterado)' }, { status: 503, description: 'Gateway do pagamento indisponível' }, ...BODY, ...ADMIN_COMMON],
      },
      handler: async (r, c) => (await svc.adminRefundOrder(deps, actor(r, c), c.params.id ?? '', r.body), { body: ok(null, 'Pedido reembolsado') }),
    },
  ];
}
