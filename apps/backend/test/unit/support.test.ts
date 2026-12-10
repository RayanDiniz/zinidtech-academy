import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { data, errs, req, who } from '../helpers/api.ts';
import { harness } from '../helpers/fakes.ts';

const BIG = { windowMs: 60_000, globalMax: 10_000, supportMax: 10_000, loginMax: 10_000, authMax: 10_000 };
const T = '/support/tickets';
const A = '/admin/support/tickets';
const ticket = (over: Record<string, unknown> = {}) => ({ category: 'PAYMENT_ACCESS', subject: 'Paguei e não liberou', message: 'Paguei ontem e ainda não consigo acessar o curso.', ...over });

async function setup(opts: { mailer?: boolean; limits?: typeof BIG } = {}) {
  const h = harness({ config: { rateLimit: opts.limits ?? BIG }, ...(opts.mailer === false ? { mailer: false } : {}) });
  const admin = await who(h, 'ADMIN', 'admin@exemplo.com.br');
  const s1 = await who(h, 'STUDENT', 'ana@exemplo.com.br');
  const s2 = await who(h, 'STUDENT', 'bruno@exemplo.com.br');
  const open = async (token: string, over: Record<string, unknown> = {}): Promise<any> => {
    const r = await req(h, 'POST', T, ticket(over), token);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return data(r);
  };
  return { h, admin: admin.token, adminId: admin.id, s1: s1.token, s1Id: s1.id, s2: s2.token, open };
}

describe('Suporte: acesso', () => {
  it('sem login → 401 em todas as rotas; aluno nas rotas da equipe → 403', async () => {
    const { h, s1, open } = await setup();
    const t = await open(s1);
    const student: [string, string, unknown?][] = [['POST', T, ticket()], ['GET', T], ['GET', `${T}/${t.id}`], ['POST', `${T}/${t.id}/messages`, { message: 'oi' }]];
    const staff: [string, string, unknown?][] = [['GET', A], ['GET', `${A}/${t.id}`], ['POST', `${A}/${t.id}/messages`, { message: 'oi' }], ['PATCH', `${A}/${t.id}`, { status: 'CLOSED' }]];
    for (const [m, p, b] of [...student, ...staff]) assert.equal((await req(h, m, p, b)).status, 401, `${m} ${p}`);
    for (const [m, p, b] of staff) assert.equal((await req(h, m, p, b, s1)).status, 403, `${m} ${p}`);
    assert.equal(h.support.tickets.get(t.id)?.status, 'OPEN', 'nada foi alterado');
  });

  it('as rotas estão no OpenAPI', async () => {
    const { h } = await setup();
    const paths = Object.keys((h.openapi as any).paths);
    for (const p of ['/api/v1/support/tickets', '/api/v1/support/tickets/{id}', '/api/v1/support/tickets/{id}/messages', '/api/v1/admin/support/tickets', '/api/v1/admin/support/tickets/{id}', '/api/v1/admin/support/tickets/{id}/messages']) assert.ok(paths.includes(p), p);
  });
});

describe('Suporte: abrir pedido', () => {
  it('grava o pedido com a primeira mensagem e fica aguardando a equipe', async () => {
    const { h, s1, s1Id } = await setup();
    const r = await req(h, 'POST', T, ticket(), s1);
    assert.equal(r.status, 201);
    const t = data(r);
    assert.equal(t.status, 'OPEN');
    assert.equal(t.category, 'PAYMENT_ACCESS');
    assert.equal(t.messages.length, 1);
    assert.equal(t.messages[0].fromStaff, false);
    assert.equal(h.support.tickets.get(t.id)?.userId, s1Id);
    assert.equal(t.student, undefined, 'a visão do aluno não traz o bloco "student"');
  });

  it('valida os campos: assunto, mensagem, categoria e campos desconhecidos → 422 sem gravar', async () => {
    const { h, s1 } = await setup();
    assert.deepEqual(Object.keys(errs(await req(h, 'POST', T, ticket({ category: 'X' }), s1))), ['category']);
    assert.deepEqual(Object.keys(errs(await req(h, 'POST', T, ticket({ subject: 'ab' }), s1))), ['subject']);
    assert.deepEqual(Object.keys(errs(await req(h, 'POST', T, ticket({ subject: 'a'.repeat(121) }), s1))), ['subject']);
    assert.deepEqual(Object.keys(errs(await req(h, 'POST', T, ticket({ message: ' ' }), s1))), ['message']);
    assert.deepEqual(Object.keys(errs(await req(h, 'POST', T, ticket({ message: 'a'.repeat(4001) }), s1))), ['message']);
    assert.deepEqual(Object.keys(errs(await req(h, 'POST', T, { ...ticket(), userId: 'x' }, s1))), ['userId']);
    assert.equal(h.support.tickets.size, 0);
  });

  it('avisa a equipe por e-mail sem levar a mensagem nem o e-mail do aluno', async () => {
    const { h, s1 } = await setup();
    const t = await (async () => data(await req(h, 'POST', T, ticket({ message: 'Meu CPF é 123.456.789-09 e preciso de ajuda' }), s1)))();
    assert.equal(h.mailer.sent.length, 1);
    const m = h.mailer.sent[0]!;
    assert.equal(m.to, 'equipe@zinidtech.com.br');
    assert.equal(m.subject, 'Novo pedido de suporte (Academy)');
    assert.equal(m.replyTo, undefined);
    assert.ok(m.text.includes(`/admin/suporte/${t.id}`));
    assert.ok(!m.text.includes('123.456.789-09'));
    assert.ok(!m.text.includes('ana@exemplo.com.br'));
  });

  it('sem e-mail configurado ou com falha no envio, o pedido é gravado mesmo assim', async () => {
    const a = await setup({ mailer: false });
    assert.equal((await req(a.h, 'POST', T, ticket(), a.s1)).status, 201);
    assert.ok(a.h.logs.some((l) => l.event === 'support.email_not_configured'));
    const b = await setup();
    b.h.mailer.fail = true;
    assert.equal((await req(b.h, 'POST', T, ticket(), b.s1)).status, 201);
    assert.equal(b.h.support.tickets.size, 1);
    const line = b.h.logs.find((l) => l.event === 'support.email_failed');
    assert.ok(line);
    assert.ok(!JSON.stringify(b.h.logs).includes('ana@exemplo.com.br'), 'o log não guarda dado pessoal');
  });

  it('limite de pedidos em aberto por aluno: o 6º → 409; encerrar libera; o limite é por aluno', async () => {
    const { h, s1, s2, admin, open } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await open(s1)).id);
    const r = await req(h, 'POST', T, ticket(), s1);
    assert.equal(r.status, 409);
    assert.equal(h.support.tickets.size, 5);
    assert.equal((await req(h, 'POST', T, ticket(), s2)).status, 201);
    assert.equal((await req(h, 'PATCH', `${A}/${ids[0]}`, { status: 'CLOSED' }, admin)).status, 200);
    assert.equal((await req(h, 'POST', T, ticket(), s1)).status, 201);
  });

  it('limite de tentativas por IP: o excedente → 429', async () => {
    const { h, s1 } = await setup({ limits: { ...BIG, supportMax: 3 } });
    for (let i = 0; i < 3; i++) assert.equal((await req(h, 'POST', T, ticket(), s1)).status, 201);
    const r = await req(h, 'POST', T, ticket(), s1);
    assert.equal(r.status, 429);
    assert.ok(r.headers['Retry-After']);
  });

  it('registra na trilha só a categoria, nunca o texto', async () => {
    const { h, s1 } = await setup();
    await req(h, 'POST', T, ticket({ message: 'texto sigiloso do aluno' }), s1);
    const row = h.audit.entries.find((a) => a.action === 'support.ticket_opened');
    assert.ok(row);
    assert.deepEqual(row.metadata, { category: 'PAYMENT_ACCESS' });
    assert.ok(!JSON.stringify(h.audit.entries).includes('sigiloso'));
  });
});

describe('Suporte: o aluno vê só o que é dele', () => {
  it('lista só os próprios pedidos, mais recentes primeiro, com paginação', async () => {
    const { h, s1, s2, open } = await setup();
    const a = await open(s1, { subject: 'Primeiro pedido' });
    h.clock.t += 1000;
    const b = await open(s1, { subject: 'Segundo pedido' });
    await open(s2, { subject: 'Pedido de outro aluno' });
    const r = await req(h, 'GET', T, undefined, s1);
    assert.equal(r.status, 200);
    assert.deepEqual(data(r).map((t: any) => t.id), [b.id, a.id]);
    assert.equal((r.body?.meta as any).total, 2);
    assert.equal(data(r)[0].student, undefined);
    assert.equal(data(r)[0].messages, undefined, 'a lista não traz a conversa');
  });

  it('pedido de outro aluno ou inexistente → 404 (não revela que existe); não dá para responder nele', async () => {
    const { h, s1, s2, open } = await setup();
    const t = await open(s1);
    assert.equal((await req(h, 'GET', `${T}/${t.id}`, undefined, s2)).status, 404);
    assert.equal((await req(h, 'POST', `${T}/${t.id}/messages`, { message: 'invasão' }, s2)).status, 404);
    assert.equal((await req(h, 'GET', `${T}/00000000-0000-4000-8000-000000000099`, undefined, s1)).status, 404);
    assert.equal((await req(h, 'GET', `${T}/nao-e-uuid`, undefined, s1)).status, 404);
    assert.equal(h.support.messages.get(t.id)?.length, 1);
  });
});

describe('Suporte: conversa e status', () => {
  it('equipe responde → ANSWERED; aluno responde → volta a OPEN; a ordem das mensagens é cronológica', async () => {
    const { h, s1, admin, open } = await setup();
    const t = await open(s1);
    h.clock.t += 1000;
    const r1 = await req(h, 'POST', `${A}/${t.id}/messages`, { message: 'Já liberamos o seu acesso.' }, admin);
    assert.equal(r1.status, 200);
    assert.equal(data(r1).status, 'ANSWERED');
    h.clock.t += 1000;
    const r2 = await req(h, 'POST', `${T}/${t.id}/messages`, { message: 'Obrigado, funcionou!' }, s1);
    assert.equal(r2.status, 200);
    assert.equal(data(r2).status, 'OPEN');
    assert.deepEqual(data(r2).messages.map((m: any) => m.fromStaff), [false, true, false]);
    assert.equal(data(r2).student, undefined);
    const seen = await req(h, 'GET', `${T}/${t.id}`, undefined, s1);
    assert.equal(data(seen).messages.length, 3);
  });

  it('a equipe vê nome e e-mail do aluno; filtros por status e assunto; filtro inválido → 422', async () => {
    const { h, s1, s2, admin, open } = await setup();
    const a = await open(s1, { category: 'CERTIFICATE' });
    await open(s2, { category: 'PRIVACY', subject: 'Acesso aos meus dados' });
    await req(h, 'POST', `${A}/${a.id}/messages`, { message: 'Estamos verificando.' }, admin);
    const all = await req(h, 'GET', A, undefined, admin);
    assert.equal(data(all).length, 2);
    const mine = data(all).find((t: any) => t.id === a.id);
    assert.equal(mine.student.email, 'ana@exemplo.com.br');
    assert.equal(mine.student.name, 'Pessoa STUDENT');
    const answered = await req(h, 'GET', `${A}?status=ANSWERED`, undefined, admin);
    assert.deepEqual(data(answered).map((t: any) => t.id), [a.id]);
    const privacy = await req(h, 'GET', `${A}?category=PRIVACY`, undefined, admin);
    assert.equal(data(privacy).length, 1);
    for (const qs of ['status=X', 'category=Y', 'pageSize=500']) assert.equal((await req(h, 'GET', `${A}?${qs}`, undefined, admin)).status, 422, qs);
  });

  it('encerrar: ninguém escreve no pedido encerrado (409); reabrir permite de novo', async () => {
    const { h, s1, admin, open } = await setup();
    const t = await open(s1);
    const closed = await req(h, 'PATCH', `${A}/${t.id}`, { status: 'CLOSED' }, admin);
    assert.equal(closed.status, 200);
    assert.equal(data(closed).status, 'CLOSED');
    assert.ok(data(closed).closedAt);
    assert.equal((await req(h, 'POST', `${T}/${t.id}/messages`, { message: 'ainda aí?' }, s1)).status, 409);
    assert.equal((await req(h, 'POST', `${A}/${t.id}/messages`, { message: 'resposta' }, admin)).status, 409);
    const reopened = await req(h, 'PATCH', `${A}/${t.id}`, { status: 'OPEN' }, admin);
    assert.equal(data(reopened).status, 'OPEN');
    assert.equal(data(reopened).closedAt, null);
    assert.equal((await req(h, 'POST', `${T}/${t.id}/messages`, { message: 'voltei' }, s1)).status, 200);
  });

  it('valida a resposta e o novo status; pedido inexistente → 404', async () => {
    const { h, s1, admin, open } = await setup();
    const t = await open(s1);
    assert.equal((await req(h, 'POST', `${A}/${t.id}/messages`, { message: ' ' }, admin)).status, 422);
    assert.equal((await req(h, 'POST', `${T}/${t.id}/messages`, { message: 'x'.repeat(4001) }, s1)).status, 422);
    assert.equal((await req(h, 'PATCH', `${A}/${t.id}`, { status: 'ANSWERED' }, admin)).status, 422, 'ANSWERED só vem de uma resposta');
    assert.equal((await req(h, 'PATCH', `${A}/00000000-0000-4000-8000-000000000099`, { status: 'CLOSED' }, admin)).status, 404);
    assert.equal((await req(h, 'POST', `${A}/00000000-0000-4000-8000-000000000099/messages`, { message: 'oi' }, admin)).status, 404);
  });

  it('a trilha registra quem respondeu e as mudanças de status, sem o texto', async () => {
    const { h, s1, admin, adminId, open } = await setup();
    const t = await open(s1);
    await req(h, 'POST', `${A}/${t.id}/messages`, { message: 'segredo da resposta' }, admin);
    await req(h, 'PATCH', `${A}/${t.id}`, { status: 'CLOSED' }, admin);
    const actions = h.audit.entries.filter((a) => a.entityId === t.id).map((a) => a.action);
    assert.deepEqual(actions, ['support.ticket_opened', 'support.ticket_replied', 'support.ticket_status_changed']);
    assert.equal(h.audit.entries.find((a) => a.action === 'support.ticket_replied')?.actorUserId, adminId);
    assert.ok(!JSON.stringify(h.audit.entries).includes('segredo da resposta'));
  });

  it('falha na trilha não derruba a operação', async () => {
    const { h, s1, admin, open } = await setup();
    const t = await open(s1);
    h.audit.fail = true;
    assert.equal((await req(h, 'POST', `${A}/${t.id}/messages`, { message: 'resposta' }, admin)).status, 200);
  });
});

describe('Suporte: números do painel', () => {
  it('o painel mostra quantos pedidos aguardam a equipe (só OPEN)', async () => {
    const { h, s1, admin, open } = await setup();
    const a = await open(s1);
    await open(s1);
    assert.equal(data(await req(h, 'GET', '/admin/dashboard', undefined, admin)).supportTickets.open, 2);
    await req(h, 'POST', `${A}/${a.id}/messages`, { message: 'respondido' }, admin);
    assert.equal(data(await req(h, 'GET', '/admin/dashboard', undefined, admin)).supportTickets.open, 1);
  });
});
