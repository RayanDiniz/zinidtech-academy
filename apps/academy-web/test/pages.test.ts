import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PAGES, pageByName } from '../src/client/pages.ts';
import type { Matched } from '../src/client/router.ts';
import type { ViewCtx } from '../src/client/views-public.ts';
import { apiError, F, fakeApi } from './helpers.ts';

const USER = { id: 'u1', name: 'Maria Souza', email: 'maria@exemplo.test', role: 'STUDENT' };
const ctx: ViewCtx = { user: USER, siteUrl: 'https://zinidtech.com.br', academyUrl: 'https://cursos.zinidtech.com.br' };
const m = (params: Record<string, string> = {}, query: Record<string, string> = {}): Matched => ({ name: '', params, query, path: '/' });
const page = (n: string) => pageByName(n)!;
const text = (h: { value: string }): string => h.value;
const D = (k: string) => F[k].data;

describe('páginas: carregamento de dados', () => {
  it('início pede 6 cursos sem autenticação', async () => {
    const { api, calls } = fakeApi({ 'GET /courses': () => F.courses });
    const d = await page('home').load(api, m());
    assert.equal(d.courses.length, 1);
    assert.deepEqual(calls[0]?.opts, { auth: 'none', query: { pageSize: 6 } });
  });

  it('catálogo repassa filtros e página e busca as categorias', async () => {
    const { api, calls } = fakeApi({ 'GET /courses': () => F.courses, 'GET /categories': () => F.categories });
    const d = await page('catalog').load(api, m({}, { q: 'fibra', category: 'redes', level: 'BEGINNER', sort: '-price', page: '2' }));
    assert.deepEqual(calls[0]?.opts.query, { q: 'fibra', category: 'redes', level: 'BEGINNER', sort: '-price', page: '2', pageSize: 12 });
    assert.equal(d.categories.length, 1);
    assert.equal(d.meta.total, 1);
  });

  it('curso: visitante não consulta /me/courses; aluno matriculado vê "Ir para o curso"', async () => {
    const slug = D('course').slug as string;
    const anon = fakeApi({ [`GET /courses/${slug}`]: () => F.course });
    assert.equal((await page('course').load(anon.api, m({ slug }))).enrolled, false);
    assert.equal(anon.calls.length, 1);
    const logged = fakeApi({ [`GET /courses/${slug}`]: () => F.course, 'GET /me/courses': () => F.myCourses }, USER);
    const d = await page('course').load(logged.api, m({ slug }));
    assert.equal(d.enrolled, true);
    assert.match(text(page('course').render(d, ctx, m({ slug }))), /Ir para o curso/);
  });

  it('curso: falha ao consultar matrículas não derruba a página', async () => {
    const slug = D('course').slug as string;
    const { api } = fakeApi({ [`GET /courses/${slug}`]: () => F.course, 'GET /me/courses': () => apiError(500, 'INTERNAL') }, USER);
    assert.equal((await page('course').load(api, m({ slug }))).enrolled, false);
  });

  it('confirmação de e-mail: sem token, token bom, token ruim, API fora', async () => {
    const none = fakeApi({});
    assert.equal((await page('verify-email').load(none.api, m())).ok, false);
    assert.equal(none.calls.length, 0);
    const good = fakeApi({ 'POST /auth/verify-email': (b) => ({ message: `E-mail confirmado ${b.token}` }) });
    assert.deepEqual(await page('verify-email').load(good.api, m({}, { token: 'T1' })), { ok: true, message: 'E-mail confirmado T1' });
    const bad = fakeApi({ 'POST /auth/verify-email': () => apiError(400, 'INVALID_TOKEN', 'Link inválido ou expirado.') });
    assert.deepEqual(await page('verify-email').load(bad.api, m({}, { token: 'T2' })), { ok: false, message: 'Link inválido ou expirado.' });
    const down = fakeApi({ 'POST /auth/verify-email': () => apiError(0, 'NETWORK', 'sem rede') });
    await assert.rejects(page('verify-email').load(down.api, m({}, { token: 'T3' })));
  });

  it('validação: normaliza o código; 404 vira "inexistente"; outros erros sobem', async () => {
    const ok = fakeApi({ 'GET /certificates/verify/ZT-AAAA-2222-BBBB': () => F.verifyValid });
    const d = await page('validate-code').load(ok.api, m({ code: ' zt-aaaa-2222-bbbb ' }));
    assert.equal(d.notFound, false);
    assert.equal(ok.calls[0]?.opts.auth, 'none');
    const miss = fakeApi({ 'GET /certificates/verify/ZT-X': () => apiError(404, 'NOT_FOUND', 'Certificado inexistente.') });
    assert.equal((await page('validate-code').load(miss.api, m({ code: 'zt-x' }))).notFound, true);
    const down = fakeApi({ 'GET /certificates/verify/ZT-X': () => apiError(500, 'INTERNAL') });
    await assert.rejects(page('validate-code').load(down.api, m({ code: 'zt-x' })));
  });

  it('avaliação: retoma tentativa em andamento, mostra resultado pela query, ignora tentativa alheia', async () => {
    const slug = 'meu-curso';
    const inProgress = { ...D('examOverview'), inProgressAttemptId: 'a1' };
    const a = fakeApi({ [`GET /me/courses/${slug}/exam`]: () => ({ data: inProgress }), 'GET /me/exam-attempts/a1': () => F.attemptInProgress });
    assert.equal((await page('exam').load(a.api, m({ slug }))).attempt.status, 'IN_PROGRESS');
    const b = fakeApi({ [`GET /me/courses/${slug}/exam`]: () => F.examAfter, 'GET /me/exam-attempts/a2': () => F.attemptPassed });
    assert.equal((await page('exam').load(b.api, m({ slug }, { tentativa: 'a2' }))).attempt.result.passed, true);
    const c = fakeApi({ [`GET /me/courses/${slug}/exam`]: () => F.examAfter, 'GET /me/exam-attempts/zz': () => apiError(404, 'NOT_FOUND') });
    assert.equal((await page('exam').load(c.api, m({ slug }, { tentativa: 'zz' }))).attempt, null);
    const d = fakeApi({ [`GET /me/courses/${slug}/exam`]: () => F.examAfter });
    assert.equal((await page('exam').load(d.api, m({ slug }))).attempt, null);
  });

  it('certificados junta emitidos e matrículas', async () => {
    const { api } = fakeApi({ 'GET /me/certificates': () => F.certificates, 'GET /me/courses': () => F.myCourses }, USER);
    const d = await page('certificates').load(api, m());
    assert.equal(d.certificates.length, 1);
    assert.equal(d.courses.length, 1);
  });
});

describe('páginas: renderização com respostas reais da API', () => {
  const cases: [string, () => any, Record<string, string>?, Record<string, string>?][] = [
    ['home', () => ({ courses: D('courses') })],
    ['catalog', () => ({ items: D('courses'), meta: F.courses.meta, categories: D('categories') })],
    ['course', () => ({ course: D('course'), enrolled: false })],
    ['login', () => null],
    ['register', () => null],
    ['privacy', () => null],
    ['forgot', () => null],
    ['reset', () => null, {}, { token: 'TOKEN' }],
    ['validate', () => null],
    ['validate-code', () => ({ code: 'ZT-AAAA-2222-BBBB', result: D('verifyValid'), notFound: false })],
    ['dashboard', () => ({ courses: D('myCourses') })],
    ['outline', () => D('outline')],
    ['lesson', () => ({ lesson: D('lesson'), slug: 'projetista-ftth' })],
    ['exam', () => ({ slug: 'projetista-ftth', overview: D('examOverview'), attempt: null })],
    ['certificates', () => ({ certificates: D('certificates'), courses: D('myCourses') })],
    ['orders', () => ({ orders: D('orders') })],
    ['order', () => ({ order: D('orderWithPix') })],
    ['profile', () => ({ me: D('me') })],
  ];
  for (const [name, data, params, query] of cases) {
    it(`${name}: tem título, h1 e nenhum "undefined"/"[object Object]"/"null" solto`, () => {
      const p = page(name);
      const out = text(p.render(data(), ctx, m(params, query)));
      assert.match(out, /<h1[ >]/, 'h1');
      for (const bad of ['undefined', '[object Object]', '>null<', 'NaN']) assert.ok(!out.includes(bad), `${name} contém ${bad}`);
      assert.ok(p.title(data(), m(params, query)).length > 2);
    });
  }

  // As páginas de suporte têm casos próprios em test/support.test.ts (dados reais da API de suporte).
  it('todas as páginas do roteador estão cobertas por um caso acima', () => {
    const covered = new Set(cases.map((c) => c[0]));
    for (const p of PAGES) if (!['verify-email', 'support', 'support-ticket'].includes(p.name) && !p.pattern.startsWith('/admin')) assert.ok(covered.has(p.name), `sem caso de renderização: ${p.name}`);
  });
});

describe('páginas: conteúdo hostil nunca vira HTML', () => {
  const evil = '<img src=x onerror=alert(1)><script>alert(2)</script>';
  const bad = (o: any) => JSON.parse(JSON.stringify(o).replaceAll('Projetista FTTH', evil).replaceAll('Maria', evil));
  const noRaw = (h: string) => {
    assert.ok(!h.includes('<img src=x'), 'img injetada');
    assert.ok(!h.includes('<script>alert'), 'script injetado');
    assert.ok(h.includes('&lt;img src=x'), 'o texto aparece escapado');
  };
  it('catálogo, curso, painel, aula, certificados, pedido e validação', () => {
    noRaw(text(page('catalog').render({ items: bad(D('courses')), meta: F.courses.meta, categories: [] }, ctx, m())));
    noRaw(text(page('course').render({ course: bad(D('course')), enrolled: false }, ctx, m())));
    noRaw(text(page('dashboard').render({ courses: bad(D('myCourses')) }, ctx, m())));
    noRaw(text(page('outline').render(bad(D('outline')), ctx, m())));
    noRaw(text(page('certificates').render({ certificates: bad(D('certificates')), courses: [] }, ctx, m())));
    noRaw(text(page('order').render({ order: bad(D('orderWithPix')) }, ctx, m())));
    noRaw(text(page('validate-code').render({ code: 'X', result: bad(D('verifyValid')), notFound: false }, ctx, m())));
  });
  it('conteúdo da aula e o código PIX também', () => {
    const lesson = { ...D('lesson'), content: `Texto\n\n${evil}`, title: evil };
    noRaw(text(page('lesson').render({ lesson, slug: 's' }, ctx, m())));
    const order = { ...D('orderWithPix') };
    order.payments = [{ ...order.payments[0], instructions: { pixCopyPaste: evil } }];
    noRaw(text(page('order').render({ order }, ctx, m())));
  });
  it('imagem de capa só com https; o resto vira a inicial do curso', () => {
    const c = { ...D('courses')[0], thumbnailUrl: 'javascript:alert(1)' };
    const out = text(page('home').render({ courses: [c] }, ctx, m()));
    assert.ok(!out.includes('javascript:'));
    const ok = text(page('home').render({ courses: [{ ...c, thumbnailUrl: 'https://img.exemplo.test/a.jpg' }] }, ctx, m()));
    assert.ok(ok.includes('src="https://img.exemplo.test/a.jpg"'));
  });
  it('o endereço do curso na URL é codificado', () => {
    const c = { ...D('courses')[0], slug: 'a b/c?d' };
    assert.ok(text(page('home').render({ courses: [c] }, ctx, m())).includes('/cursos/a%20b%2Fc%3Fd'));
  });
});

describe('páginas: regras de negócio na tela', () => {
  it('lição de vídeo avisa que o player ainda não existe (sem inventar reprodução)', () => {
    const out = text(page('lesson').render({ lesson: { ...D('lesson'), type: 'VIDEO', hasVideo: true, content: null }, slug: 's' }, ctx, m()));
    assert.match(out, /vídeo desta aula ainda não está disponível/);
    assert.ok(!out.includes('<video'));
  });
  it('avaliação em andamento mostra questões com rádios e sem gabarito', () => {
    const out = text(page('exam').render({ slug: 's', overview: D('examOverview'), attempt: D('attemptInProgress') }, ctx, m()));
    assert.equal((out.match(/type="radio"/g) ?? []).length, 4);
    assert.match(out, /data-form="exam-submit"/);
    assert.ok(!out.includes('isCorrect'));
  });
  it('avaliação: aprovado oferece o certificado; reprovado não; sem elegibilidade explica o motivo', () => {
    const pass = text(page('exam').render({ slug: 's', overview: D('examAfter'), attempt: D('attemptPassed') }, ctx, m()));
    assert.match(pass, /Aprovado/);
    assert.match(pass, /Emitir meu certificado/);
    const failed = { ...D('attemptPassed'), result: { ...D('attemptPassed').result, passed: false, grade: 5 } };
    const fail = text(page('exam').render({ slug: 's', overview: D('examAfter'), attempt: failed }, ctx, m()));
    assert.match(fail, /Não foi dessa vez/);
    assert.ok(!fail.includes('Emitir meu certificado'));
    const blocked = text(page('exam').render({ slug: 's', overview: { ...D('examOverview'), canStart: false, reason: 'NOT_ELIGIBLE' }, attempt: null }, ctx, m()));
    assert.match(blocked, /pelo menos 80%/);
    assert.ok(!blocked.includes('data-action="start-exam"'));
  });
  it('certificado revogado não oferece download; válido oferece', () => {
    const cert = D('certificates')[0];
    const revoked = text(page('certificates').render({ certificates: [{ ...cert, status: 'REVOKED', revokedAt: '2026-06-02T12:00:00Z' }], courses: [] }, ctx, m()));
    assert.ok(!revoked.includes('download-cert'));
    assert.match(revoked, /revogado/);
    assert.match(text(page('certificates').render({ certificates: [cert], courses: [] }, ctx, m())), /download-cert/);
  });
  it('validação pública: válido, revogado e inexistente; nunca CPF nem e-mail', () => {
    const v = text(page('validate-code').render({ code: 'X', result: D('verifyValid'), notFound: false }, ctx, m()));
    assert.match(v, /autêntico e válido/);
    const r = text(page('validate-code').render({ code: 'X', result: D('verifyRevoked'), notFound: false }, ctx, m()));
    assert.match(r, /autêntico, porém revogado/);
    assert.match(page('validate-code').render({ code: 'X', result: null, notFound: true }, ctx, m()).value, /Certificado inexistente/);
    for (const out of [v, r]) assert.ok(!/cpf|@|userId/i.test(out.replace(/Nunca|não mostra CPF nem e-mail/g, '')), 'vazou dado pessoal');
  });
  it('pedido pendente com PIX mostra o código e as ações; pago libera acesso', () => {
    const pending = text(page('order').render({ order: D('orderWithPix') }, ctx, m()));
    assert.match(pending, /Pague com PIX/);
    assert.match(pending, /data-pix/);
    assert.match(pending, /cancel-order/);
    const paid = text(page('order').render({ order: { ...D('orderWithPix'), status: 'PAID', payments: [] } }, ctx, m()));
    assert.match(paid, /acesso está liberado/);
  });
  it('pedido pendente sem pagamento oferece "Gerar PIX" (e só PIX: nada de boleto/cartão)', () => {
    const out = text(page('order').render({ order: D('orderCreated') }, ctx, m()));
    assert.match(out, /pay-pix/);
    assert.ok(!/boleto|cartão/i.test(out));
  });
  it('detalhe do curso gratuito oferece matrícula; pago oferece compra', () => {
    const free = { ...D('course'), price: { currency: 'BRL', amountCents: 0, fullCents: 0, promotional: null } };
    assert.match(text(page('course').render({ course: free, enrolled: false }, ctx, m())), /Matricular-se gratuitamente/);
    assert.match(text(page('course').render({ course: D('course'), enrolled: false }, ctx, m())), /Comprar curso/);
    assert.ok(text(page('course').render({ course: D('course'), enrolled: false }, ctx, m())).includes(`data-course-id="${D('course').id}"`));
  });
  it('o aviso de curso livre (sem equivalência MEC) aparece no detalhe', () => {
    assert.match(text(page('course').render({ course: D('course'), enrolled: false }, ctx, m())), /Não equivale a diploma reconhecido pelo MEC/);
  });
  it('login só aceita retorno interno e mostra os avisos de confirmação/redefinição', () => {
    const out = text(page('login').render(null, ctx, m({}, { next: '//malicioso.com', confirmado: '1', redefinida: '1' })));
    assert.ok(!out.includes('malicioso'));
    assert.match(out, /E-mail confirmado/);
    assert.match(out, /Senha alterada/);
  });
  it('catálogo vazio mostra estado vazio com saída; paginação aparece só com mais de uma página', () => {
    const empty = text(page('catalog').render({ items: [], meta: { page: 1, pageSize: 12, total: 0, totalPages: 1 }, categories: [] }, ctx, m()));
    assert.match(empty, /Nenhum curso encontrado/);
    assert.ok(!empty.includes('class="pager"'));
    const two = text(page('catalog').render({ items: D('courses'), meta: { page: 1, pageSize: 12, total: 20, totalPages: 2 }, categories: [] }, ctx, m({}, { q: 'a b' })));
    assert.match(two, /href="\/cursos\?q=a%20b&amp;page=2"/);
  });
});
