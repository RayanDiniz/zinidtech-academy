import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIONS } from '../src/client/actions.ts';
import { ApiError } from '../src/client/api.ts';
import { pageByName, PAGES, ROUTES } from '../src/client/pages.ts';
import { matchRoute, type Matched } from '../src/client/router.ts';
import { header } from '../src/client/shell.ts';
import * as stu from '../src/client/views-student.ts';
import type { ViewCtx } from '../src/client/views-public.ts';
import { appRoot, fakeApi } from './helpers.ts';

/** Respostas REAIS da API de suporte (geradas por scripts/capture-admin-fixtures.ts). */
const F: Record<string, any> = JSON.parse(readFileSync(join(appRoot, 'test', 'fixtures', 'admin.json'), 'utf8'));
const STUDENT = { id: 's1', name: 'Pessoa STUDENT', email: 'aluno@exemplo.com.br', role: 'STUDENT' };
const ctx: ViewCtx = { user: STUDENT, siteUrl: 'https://zinidtech.com.br', academyUrl: 'https://cursos.zinidtech.com.br' };
const m = (params: Record<string, string> = {}): Matched => ({ name: '', params, query: {}, path: '/' });
const text = (h: { value: string }): string => h.value;
const run = (name: string, api: any, form: Record<string, string> = {}, data: Record<string, string> = {}) => (ACTIONS[name] as any)({ api, form, data });

describe('suporte (aluno): páginas', () => {
  it('exigem login, não são indexadas e as rotas existem', () => {
    for (const name of ['support', 'support-ticket']) {
      const p = pageByName(name)!;
      assert.equal(p.auth, true, name);
      assert.equal(p.noindex, true, name);
      assert.equal(p.roles, undefined, 'qualquer usuário logado pode pedir suporte');
    }
    assert.equal(matchRoute(ROUTES, '/painel/suporte')?.name, 'support');
    assert.equal(matchRoute(ROUTES, '/painel/suporte/abc')?.params.id, 'abc');
    assert.ok(PAGES.every((p) => !p.pattern.includes('/servicos') && !p.pattern.includes('/mensagens')), 'nada do institucional');
  });

  it('o cabeçalho mostra "Suporte" só para quem está logado', () => {
    assert.match(text(header(STUDENT, '/painel', 'https://x.test')), /href="\/painel\/suporte"/);
    assert.ok(!text(header(null, '/', 'https://x.test')).includes('/painel/suporte'));
  });

  it('lista: formulário com assunto, resumo e mensagem; avisa que não há e-mail ao aluno; mostra os pedidos', () => {
    const out = text(pageByName('support')!.render({ items: F.supportMineList.data, meta: F.supportMineList.meta }, ctx, m()));
    assert.match(out, /<h1[ >]/);
    assert.match(out, /data-form="support-open"/);
    for (const c of ['PRE_SALE', 'PAYMENT_ACCESS', 'CERTIFICATE', 'PRIVACY', 'OTHER']) assert.ok(out.includes(`value="${c}"`), c);
    assert.match(out, /name="subject"[^>]*maxlength="120"/);
    assert.match(out, /name="message"|<textarea[^>]*name="message"/);
    assert.match(out, /Ainda não enviamos aviso por e-mail/);
    assert.match(out, /Não escreva senhas/);
    assert.match(out, /Paguei e o curso não liberou/);
    assert.match(out, /Respondido/);
    assert.match(out, /href="\/painel\/suporte\//);
  });

  it('lista vazia mostra o estado vazio, não uma tabela', () => {
    const out = text(stu.supportList({ items: [], meta: { page: 1, totalPages: 1 } }));
    assert.match(out, /Nenhum pedido ainda/);
  });

  it('pedido: mostra a conversa com "Você" e "Equipe ZinidTech" e permite responder', () => {
    const out = text(pageByName('support-ticket')!.render({ ticket: F.supportMine.data }, ctx, m({ id: 'x' })));
    assert.match(out, /Você/);
    assert.match(out, /Equipe ZinidTech/);
    assert.match(out, /Já verificamos e liberamos o seu acesso/);
    assert.match(out, /data-form="support-reply"/);
    assert.ok(!out.includes('Aluno</strong>'), 'o aluno vê "Você", não "Aluno"');
  });

  it('pedido encerrado: sem formulário de resposta e com orientação para abrir outro', () => {
    const closed = { ...F.supportAdminClosed.data, student: undefined };
    const out = text(stu.supportTicket({ ticket: closed }));
    assert.doesNotMatch(out, /data-form="support-reply"/);
    assert.match(out, /foi encerrado/);
  });

  it('conteúdo hostil nunca vira HTML', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const ticket = { ...F.supportMine.data, subject: evil, messages: [{ id: 'm', fromStaff: true, body: evil, createdAt: '2026-01-01T12:00:00.000Z' }] };
    const outs = [text(stu.supportTicket({ ticket })), text(stu.supportList({ items: [{ ...F.supportMineList.data[0], subject: evil }], meta: { page: 1, totalPages: 1 } }))];
    for (const out of outs) assert.ok(!out.includes('<img src=x'), 'tag solta');
  });

  it('carrega só as rotas do aluno (nada de /admin)', async () => {
    const { api, calls } = fakeApi({ 'GET /support/tickets': () => ({ data: [], meta: {} }), 'GET /support/tickets/t%201': () => ({ data: F.supportMine.data }) }, STUDENT);
    await pageByName('support')!.load(api, m());
    await pageByName('support-ticket')!.load(api, m({ id: 't 1' }));
    assert.deepEqual(calls.map((c) => c.key), ['GET /support/tickets', 'GET /support/tickets/t%201']);
  });
});

describe('suporte (aluno): ações', () => {
  it('abrir: envia assunto, resumo e mensagem sem espaços sobrando e abre o pedido criado', async () => {
    const { api, calls } = fakeApi({ 'POST /support/tickets': () => ({ id: 't9' }) }, STUDENT);
    const r = await run('support-open', api, { category: 'CERTIFICATE', subject: '  Meu certificado  ', message: '  Como emito?  ' });
    assert.deepEqual(r, { redirect: '/painel/suporte/t9' });
    assert.deepEqual(calls[0]?.body, { category: 'CERTIFICATE', subject: 'Meu certificado', message: 'Como emito?' });
  });

  it('abrir: campos vazios viram erro no campo certo, sem chamar a API', async () => {
    const { api, calls } = fakeApi({}, STUDENT);
    for (const [form, field] of [[{ subject: 'x', message: 'y' }, 'category'], [{ category: 'OTHER', message: 'y' }, 'subject'], [{ category: 'OTHER', subject: 'x', message: '  ' }, 'message']] as const) {
      await assert.rejects(run('support-open', api, { ...form }), (e: ApiError) => e.fields[field] !== undefined, field);
    }
    assert.equal(calls.length, 0);
  });

  it('abrir: erros do servidor (422, 409, 429) sobem para a tela mostrar', async () => {
    for (const status of [422, 409, 429]) {
      const { api } = fakeApi({ 'POST /support/tickets': () => new ApiError(status, 'X', 'Erro do servidor', { code: 'X' }) }, STUDENT);
      await assert.rejects(run('support-open', api, { category: 'OTHER', subject: 'Assunto', message: 'Mensagem' }), (e: ApiError) => e.status === status);
    }
  });

  it('responder: manda a mensagem para o pedido certo (id codificado) e recarrega', async () => {
    const { api, calls } = fakeApi({ 'POST /support/tickets/a%2Fb/messages': () => ({}) }, STUDENT);
    assert.deepEqual(await run('support-reply', api, { message: ' Obrigado! ' }, { id: 'a/b' }), { reload: true });
    assert.deepEqual(calls[0]?.body, { message: 'Obrigado!' });
    await assert.rejects(run('support-reply', api, { message: '' }, { id: 'a/b' }), (e: ApiError) => e.fields.message !== undefined);
    assert.equal(calls.length, 1);
  });

  it('todo formulário e ação das telas do suporte existem', () => {
    const src = readFileSync(join(appRoot, 'src', 'client', 'views-student.ts'), 'utf8');
    for (const x of src.matchAll(/data-(?:action|form)="(support-[a-z-]+)"/g)) assert.ok((x[1] as string) in ACTIONS, String(x[1]));
  });
});
