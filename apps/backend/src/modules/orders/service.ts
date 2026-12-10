import { AppError, conflict, forbidden, notFound, unavailable, validationError } from '../../http/errors.ts';
import { paginationMeta, parsePagination } from '../../http/pagination.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type {
  VerifiedWebhook,
  WebhookInput,
  ApplyPaymentOutcome, AuditLog, CatalogRepository, GatewayRegistry, OrderRecord, OrderRepository, OrderStatus, PaymentGateway, PaymentMethod,
} from '../../ports.ts';
import { effectivePrice } from '../catalog/pricing.ts';
import { adminOrder, studentOrder } from './dto.ts';
import { createOrderSchema, ORDER_STATUSES, payOrderSchema, refundSchema } from './schema.ts';

export interface OrdersDeps {
  orders: OrderRepository;
  catalog: CatalogRepository;
  gateways: GatewayRegistry;
  cpf: { decrypt(stored: string): string };
  audit: AuditLog;
  log: Logger;
  now: () => Date;
  orderTtlHours: number;
}
export interface Buyer {
  userId: string;
}
export interface Actor {
  userId: string;
  ip?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const badGateway = (message: string): AppError => new AppError(502, 'SERVICE_UNAVAILABLE', message);

async function audit(deps: OrdersDeps, actorUserId: string | null, ip: string | null, action: string, entityId: string, metadata?: Record<string, string | number | boolean | null>): Promise<void> {
  try {
    await deps.audit.record({ actorUserId, action, entityType: 'order', entityId, ...(metadata ? { metadata } : {}), ip });
  } catch (err) {
    deps.log.error('audit.failed', { action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

async function loadOwn(deps: OrdersDeps, who: Buyer, id: string): Promise<OrderRecord> {
  const order = UUID.test(id) ? await deps.orders.findOrder(id) : null;
  // Pedido de outra pessoa é indistinguível de pedido inexistente.
  if (order === null || order.userId !== who.userId) throw notFound('Pedido não encontrado.');
  return order;
}

// --- Aluno -------------------------------------------------------------------

export async function createOrder(deps: OrdersDeps, who: Buyer, body: unknown) {
  const { courseIds } = validate(createOrderSchema, body);
  const now = deps.now();
  const items: { courseId: string; title: string; priceCents: number }[] = [];
  for (const id of courseIds) {
    const found = await deps.catalog.findCourseById(id);
    // O preço vem SEMPRE do servidor, pela mesma função da vitrine; o cliente só diz quais cursos quer.
    if (found === null || found.course.status !== 'PUBLISHED') throw validationError({ courseIds: 'Um dos cursos não está disponível para compra.' });
    items.push({ courseId: id, title: found.course.title, priceCents: effectivePrice(found.course, now).amountCents });
  }
  const r = await deps.orders.createOrder({ userId: who.userId, items, now, expiresAt: new Date(now.getTime() + deps.orderTtlHours * 3_600_000) });
  switch (r.kind) {
    case 'no_user':
      throw forbidden('Confirme seu e-mail antes de comprar.');
    case 'invalid':
      throw validationError({ courseIds: 'Pedido inválido.' });
    case 'unavailable':
      throw validationError({ courseIds: 'Um dos cursos não está disponível para compra.' });
    case 'already_enrolled':
      throw conflict('Você já tem acesso a um dos cursos do pedido.');
    case 'pending_exists':
      throw new AppError(409, 'CONFLICT', 'Você já tem um pedido pendente para um dos cursos. Pague ou cancele esse pedido.', { details: { orderId: r.orderId } });
    default: {
      const order = await deps.orders.findOrder(r.orderId);
      if (order === null) throw notFound('Pedido não encontrado.');
      await audit(deps, who.userId, null, r.kind === 'paid_free' ? 'orders.order_free_enrolled' : 'orders.order_created', order.id, { totalCents: order.totalCents, items: order.items.length });
      return studentOrder(order);
    }
  }
}

export async function listMyOrders(deps: OrdersDeps, who: Buyer, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query);
  await deps.orders.expireStale(who.userId, deps.now());
  const r = await deps.orders.listOrders({ userId: who.userId }, p);
  return { items: r.items.map(studentOrder), meta: paginationMeta(p, r.total) };
}

export async function getMyOrder(deps: OrdersDeps, who: Buyer, id: string) {
  await deps.orders.expireStale(who.userId, deps.now());
  return studentOrder(await loadOwn(deps, who, id));
}

/** Tenta cancelar a cobrança no gateway sem travar o fluxo: o pedido já foi cancelado/vencido aqui. */
async function cancelAtGateway(deps: OrdersDeps, order: OrderRecord): Promise<void> {
  for (const p of order.payments.filter((x) => x.status === 'PENDING')) {
    const gw = deps.gateways.byProvider(p.provider);
    if (gw === undefined) continue;
    try {
      await gw.cancelCharge(p.providerPaymentId);
    } catch (err) {
      deps.log.error('orders.gateway_cancel_failed', { orderId: order.id, provider: p.provider, error: err instanceof Error ? err.name : 'desconhecido' });
    }
  }
}

export async function cancelMyOrder(deps: OrdersDeps, who: Buyer, id: string) {
  const order = await loadOwn(deps, who, id);
  const r = await deps.orders.cancelOrder(order.id, who.userId, deps.now());
  if (r === 'not_found') throw notFound('Pedido não encontrado.');
  if (r === 'not_pending') throw conflict('Só é possível cancelar um pedido que ainda espera pagamento.');
  await cancelAtGateway(deps, order);
  await audit(deps, who.userId, null, 'orders.order_cancelled', order.id);
}

/** Cria (ou devolve) o pagamento pendente do pedido, no gateway que atende o meio escolhido. */
export async function createPayment(deps: OrdersDeps, who: Buyer, id: string, body: unknown) {
  const { method } = validate(payOrderSchema, body);
  await deps.orders.expireStale(who.userId, deps.now());
  const order = await loadOwn(deps, who, id);
  if (order.status !== 'PENDING') throw conflict('Este pedido não está esperando pagamento.');
  const existing = order.payments.find((p) => p.status === 'PENDING');
  if (existing !== undefined) return { created: false, order: studentOrder(order) };

  const gateway: PaymentGateway | undefined = deps.gateways.forMethod(method as PaymentMethod);
  if (gateway === undefined) throw unavailable('Esta forma de pagamento não está disponível no momento.');
  const payer = await deps.orders.findPayer(who.userId);
  if (payer === null) throw notFound('Pedido não encontrado.');
  let cpf: string | null = null;
  if (payer.cpfEncrypted !== null) {
    try {
      cpf = deps.cpf.decrypt(payer.cpfEncrypted);
    } catch {
      deps.log.error('orders.cpf_decrypt_failed', { userId: who.userId });
    }
  }
  const now = deps.now();
  const expiresAt = order.expiresAt ?? new Date(now.getTime() + deps.orderTtlHours * 3_600_000);
  let charge;
  try {
    charge = await gateway.createCharge({
      orderId: order.id,
      amountCents: order.totalCents,
      method,
      payer: { name: payer.name, email: payer.email, cpf },
      description: `ZinidTech Academy - pedido ${order.id.slice(0, 8)}`,
      expiresAt,
      // Uma chave por pedido, meio e tentativa: repetir a chamada não cria outra cobrança.
      idempotencyKey: `${order.id}:${method}:${order.payments.length + 1}`,
    });
  } catch (err) {
    deps.log.error('orders.gateway_charge_failed', { orderId: order.id, provider: gateway.provider, error: err instanceof Error ? err.name : 'desconhecido' });
    throw badGateway('Não foi possível gerar a cobrança agora. Tente novamente em instantes.');
  }
  const r = await deps.orders.registerPayment({
    orderId: order.id, userId: who.userId, provider: gateway.provider, providerPaymentId: charge.providerPaymentId, method, amountCents: order.totalCents,
    data: charge.instructions, expiresAt: charge.expiresAt ?? expiresAt, now,
  });
  if (r.kind !== 'created') {
    // A cobrança nova ficou órfã no gateway: tenta cancelar.
    try {
      await gateway.cancelCharge(charge.providerPaymentId);
    } catch (err) {
      deps.log.error('orders.orphan_charge_cancel_failed', { orderId: order.id, provider: gateway.provider, error: err instanceof Error ? err.name : 'desconhecido' });
    }
    if (r.kind === 'pending_exists') {
      const fresh = await loadOwn(deps, who, id);
      return { created: false, order: studentOrder(fresh) };
    }
    if (r.kind === 'no_order') throw notFound('Pedido não encontrado.');
    throw conflict('Este pedido não pode mais ser pago.');
  }
  await audit(deps, who.userId, null, 'orders.payment_created', order.id, { method, provider: gateway.provider });
  return { created: true, order: studentOrder(await loadOwn(deps, who, id)) };
}

// --- Webhook -----------------------------------------------------------------

const PROCESSED: readonly ApplyPaymentOutcome[] = ['applied', 'unchanged'];

/**
 * Notificação do gateway. O corpo da notificação NÃO decide nada: depois de conferir a autenticidade, o estado do
 * pagamento é consultado diretamente no gateway, e é essa consulta que confirma (ou não) o pagamento.
 * Eventos repetidos são idempotentes (provedor + id do evento).
 */
export async function receiveWebhook(deps: OrdersDeps, provider: string, input: WebhookInput) {
  const gateway = deps.gateways.byProvider(provider.toUpperCase());
  if (gateway === undefined) throw notFound('Provedor não encontrado.');
  let events: VerifiedWebhook[] | null;
  try {
    events = gateway.verifyWebhook(input);
  } catch {
    events = null;
  }
  // Notificação sem autenticidade comprovada é recusada e NÃO é gravada (evita lotar o banco com lixo).
  if (events === null) {
    deps.log.warn('payments.webhook_rejected', { provider: gateway.provider });
    throw new AppError(401, 'UNAUTHORIZED', 'Notificação não autenticada.');
  }
  let duplicates = 0;
  // Um evento com erro de consulta interrompe: o gateway reenvia a notificação inteira, e os já processados são idempotentes.
  for (const event of events) if (await processWebhookEvent(deps, gateway, event)) duplicates++;
  return { received: true, duplicate: events.length > 0 && duplicates === events.length };
}

/** Devolve true quando o evento já havia sido tratado antes. */
async function processWebhookEvent(deps: OrdersDeps, gateway: PaymentGateway, event: VerifiedWebhook): Promise<boolean> {
  const now = deps.now();
  const rec = await deps.orders.recordWebhook({ provider: gateway.provider, eventId: event.eventId, type: event.type, payload: event.payload });
  if (rec === 'done') return true;

  const finish = (status: 'PROCESSED' | 'IGNORED' | 'FAILED', error: string | null) =>
    deps.orders.finishWebhook({ provider: gateway.provider, eventId: event.eventId, status, error, providerPaymentId: event.providerPaymentId, now: deps.now() });

  if (event.providerPaymentId === null) {
    await finish('IGNORED', 'sem_pagamento');
    return false;
  }
  let state;
  try {
    state = await gateway.fetchPayment(event.providerPaymentId);
  } catch (err) {
    // O evento fica como recebido: a próxima entrega do gateway reprocessa.
    deps.log.error('payments.webhook_fetch_failed', { provider: gateway.provider, error: err instanceof Error ? err.name : 'desconhecido' });
    throw badGateway('Não foi possível consultar o pagamento agora.');
  }
  if (state.status === 'PENDING') {
    await finish('IGNORED', 'ainda_pendente');
    return false;
  }
  const outcome = await deps.orders.applyPayment({
    provider: gateway.provider, providerPaymentId: event.providerPaymentId, status: state.status, amountCents: state.amountCents, paidAt: state.paidAt, now,
  });
  if (PROCESSED.includes(outcome)) {
    await finish('PROCESSED', null);
    if (outcome === 'applied') deps.log.info('payments.applied', { provider: gateway.provider, status: state.status });
  } else if (outcome === 'unknown_payment') {
    await finish('IGNORED', 'pagamento_desconhecido');
  } else {
    // Valor diferente, pagamento duplicado ou pedido já cancelado: exige olhar humano; responder 200 evita reenvios infinitos.
    await finish('FAILED', outcome);
    deps.log.error('payments.needs_review', { provider: gateway.provider, outcome });
  }
  return false;
}

// --- Administração ------------------------------------------------------------

export async function listAdminOrders(deps: OrdersDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query);
  const errors: Record<string, string> = {};
  const status = one(query.status);
  const userId = one(query.userId);
  if (status && !(ORDER_STATUSES as readonly string[]).includes(status)) errors.status = 'Situação inválida.';
  if (userId && !UUID.test(userId)) errors.userId = 'Identificador inválido.';
  if (Object.keys(errors).length > 0) throw validationError(errors);
  const r = await deps.orders.listOrders({ ...(userId ? { userId } : {}), ...(status ? { status: status as OrderStatus } : {}) }, p);
  return { items: r.items.map(adminOrder), meta: paginationMeta(p, r.total) };
}

export async function getAdminOrder(deps: OrdersDeps, id: string) {
  const order = UUID.test(id) ? await deps.orders.findOrder(id) : null;
  if (order === null) throw notFound('Pedido não encontrado.');
  return adminOrder(order);
}

export async function adminCancelOrder(deps: OrdersDeps, actor: Actor, id: string) {
  const order = UUID.test(id) ? await deps.orders.findOrder(id) : null;
  if (order === null) throw notFound('Pedido não encontrado.');
  const r = await deps.orders.cancelOrder(order.id, null, deps.now());
  if (r === 'not_found') throw notFound('Pedido não encontrado.');
  if (r === 'not_pending') throw conflict('Só é possível cancelar um pedido que ainda espera pagamento.');
  await cancelAtGateway(deps, order);
  await audit(deps, actor.userId, actor.ip ?? null, 'orders.order_cancelled_by_admin', order.id);
}

/**
 * Reembolso total de um pedido pago, iniciado pela administração. O dinheiro é devolvido no gateway ANTES de o banco
 * marcar o pedido (se o gateway recusar, nada muda). Reembolso parcial não existe: não há tabela para isso.
 */
export async function adminRefundOrder(deps: OrdersDeps, actor: Actor, id: string, body: unknown) {
  const { reason } = validate(refundSchema, body ?? {});
  const order = UUID.test(id) ? await deps.orders.findOrder(id) : null;
  if (order === null) throw notFound('Pedido não encontrado.');
  if (order.status !== 'PAID') throw conflict('Só é possível reembolsar um pedido pago.');
  const confirmed = order.payments.find((p) => p.status === 'CONFIRMED');
  if (confirmed !== undefined) {
    const gateway = deps.gateways.byProvider(confirmed.provider);
    if (gateway === undefined) throw unavailable('O gateway deste pagamento não está disponível para reembolso.');
    try {
      await gateway.refund(confirmed.providerPaymentId, confirmed.amountCents);
    } catch (err) {
      deps.log.error('orders.gateway_refund_failed', { orderId: order.id, provider: confirmed.provider, error: err instanceof Error ? err.name : 'desconhecido' });
      throw badGateway('O gateway não concluiu o reembolso. Nada foi alterado.');
    }
  }
  const r = await deps.orders.refundOrder(order.id, deps.now());
  if (r !== 'ok') {
    deps.log.error('orders.refund_inconsistent', { orderId: order.id, result: r });
    throw conflict('O reembolso foi feito no gateway, mas o pedido não pôde ser atualizado. Verifique o pedido.');
  }
  await audit(deps, actor.userId, actor.ip ?? null, 'orders.order_refunded', order.id, { amountCents: confirmed?.amountCents ?? 0, reason: reason ?? null });
}
