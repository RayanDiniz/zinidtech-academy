import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIONS } from '../src/client/actions.ts';
import { ApiError } from '../src/client/api.ts';
import { apiError, fakeApi } from './helpers.ts';

const USER = { id: 'u1', name: 'Maria Souza', email: 'maria@exemplo.test', role: 'STUDENT' };
const run = (name: string, api: any, form: Record<string, string> = {}, data: Record<string, string> = {}) => (ACTIONS[name] as any)({ api, form, data });

describe('ações: contas', () => {
  it('login valida campos vazios sem chamar a API e só redireciona para caminho interno', async () => {
    const { api, calls } = fakeApi({}, USER);
    await assert.rejects(run('login', api, { email: '', password: '' }), (e: ApiError) => e.fields.email !== undefined);
    assert.equal(calls.length, 0);
    assert.deepEqual(await run('login', api, { email: 'a@b.c', password: 'x', next: '/cursos/fibra' }), { redirect: '/cursos/fibra' });
    assert.deepEqual(await run('login', api, { email: 'a@b.c', password: 'x', next: 'https://malicioso.com' }), { redirect: '/painel' });
  });

  it('cadastro manda consentimento como booleano e mostra a tela "confira seu e-mail"', async () => {
    const { api, calls } = fakeApi({ 'POST /auth/register': () => ({}) });
    const r = await run('register', api, { name: 'Maria Souza', email: ' maria@exemplo.test ', cpf: '111.444.777-35', password: 'segredo-bem-longo', consent: 'on' });
    assert.deepEqual(calls[0]?.body, { name: 'Maria Souza', email: 'maria@exemplo.test', cpf: '111.444.777-35', password: 'segredo-bem-longo', consent: true });
    assert.equal(calls[0]?.opts.auth, 'none');
    assert.match(r.html.value, /maria@exemplo.test/);
    await run('register', api, { name: 'x', email: 'a@b.c', cpf: '1', password: 'p' });
    assert.equal(calls[1]?.body.consent, false, 'sem marcar a caixa vai false e o servidor recusa');
  });

  it('reenvio de confirmação usa o e-mail do botão ou do campo e pede o e-mail quando falta', async () => {
    const { api, calls } = fakeApi({ 'POST /auth/resend-verification': () => ({}) });
    await run('resend-verification', api, { email: 'campo@x.test' }, {});
    await run('resend-verification', api, {}, { email: 'botao@x.test' });
    assert.deepEqual(calls.map((c) => c.body.email), ['campo@x.test', 'botao@x.test']);
    await assert.rejects(run('resend-verification', api, {}, {}), (e: ApiError) => e.code === 'CLIENT');
  });

  it('recuperar e redefinir senha', async () => {
    const { api, calls } = fakeApi({ 'POST /auth/forgot-password': () => ({}), 'POST /auth/reset-password': () => ({}) });
    const f = await run('forgot', api, { email: 'a@b.c' });
    assert.match(f.html.value, /Se o e-mail estiver cadastrado/);
    assert.deepEqual(await run('reset', api, { token: 'T', password: 'nova-senha-longa' }), { redirect: '/entrar?redefinida=1' });
    assert.deepEqual(calls[1]?.body, { token: 'T', password: 'nova-senha-longa' });
  });

  it('perfil: telefone vazio vira null; troca de senha pede recarregar', async () => {
    const { api, calls } = fakeApi({ 'PATCH /users/me': () => ({ data: { name: 'Novo Nome' } }), 'POST /auth/change-password': () => ({}) }, USER);
    await run('profile', api, { name: 'Novo Nome', phone: '  ' });
    assert.deepEqual(calls[0]?.body, { name: 'Novo Nome', phone: null });
    await run('profile', api, { name: 'Novo Nome', phone: '(98) 99999-9999' });
    assert.equal(calls[1]?.body.phone, '(98) 99999-9999');
    assert.equal((await run('change-password', api, { currentPassword: 'a', newPassword: 'b' })).reload, true);
    await assert.rejects(run('profile', api, { name: '' }), (e: ApiError) => e.fields.name !== undefined);
  });

  it('sair vai para o início; sair de todos chama a API e depois limpa a sessão local', async () => {
    let out = 0;
    const { api, calls } = fakeApi({ 'POST /auth/logout-all': () => ({}) }, USER);
    api.logout = async () => void out++;
    assert.deepEqual(await run('logout', api), { redirect: '/' });
    assert.deepEqual(await run('logout-all', api), { redirect: '/entrar' });
    assert.equal(calls.at(-1)?.key, 'POST /auth/logout-all');
    assert.equal(out, 2);
  });
});

describe('ações: navegação por formulário', () => {
  it('filtro do catálogo monta a URL só com o que foi preenchido', async () => {
    assert.deepEqual(await run('catalog-filter', null, { q: ' fibra ', category: '', level: 'BEGINNER', sort: '' }), { redirect: '/cursos?q=fibra&level=BEGINNER' });
    assert.deepEqual(await run('catalog-filter', null, {}), { redirect: '/cursos' });
  });
  it('validar normaliza o código, codifica na URL e recusa vazio', async () => {
    assert.deepEqual(await run('validate', null, { code: ' zt-ab/cd ' }), { redirect: '/validar/ZT-AB%2FCD' });
    await assert.rejects(run('validate', null, { code: ' ' }), (e: ApiError) => e.fields.code !== undefined);
  });
});

describe('ações: compra', () => {
  it('visitante vai ao login e volta ao curso', async () => {
    const { api, calls } = fakeApi({});
    assert.deepEqual(await run('buy', api, {}, { courseId: 'c1', courseSlug: 'fibra optica' }), { redirect: '/entrar?next=%2Fcursos%2Ffibra%20optica' });
    assert.equal(calls.length, 0);
  });
  it('curso gratuito (pedido já pago) leva ao curso; pago leva ao pedido', async () => {
    const paid = fakeApi({ 'POST /me/orders': () => ({ data: { id: 'o1', status: 'PAID' } }) }, USER);
    assert.deepEqual(await run('buy', paid.api, {}, { courseId: 'c1', courseSlug: 'gratis' }), { redirect: '/painel/cursos/gratis' });
    assert.deepEqual(paid.calls[0]?.body, { courseIds: ['c1'] });
    const pending = fakeApi({ 'POST /me/orders': () => ({ data: { id: 'o2', status: 'PENDING' } }) }, USER);
    assert.deepEqual(await run('buy', pending.api, {}, { courseId: 'c1', courseSlug: 'pago' }), { redirect: '/painel/pedidos/o2' });
  });
  it('erro do servidor (e-mail não confirmado, sem gateway) sobe para a tela com o código', async () => {
    const { api } = fakeApi({ 'POST /me/orders': () => apiError(403, 'EMAIL_NOT_VERIFIED', 'Confirme seu e-mail.'), 'POST /me/orders/o1/payments': () => apiError(503, 'SERVICE_UNAVAILABLE', 'Pagamento indisponível.') }, USER);
    await assert.rejects(run('buy', api, {}, { courseId: 'c', courseSlug: 's' }), (e: ApiError) => e.code === 'EMAIL_NOT_VERIFIED');
    await assert.rejects(run('pay-pix', api, {}, { orderId: 'o1' }), (e: ApiError) => e.status === 503 && e.message === 'Pagamento indisponível.');
  });
  it('gerar PIX envia só o método PIX; cancelar volta à lista', async () => {
    const { api, calls } = fakeApi({ 'POST /me/orders/o1/payments': () => ({}), 'POST /me/orders/o1/cancel': () => ({}) }, USER);
    assert.deepEqual(await run('pay-pix', api, {}, { orderId: 'o1' }), { reload: true });
    assert.deepEqual(calls[0]?.body, { method: 'PIX' });
    assert.deepEqual(await run('cancel-order', api, {}, { orderId: 'o1' }), { redirect: '/painel/pedidos' });
  });
});

describe('ações: estudo, avaliação e certificado', () => {
  it('concluir e reabrir aula', async () => {
    const { api, calls } = fakeApi({ 'POST /me/lessons/l1/complete': () => ({}), 'DELETE /me/lessons/l1/complete': () => ({}) }, USER);
    await run('complete-lesson', api, {}, { id: 'l1' });
    await run('reopen-lesson', api, {}, { id: 'l1' });
    assert.deepEqual(calls.map((c) => c.key), ['POST /me/lessons/l1/complete', 'DELETE /me/lessons/l1/complete']);
  });

  it('enviar avaliação com questão em branco pede confirmação e NÃO envia; com confirmação envia', async () => {
    const { api, calls } = fakeApi({ 'POST /me/exam-attempts/a1/submit': () => ({ data: { id: 'a1' } }) }, USER);
    const data = { attemptId: 'a1', courseSlug: 'fibra', total: '3' };
    const ask = await run('exam-submit', api, { 'q-1': 'x', 'q-2': 'y' }, data);
    assert.match(ask.confirm, /1 questão sem resposta/);
    assert.equal(calls.length, 0);
    const again = await run('exam-submit', api, { 'q-1': 'x', confirm: '1' }, data);
    assert.deepEqual(again, { redirect: '/painel/cursos/fibra/avaliacao?tentativa=a1' });
    assert.equal(calls.length, 1);
    const all = await run('exam-submit', api, { 'q-1': 'x', 'q-2': 'y', 'q-3': 'z' }, data);
    assert.ok(all.redirect);
    assert.equal((await run('exam-submit', api, { 'q-1': 'x' }, { ...data, total: '5' }) as any).confirm.includes('4 questões'), true);
  });

  it('responder questão salva a alternativa escolhida', async () => {
    const { api, calls } = fakeApi({ 'PUT /me/exam-attempts/a1/answers/q1': () => ({}) }, USER);
    await run('answer', api, {}, { attemptId: 'a1', questionId: 'q1', optionId: 'o9' });
    assert.deepEqual(calls[0]?.body, { optionId: 'o9' });
  });

  it('emitir certificado manda o curso; 409 do servidor chega com a mensagem do que falta', async () => {
    const ok = fakeApi({ 'POST /me/certificates': () => ({}) }, USER);
    assert.deepEqual(await run('issue-cert', ok.api, {}, { courseId: 'c1' }), { reload: true });
    assert.deepEqual(ok.calls[0]?.body, { courseId: 'c1' });
    const no = fakeApi({ 'POST /me/certificates': () => apiError(409, 'CONFLICT', 'Conclua ao menos 80% das aulas obrigatórias para receber o certificado.', { errors: { requirement: 'progress' } }) }, USER);
    await assert.rejects(run('issue-cert', no.api, {}, { courseId: 'c1' }), (e: ApiError) => /80%/.test(e.message) && e.fields.requirement === 'progress');
  });

  it('baixar PDF: nome sugerido só com código seguro', async () => {
    const { api, calls } = fakeApi({}, USER);
    const r = await run('download-cert', api, {}, { id: 'c1', code: 'ZT-AAAA-2222-BBBB' });
    assert.equal(r.download.filename, 'certificado-ZT-AAAA-2222-BBBB.pdf');
    await run('download-cert', api, {}, { id: 'c1', code: '../../etc/passwd' });
    assert.equal(calls[1]?.body, undefined);
  });

  it('todas as ações usadas pelas telas existem', async () => {
    const { PAGES } = await import('../src/client/pages.ts');
    const { header } = await import('../src/client/shell.ts');
    const { readFileSync } = await import('node:fs');
    const html = [header(USER, '/', 'https://x.test').value];
    for (const f of ['views-public.ts', 'views-student.ts']) html.push(readFileSync(new URL(`../src/client/${f}`, import.meta.url), 'utf8'));
    const used = new Set([...html.join('\n').matchAll(/data-(?:action|form)="([a-z-]+)"/g)].map((m) => m[1] as string));
    const special = new Set(['reload', 'copy-pix']);
    for (const name of used) assert.ok(name in ACTIONS || special.has(name), `ação sem implementação: ${name}`);
    assert.ok(PAGES.length > 10);
  });
});
