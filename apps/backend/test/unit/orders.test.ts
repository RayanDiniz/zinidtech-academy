import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { API, data, errs, PASS, req, setup, who } from '../helpers/api.ts';

/** Avançar o relógio expira o token de acesso (15 min): entra de novo. */
async function login(h: Parameters<typeof req>[0], email: string): Promise<string> {
  return data(await req(h, 'POST', '/auth/login', { email, password: PASS })).accessToken;
}

async function shop(over: { price?: number } = {}) {
  const s = await setup();
  const c = await s.course(over.price === undefined ? {} : { priceCents: over.price });
  const m = await s.mod(c.id);
  await s.lesson(m);
  await s.publish(c.id);
  const { h, S, A } = s;
  const order = async (token = S, ids = [c.id]) => req(h, 'POST', '/me/orders', { courseIds: ids }, token);
  const pay = (id: string, method = 'PIX', token = S) => req(h, 'POST', `/me/orders/${id}/payments`, { method }, token);
  const hook = (eventId: string, paymentId: string | null, signature: string | null = h.gateway.secret) => {
    const w = h.gateway.webhook(eventId, paymentId, 'PAYMENT', signature);
    return h.call('POST', `${API}/webhooks/payments/inter`, { headers: { 'content-type': 'application/json', ...w.headers }, body: w.body, rawBody: JSON.stringify(w.body) });
  };
  /** Pedido + pagamento PIX gerado. */
  const pending = async () => {
    const o = await order();
    assert.equal(o.status, 201, JSON.stringify(o.body));
    const id = data(o).id as string;
    const p = await pay(id);
    assert.equal(p.status, 201, JSON.stringify(p.body));
    return { id, gw: h.gateway.lastId() };
  };
  const enrollments = () => h.store.enrollments.filter((e) => e.userId === s.student.id);
  return { ...s, c, order, pay, hook, pending, enrollments };
}

describe('Pedidos: criação', () => {
  it('o valor vem do servidor, nunca do cliente', async () => {
    const t = await shop({ price: 19900 });
    const r = await req(t.h, 'POST', '/me/orders', { courseIds: [t.c.id], totalCents: 1 }, t.S);
    assert.equal(r.status, 422);
    const ok = await t.order();
    assert.equal(ok.status, 201);
    assert.equal(data(ok).totalCents, 19900);
    assert.equal(data(ok).status, 'PENDING');
    assert.equal(t.enrollments().length, 0, 'criar pedido não libera acesso');
  });
  it('exige login e valida o corpo', async () => {
    const t = await shop();
    assert.equal((await req(t.h, 'POST', '/me/orders', { courseIds: [t.c.id] })).status, 401);
    assert.equal((await t.order(t.S, [])).status, 422);
    assert.equal((await t.order(t.S, [t.c.id, t.c.id])).status, 422);
    assert.equal((await t.order(t.S, ['nao-e-uuid'])).status, 422);
  });
  it('curso inexistente ou em rascunho não pode ser comprado', async () => {
    const t = await shop();
    const draft = await t.course({ title: 'Rascunho' });
    assert.equal((await t.order(t.S, [draft.id])).status, 422);
    assert.equal((await t.order(t.S, ['00000000-0000-4000-8000-000000000000'])).status, 422);
  });
  it('curso gratuito matricula na hora, sem gateway', async () => {
    const t = await shop({ price: 0 });
    const r = await t.order();
    assert.equal(r.status, 201);
    assert.equal(data(r).status, 'PAID');
    assert.equal(t.enrollments().filter((e) => e.status === 'ACTIVE').length, 1);
  });
  it('segundo pedido pendente do mesmo curso: 409 com o id do existente', async () => {
    const t = await shop();
    const first = data(await t.order()).id;
    const r = await t.order();
    assert.equal(r.status, 409);
    assert.equal(errs(r).orderId, first);
  });
  it('quem já tem o curso não compra de novo', async () => {
    const t = await shop();
    t.h.store.enroll(t.student.id, t.c.id);
    assert.equal((await t.order()).status, 409);
  });
  it('um aluno não vê nem cancela pedido de outro', async () => {
    const t = await shop();
    const id = data(await t.order()).id;
    const other = await who(t.h, 'STUDENT', 'outro@exemplo.com.br');
    assert.equal((await req(t.h, 'GET', `/me/orders/${id}`, undefined, other.token)).status, 404);
    assert.equal((await req(t.h, 'POST', `/me/orders/${id}/cancel`, undefined, other.token)).status, 404);
    assert.equal((await req(t.h, 'POST', `/me/orders/${id}/payments`, { method: 'PIX' }, other.token)).status, 404);
    assert.deepEqual(data(await req(t.h, 'GET', '/me/orders', undefined, other.token)), []);
  });
  it('pedido pendente vence depois do prazo e libera nova compra', async () => {
    const t = await shop();
    const id = data(await t.order()).id;
    t.h.clock.t += 49 * 3_600_000;
    const S = await login(t.h, 'aluno@exemplo.com.br');
    assert.equal((await t.order(S)).status, 201, 'novo pedido após o vencimento');
    assert.equal(data(await req(t.h, 'GET', `/me/orders/${id}`, undefined, S)).status, 'EXPIRED');
  });
});

describe('Pedidos: pagamento e webhook', () => {
  it('sem gateway configurado, gerar pagamento responde 503 e webhook 404', async () => {
    const { harness } = await import('../helpers/fakes.ts');
    const h = harness({ gateway: false });
    const cat = h.store.seedCategory();
    const admin = await who(h, 'ADMIN', 'a@exemplo.com.br');
    const stu = await who(h, 'STUDENT', 's@exemplo.com.br');
    const c = data(await req(h, 'POST', '/admin/courses', { title: 'Curso X', shortDescription: 'Descrição.', categoryId: cat.id, workloadHours: 5, priceCents: 5000 }, admin.token));
    const m = data(await req(h, 'POST', `/admin/courses/${c.id}/modules`, { title: 'Módulo 1' }, admin.token)).id;
    await req(h, 'POST', `/admin/modules/${m}/lessons`, { title: 'Aula 1', type: 'TEXT', content: 'Conteúdo', durationSeconds: 60, status: 'PUBLISHED' }, admin.token);
    assert.equal((await req(h, 'POST', `/admin/courses/${c.id}/publish`, undefined, admin.token)).status, 200);
    const o = data(await req(h, 'POST', '/me/orders', { courseIds: [c.id] }, stu.token));
    assert.equal((await req(h, 'POST', `/me/orders/${o.id}/payments`, { method: 'PIX' }, stu.token)).status, 503);
    assert.equal((await h.call('POST', `${API}/webhooks/payments/inter`, { headers: { 'content-type': 'application/json' }, body: {}, rawBody: '{}' })).status, 404);
    assert.equal(h.store.enrollments.length, 0);
  });
  it('gera o PIX, guarda só o necessário e não expõe ids do gateway ao aluno', async () => {
    const t = await shop();
    const id = data(await t.order()).id;
    const r = await t.pay(id);
    assert.equal(r.status, 201);
    const body = JSON.stringify(r.body);
    assert.match(body, /000201PIX/);
    assert.ok(!body.includes('fake_1'), 'id do gateway não vai para o aluno');
    assert.equal((await t.pay(id)).status, 200, 'repetir devolve o pendente');
    assert.equal(t.h.gateway.charges.size, 1);
  });
  it('método fora da lista: 422; método que o gateway não atende: 503', async () => {
    const t = await shop();
    const id = data(await t.order()).id;
    assert.equal((await t.pay(id, 'DINHEIRO')).status, 422);
    assert.equal((await t.pay(id, 'CREDIT_CARD')).status, 503);
  });
  it('gateway fora do ar: 502 e o pedido segue pagável', async () => {
    const t = await shop();
    const id = data(await t.order()).id;
    t.h.gateway.failCreate = true;
    assert.equal((await t.pay(id)).status, 502);
    t.h.gateway.failCreate = false;
    assert.equal((await t.pay(id)).status, 201);
  });
  it('webhook com assinatura inválida: 401 e nada é gravado nem liberado', async () => {
    const t = await shop();
    const { gw } = await t.pending();
    t.h.gateway.pay(gw);
    assert.equal((await t.hook('e1', gw, 'errada')).status, 401);
    assert.equal((await t.hook('e1', gw, null)).status, 401);
    assert.equal(t.h.orderStore.webhooks.length, 0);
    assert.equal(t.enrollments().length, 0);
  });
  it('pagamento confirmado pelo gateway libera a matrícula (e só então)', async () => {
    const t = await shop();
    const { id, gw } = await t.pending();
    const before = await t.hook('e0', gw);
    assert.equal(before.status, 200);
    assert.equal(t.enrollments().length, 0, 'webhook com pagamento ainda pendente não libera');
    t.h.gateway.pay(gw);
    assert.equal((await t.hook('e1', gw)).status, 200);
    assert.equal(data(await req(t.h, 'GET', `/me/orders/${id}`, undefined, t.S)).status, 'PAID');
    assert.equal(t.enrollments().filter((e) => e.status === 'ACTIVE').length, 1);
  });
  it('o corpo do webhook não decide: dizer "pago" sem o gateway confirmar não libera nada', async () => {
    const t = await shop();
    const { gw } = await t.pending();
    const w = { eventId: 'e1', type: 'PAYMENT_CONFIRMED', paymentId: gw, status: 'CONFIRMED', amountCents: 1 };
    const r = await t.h.call('POST', `${API}/webhooks/payments/inter`, { headers: { 'content-type': 'application/json', 'x-fake-signature': t.h.gateway.secret }, body: w, rawBody: JSON.stringify(w) });
    assert.equal(r.status, 200);
    assert.equal(t.enrollments().length, 0);
  });
  it('mesmo evento entregue duas vezes: processa uma só', async () => {
    const t = await shop();
    const { gw } = await t.pending();
    t.h.gateway.pay(gw);
    await t.hook('e1', gw);
    const again = await t.hook('e1', gw);
    assert.equal(again.status, 200);
    assert.equal(data(again).duplicate, true);
    assert.equal(t.enrollments().length, 1);
  });
  it('notificação com vários eventos processa todos; reenvio inteiro é duplicado', async () => {
    const t = await shop();
    const a = await t.pending();
    const other = await who(t.h, 'STUDENT', 'segundo@exemplo.com.br');
    const o2 = data(await req(t.h, 'POST', '/me/orders', { courseIds: [t.c.id] }, other.token)).id;
    assert.equal((await req(t.h, 'POST', `/me/orders/${o2}/payments`, { method: 'PIX' }, other.token)).status, 201);
    const gw2 = t.h.gateway.lastId();
    t.h.gateway.pay(a.gw);
    t.h.gateway.pay(gw2);
    const body = { batch: [{ eventId: 'b1', paymentId: a.gw }, { eventId: 'b2', paymentId: gw2 }] };
    const send = () => t.h.call('POST', `${API}/webhooks/payments/inter`, { headers: { 'content-type': 'application/json', 'x-fake-signature': t.h.gateway.secret }, body, rawBody: JSON.stringify(body) });
    const r = await send();
    assert.equal(r.status, 200);
    assert.equal(data(r).duplicate, false);
    assert.equal(t.h.store.enrollments.filter((e) => e.status === 'ACTIVE').length, 2);
    assert.equal(data(await send()).duplicate, true);
    assert.equal(t.h.store.enrollments.length, 2);
  });
  it('consulta ao gateway falha: 502 e o reenvio processa', async () => {
    const t = await shop();
    const { gw } = await t.pending();
    t.h.gateway.pay(gw);
    t.h.gateway.failFetch = true;
    assert.equal((await t.hook('e1', gw)).status, 502);
    assert.equal(t.enrollments().length, 0);
    t.h.gateway.failFetch = false;
    assert.equal((await t.hook('e1', gw)).status, 200);
    assert.equal(t.enrollments().length, 1);
  });
  it('valor pago diferente do pedido: não libera, marca para revisão', async () => {
    const t = await shop();
    const { gw } = await t.pending();
    t.h.gateway.pay(gw, { amountCents: 100 });
    assert.equal((await t.hook('e1', gw)).status, 200);
    assert.equal(t.enrollments().length, 0);
    assert.equal(t.h.orderStore.webhooks[0]?.status, 'FAILED');
    assert.ok(t.h.logs.some((l) => l.event === 'payments.needs_review'));
  });
  it('pagamento desconhecido é ignorado', async () => {
    const t = await shop();
    t.h.gateway.charges.set('fake_x', { request: {} as never, state: { status: 'CONFIRMED', amountCents: 1, paidAt: new Date() }, refunded: false, cancelled: false });
    assert.equal((await t.hook('e1', 'fake_x')).status, 200);
    assert.equal(t.h.orderStore.webhooks[0]?.status, 'IGNORED');
  });
  it('pagamento tardio em pedido vencido ainda libera; em pedido cancelado só sinaliza', async () => {
    const t = await shop();
    const a = await t.pending();
    t.h.clock.t += 49 * 3_600_000;
    await t.order(await login(t.h, 'aluno@exemplo.com.br')); // dispara o vencimento do primeiro
    t.h.gateway.pay(a.gw);
    await t.hook('late', a.gw);
    assert.equal(t.enrollments().filter((e) => e.status === 'ACTIVE').length, 1);

    const u = await shop();
    const b = await u.pending();
    assert.equal((await req(u.h, 'POST', `/me/orders/${b.id}/cancel`, undefined, u.S)).status, 200);
    u.h.gateway.pay(b.gw);
    await u.hook('c1', b.gw);
    assert.equal(u.enrollments().length, 0);
    assert.ok(u.h.logs.some((l) => l.event === 'payments.needs_review'));
  });
  it('cancelar pedido pendente cancela a cobrança no gateway; pedido pago não cancela', async () => {
    const t = await shop();
    const { id, gw } = await t.pending();
    assert.equal((await req(t.h, 'POST', `/me/orders/${id}/cancel`, undefined, t.S)).status, 200);
    assert.equal(t.h.gateway.charges.get(gw)?.cancelled, true);
    const u = await shop();
    const p = await u.pending();
    u.h.gateway.pay(p.gw);
    await u.hook('e1', p.gw);
    assert.equal((await req(u.h, 'POST', `/me/orders/${p.id}/cancel`, undefined, u.S)).status, 409);
  });
  it('matrícula temporária recebe a validade do curso', async () => {
    const t = await shop();
    const r = await req(t.h, 'PATCH', `/admin/courses/${t.c.id}`, { accessType: 'TEMPORARY', accessDays: 90 }, t.A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { gw } = await t.pending();
    t.h.gateway.pay(gw);
    await t.hook('e1', gw);
    const e = t.enrollments()[0];
    assert.equal(e?.accessType, 'TEMPORARY');
    assert.equal((e?.expiresAt?.getTime() ?? 0) - (e?.startedAt.getTime() ?? 0), 90 * 86_400_000);
  });
});

describe('Pedidos: administração e reembolso', () => {
  it('só ADMIN acessa; aluno recebe 403', async () => {
    const t = await shop();
    assert.equal((await req(t.h, 'GET', '/admin/orders', undefined, t.S)).status, 403);
    assert.equal((await req(t.h, 'GET', '/admin/orders')).status, 401);
    assert.equal((await req(t.h, 'GET', '/admin/orders', undefined, t.A)).status, 200);
  });
  it('detalhe administrativo mostra ids do gateway; filtro inválido: 422', async () => {
    const t = await shop();
    const { id } = await t.pending();
    const d = data(await req(t.h, 'GET', `/admin/orders/${id}`, undefined, t.A));
    assert.equal(d.userId, t.student.id);
    assert.match(JSON.stringify(d), /fake_1/);
    assert.equal((await req(t.h, 'GET', '/admin/orders?status=XYZ', undefined, t.A)).status, 422);
    assert.equal(data(await req(t.h, 'GET', '/admin/orders?status=PENDING', undefined, t.A)).length, 1);
  });
  it('reembolso: gateway primeiro, depois pedido reembolsado e matrícula cancelada, com auditoria', async () => {
    const t = await shop();
    const { id, gw } = await t.pending();
    t.h.gateway.pay(gw);
    await t.hook('e1', gw);
    const r = await req(t.h, 'POST', `/admin/orders/${id}/refund`, { reason: 'Pedido do aluno' }, t.A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(t.h.gateway.charges.get(gw)?.refunded, true);
    assert.equal(data(await req(t.h, 'GET', `/admin/orders/${id}`, undefined, t.A)).status, 'REFUNDED');
    assert.equal(t.enrollments()[0]?.status, 'CANCELLED');
    assert.ok(t.h.audit.entries.some((e) => e.action === 'orders.order_refunded'));
  });
  it('gateway recusa o reembolso: nada muda', async () => {
    const t = await shop();
    const { id, gw } = await t.pending();
    t.h.gateway.pay(gw);
    await t.hook('e1', gw);
    t.h.gateway.failRefund = true;
    assert.equal((await req(t.h, 'POST', `/admin/orders/${id}/refund`, {}, t.A)).status, 502);
    assert.equal(data(await req(t.h, 'GET', `/admin/orders/${id}`, undefined, t.A)).status, 'PAID');
    assert.equal(t.enrollments()[0]?.status, 'ACTIVE');
  });
  it('reembolsar pedido não pago: 409; motivo curto demais: 422; pedido inexistente: 404', async () => {
    const t = await shop();
    const { id } = await t.pending();
    assert.equal((await req(t.h, 'POST', `/admin/orders/${id}/refund`, {}, t.A)).status, 409);
    assert.equal((await req(t.h, 'POST', `/admin/orders/${id}/refund`, { reason: 'x' }, t.A)).status, 422);
    assert.equal((await req(t.h, 'POST', '/admin/orders/00000000-0000-4000-8000-000000000000/refund', {}, t.A)).status, 404);
  });
  it('admin cancela pedido pendente, com auditoria', async () => {
    const t = await shop();
    const { id } = await t.pending();
    assert.equal((await req(t.h, 'POST', `/admin/orders/${id}/cancel`, undefined, t.A)).status, 200);
    assert.equal((await req(t.h, 'POST', `/admin/orders/${id}/cancel`, undefined, t.A)).status, 409);
    assert.ok(t.h.audit.entries.some((e) => e.action === 'orders.order_cancelled_by_admin'));
  });
});

describe('Matrículas (administração)', () => {
  it('liberação administrativa é auditada e registra quem liberou', async () => {
    const t = await shop();
    const r = await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id }, t.A);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(data(r).source, 'ADMIN');
    assert.equal(data(r).grantedById, t.admin.id);
    assert.equal(data(r).hasAccess, true);
    assert.ok(t.h.audit.entries.some((e) => e.action === 'enrollments.granted_by_admin'));
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id }, t.A)).status, 409);
  });
  it('aluno não libera matrícula', async () => {
    const t = await shop();
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id }, t.S)).status, 403);
  });
  it('acesso temporário com prazo personalizado; prazo sem temporário e temporário sem prazo são recusados', async () => {
    const t = await shop();
    const r = await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id, accessType: 'TEMPORARY', accessDays: 30 }, t.A);
    assert.equal(r.status, 201);
    assert.equal(data(r).accessType, 'TEMPORARY');
    const o = await who(t.h, 'STUDENT', 'o2@exemplo.com.br');
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: o.id, courseId: t.c.id, accessDays: 30 }, t.A)).status, 422);
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: o.id, courseId: t.c.id, accessType: 'TEMPORARY' }, t.A)).status, 422);
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: o.id, courseId: t.c.id, accessType: 'TEMPORARY', accessDays: 0 }, t.A)).status, 422);
  });
  it('usuário ou curso inexistente: 404', async () => {
    const t = await shop();
    const z = '00000000-0000-4000-8000-000000000000';
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: z, courseId: t.c.id }, t.A)).status, 404);
    assert.equal((await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: z }, t.A)).status, 404);
  });
  it('suspender tira o acesso, reativar devolve, cancelar é definitivo', async () => {
    const t = await shop();
    const id = data(await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id }, t.A)).id;
    const patch = (status: string) => req(t.h, 'PATCH', `/admin/enrollments/${id}`, { status }, t.A);
    assert.equal(data(await patch('SUSPENDED')).hasAccess, false);
    assert.equal(data(await patch('ACTIVE')).hasAccess, true);
    assert.equal(data(await patch('CANCELLED')).status, 'CANCELLED');
    assert.equal((await patch('ACTIVE')).status, 409);
    assert.equal((await patch('EXPIRED')).status, 422);
    assert.ok(t.h.audit.entries.filter((e) => e.action === 'enrollments.status_changed').length >= 3);
  });
  it('listagem filtra por origem e situação e valida filtros', async () => {
    const t = await shop();
    await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id }, t.A);
    assert.equal(data(await req(t.h, 'GET', '/admin/enrollments?source=ADMIN', undefined, t.A)).length, 1);
    assert.equal(data(await req(t.h, 'GET', '/admin/enrollments?source=PAYMENT', undefined, t.A)).length, 0);
    assert.equal(data(await req(t.h, 'GET', `/admin/enrollments?userId=${t.student.id}&status=ACTIVE`, undefined, t.A)).length, 1);
    const bad = await req(t.h, 'GET', '/admin/enrollments?status=XYZ&userId=abc', undefined, t.A);
    assert.equal(bad.status, 422);
    assert.ok('status' in errs(bad) && 'userId' in errs(bad));
  });
  it('matrícula vencida pela data não dá acesso (hasAccess=false) mesmo ACTIVE', async () => {
    const t = await shop();
    const id = data(await req(t.h, 'POST', '/admin/enrollments', { userId: t.student.id, courseId: t.c.id, accessType: 'TEMPORARY', accessDays: 30 }, t.A)).id;
    t.h.clock.t += 31 * 86_400_000;
    const d = data(await req(t.h, 'GET', `/admin/enrollments/${id}`, undefined, await login(t.h, 'admin@exemplo.com.br')));
    assert.equal(d.status, 'ACTIVE');
    assert.equal(d.hasAccess, false);
  });
});
