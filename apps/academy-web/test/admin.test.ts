import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ACTIONS } from '../src/client/actions.ts';
import { courseBody, reordered, salesCsv } from '../src/client/admin-actions.ts';
import { ApiError } from '../src/client/api.ts';
import { csvCell, csvRow, fromLocalInput, parseReais, reaisInput, splitLines, toLocalInput } from '../src/client/format.ts';
import { PAGES, pageByName } from '../src/client/pages.ts';
import { matchRoute, type Matched } from '../src/client/router.ts';
import { ROUTES } from '../src/client/pages.ts';
import { header } from '../src/client/shell.ts';
import type { ViewCtx } from '../src/client/views-public.ts';
import * as v from '../src/client/admin-views.ts';
import { apiError, appRoot, fakeApi } from './helpers.ts';

const AD: Record<string, any> = JSON.parse(readFileSync(join(appRoot, 'test', 'fixtures', 'admin.json'), 'utf8'));
const D = (k: string) => AD[k].data;
const ADMIN = { id: 'a1', name: 'Pessoa ADMIN', email: 'admin@exemplo.com.br', role: 'ADMIN' };
const SUPER = { ...ADMIN, role: 'SUPER_ADMIN' };
const ctx: ViewCtx = { user: ADMIN, siteUrl: 'https://zinidtech.com.br', academyUrl: 'https://cursos.zinidtech.com.br' };
const m = (params: Record<string, string> = {}, query: Record<string, string> = {}): Matched => ({ name: '', params, query, path: '/' });
const page = (n: string) => pageByName(n)!;
const text = (h: { value: string }): string => h.value;
const run = (name: string, api: any, form: Record<string, string> = {}, data: Record<string, string> = {}) => (ACTIONS[name] as any)({ api, form, data });

const course = D('courseAfterPublish');
const exam = D('exam');
const cases: [string, () => unknown, Record<string, string>?, Record<string, string>?][] = [
  ['admin-dashboard', () => ({ dashboard: D('dashboard') })],
  ['admin-reports', () => ({ report: D('report'), query: {} })],
  ['admin-audit', () => ({ items: D('audit'), meta: AD.audit.meta, query: {} })],
  ['admin-courses', () => ({ items: D('courses'), meta: AD.courses.meta, query: {}, categories: D('categories') })],
  ['admin-course-new', () => ({ categories: D('categories'), instructors: D('instructors') })],
  ['admin-course', () => ({ course, categories: D('categories'), instructors: D('instructors'), exam })],
  ['admin-exam', () => ({ course, exam }), { id: course.id }],
  ['admin-lesson', () => ({ lesson: D('lesson'), courseId: course.id })],
  ['admin-categories', () => ({ items: D('categories') })],
  ['admin-instructors', () => ({ items: D('instructors') })],
  ['admin-orders', () => ({ items: D('ordersPending'), meta: AD.ordersPending.meta, query: {} })],
  ['admin-order', () => ({ order: D('orderPending') })],
  ['admin-enrollments', () => ({ items: D('enrollments'), meta: AD.enrollments.meta, query: {}, courses: D('courses') })],
  ['admin-certificates', () => ({ items: [CERT], meta: { page: 1, totalPages: 1 }, query: {} })],
  ['admin-users', () => ({ items: D('users'), meta: AD.users.meta, query: {}, me: ADMIN })],
  ['admin-support', () => ({ items: D('supportAdminList'), meta: AD.supportAdminList.meta, query: {} })],
  ['admin-support-ticket', () => ({ ticket: D('supportAdmin') })],
];
// Forma do DTO admin de certificado (backend: adminCertificate).
const CERT = { id: 'c1', code: 'ZT-AAAA-BBBB-CCCC', courseId: 'x', courseTitle: 'Projetista FTTH', holderName: 'Maria da Silva', workloadHours: 40, status: 'ISSUED', issuedAt: '2026-01-01T12:00:00.000Z', completedAt: '2026-01-01T12:00:00.000Z', revokedAt: null, validationUrl: 'https://x/validar/ZT', userId: 'u1', revokedReason: null };

describe('administração: páginas', () => {
  it('todas exigem login, papel de administrador e não são indexadas', () => {
    const admin = PAGES.filter((p) => p.pattern.startsWith('/admin'));
    assert.ok(admin.length >= 17);
    for (const p of admin) {
      assert.equal(p.auth, true, p.name);
      assert.deepEqual([...(p.roles ?? [])].sort(), ['ADMIN', 'SUPER_ADMIN'], p.name);
      assert.equal(p.noindex, true, p.name);
    }
  });

  for (const [name, data, params, query] of cases) {
    it(`${name}: tem h1, menu lateral e nenhum "undefined" solto`, () => {
      const p = page(name);
      const out = text(p.render(data(), ctx, m(params, query)));
      assert.match(out, /<h1[ >]/, 'h1');
      assert.match(out, /Educacional \(Academy\)/);
      assert.match(out, /Atendimento/);
      assert.doesNotMatch(out, /Institucional|ZinidTech\)/, 'o painel da Academy não tem a administração do institucional');
      for (const bad of ['undefined', '[object Object]', '>null<', 'NaN']) assert.ok(!out.includes(bad), `${name} contém ${bad}`);
      assert.ok(p.title(data(), m(params, query)).length > 2);
    });
  }

  it('toda página de administração tem caso de renderização', () => {
    const covered = new Set(cases.map((c) => c[0]));
    for (const p of PAGES) if (p.pattern.startsWith('/admin')) assert.ok(covered.has(p.name), `sem caso: ${p.name}`);
  });

  it('rotas: /novo vem antes do :id', () => {
    assert.equal(matchRoute(ROUTES, '/admin/cursos/novo')?.name, 'admin-course-new');
    assert.equal(matchRoute(ROUTES, '/admin/suporte/abc')?.name, 'admin-support-ticket');
    assert.equal(matchRoute(ROUTES, '/admin/servicos'), null, 'serviços do institucional não existem na Academy');
    assert.equal(matchRoute(ROUTES, '/admin/cursos/abc/avaliacao')?.params.id, 'abc');
  });

  it('todas as ações e formulários das telas existem', () => {
    const src = ['admin-views.ts', 'admin-ui.ts'].map((f) => readFileSync(join(appRoot, 'src', 'client', f), 'utf8')).join('\n');
    const used = new Set([...src.matchAll(/data-(?:action|form)="([a-z-]+)"/g)].map((x) => x[1] as string));
    // actionButton('Texto', 'nome-da-acao', ...) e `data-form="..."` literais
    for (const x of src.matchAll(/actionButton\([^,]+,\s*'([a-z-]+)'/g)) used.add(x[1] as string);
    assert.ok(used.size >= 30, `só ${used.size} ações encontradas`);
    for (const name of used) assert.ok(name in ACTIONS, `ação sem implementação: ${name}`);
  });

  it('cabeçalho: só administradores veem o link "Administração"', () => {
    assert.match(text(header(ADMIN, '/', 'https://x.test')), /href="\/admin"/);
    assert.match(text(header(SUPER, '/', 'https://x.test')), /Administração/);
    assert.ok(!text(header({ ...ADMIN, role: 'STUDENT' }, '/', 'https://x.test')).includes('/admin'));
    assert.ok(!text(header({ ...ADMIN, role: 'INSTRUCTOR' }, '/', 'https://x.test')).includes('/admin'));
    assert.ok(!text(header(null, '/', 'https://x.test')).includes('/admin'));
  });
});

describe('administração: conteúdo da tela', () => {
  it('painel mostra os números com formatação brasileira e a definição de venda', () => {
    const out = text(page('admin-dashboard').render({ dashboard: D('dashboard') }, ctx, m()));
    for (const s of ['R$ 1.378,93', 'R$ 787,96', 'R$ 393,98', 'Projetista FTTH', 'Venda é um pedido pago']) assert.ok(out.includes(s), s);
  });

  it('relatório sem vendas mostra o estado vazio; com vendas, totais e CSV', () => {
    const empty = text(v.report({ report: D('report'), query: {} }));
    assert.match(empty, /Sem vendas no período/);
    const rep = { from: '2026-01-01', to: '2026-01-31', group: 'day', rows: [{ period: '2026-01-05', paidOrders: 2, revenueCents: 39398, refundedOrders: 0, refundedCents: 0 }], totals: { paidOrders: 2, revenueCents: 39398, refundedOrders: 0, refundedCents: 0 }, topCourses: [] };
    const out = text(v.report({ report: rep, query: {} }));
    assert.match(out, /05\/01\/2026/);
    assert.match(out, /R\$ 393,98/);
    assert.match(out, /data-action="export-sales-csv"/);
  });

  it('curso publicado oferece arquivar; rascunho oferece publicar; mostra o endereço imutável', () => {
    const pub = text(v.courseEdit({ course, categories: D('categories'), instructors: [], exam: null }));
    assert.match(pub, /data-action="course-archive"/);
    assert.doesNotMatch(pub, /data-action="course-publish"/);
    assert.match(pub, /não muda depois de criado/);
    assert.match(pub, /Criar avaliação/);
    const draft = text(v.courseEdit({ course: D('courseDraftOnly'), categories: D('categories'), instructors: [], exam: null }));
    assert.match(draft, /data-action="course-publish"/);
    assert.match(draft, /Ainda não há módulos/);
  });

  it('o formulário do curso preenche preço em reais e seleciona a categoria', () => {
    const out = text(v.courseEdit({ course, categories: D('categories'), instructors: [], exam: null }));
    assert.match(out, /name="price"[^>]*value="196,99"/);
    assert.match(out, /<option value="[0-9a-f-]+" selected>/);
  });

  it('aulas: subir/descer aparecem só onde fazem sentido', () => {
    const out = text(v.courseEdit({ course, categories: D('categories'), instructors: [], exam: null }));
    assert.equal((out.match(/data-action="move-lesson"[^>]*data-dir="-1"/g) ?? []).length, 1, 'a 1ª aula não sobe');
    assert.equal((out.match(/data-action="move-lesson"[^>]*data-dir="1"/g) ?? []).length, 1, 'a última aula não desce');
  });

  it('avaliação: gabarito visível ao administrador; publicada com tentativas trava edição', () => {
    const out = text(v.examEdit({ course, exam }));
    assert.match(out, /✓ dB/);
    assert.match(out, /Publicar avaliação/);
    const locked = text(v.examEdit({ course, exam: { ...exam, status: 'PUBLISHED', contentLocked: true, attemptCount: 2 } }));
    assert.match(locked, /Já existem tentativas/);
    assert.doesNotMatch(locked, /Nova questão/);
    assert.doesNotMatch(locked, /Apagar questão/);
  });

  it('pedido: pendente permite cancelar; pago permite reembolso com aviso de que não devolve dinheiro', () => {
    const pending = text(v.orderDetail({ order: D('orderPending') }));
    assert.match(pending, /data-action="admin-order-cancel"/);
    assert.doesNotMatch(pending, /admin-order-refund/);
    const paid = text(v.orderDetail({ order: { ...D('orderPending'), status: 'PAID', paidAt: '2026-01-02T00:00:00.000Z' } }));
    assert.match(paid, /data-form="admin-order-refund"/);
    assert.match(paid, /não devolve dinheiro/);
  });

  it('matrículas: ações dependem da situação; ativa vencida pela data é sinalizada', () => {
    const base = D('enrollments')[0];
    const out = (e: object) => text(v.enrollments({ items: [{ ...base, ...e }], meta: { page: 1, totalPages: 1 }, query: {}, courses: [] }));
    assert.match(out({ status: 'ACTIVE' }), /data-status="SUSPENDED"/);
    assert.match(out({ status: 'SUSPENDED' }), /Reativar/);
    assert.doesNotMatch(out({ status: 'CANCELLED' }), /enrollment-status/);
    assert.match(out({ status: 'ACTIVE', hasAccess: false }), /Vencida pela data/);
  });

  it('usuários: só SUPER_ADMIN vê a troca de papel; ninguém age sobre si mesmo; CPF não aparece', () => {
    const items = [{ ...D('users')[0], id: 'a1' }, { ...D('user'), id: 'u9' }];
    const as = (me: any) => text(v.users({ items, meta: { page: 1, totalPages: 1 }, query: {}, me }));
    assert.doesNotMatch(as(ADMIN), /data-form="user-role"/);
    assert.match(as(SUPER), /data-form="user-role"/);
    const out = as(ADMIN);
    assert.match(out, /Você/);
    assert.match(out, /data-id="u9"/);
    assert.doesNotMatch(out, /data-id="a1"/);
    assert.ok(!/cpf/i.test(out.replace('CPF nunca aparece aqui', '')), 'sem CPF');
  });

  it('painel: mostra o card de suporte e nenhum número do institucional', () => {
    const out = text(page('admin-dashboard').render({ dashboard: D('dashboard') }, ctx, m()));
    assert.match(out, /Pedidos aguardando a equipe/);
    assert.match(out, /href="\/admin\/suporte\?status=OPEN"/);
    assert.doesNotMatch(out, /Mensagens novas|Formulário de contato/);
  });

  it('suporte (equipe): lista com aluno e situação; pedido aberto tem resposta e encerrar; encerrado só reabre', () => {
    const list = text(v.supportList({ items: D('supportAdminList'), meta: { page: 1, totalPages: 1 }, query: {} }));
    assert.match(list, /Pessoa STUDENT/);
    assert.match(list, /aluno@exemplo\.com\.br/);
    assert.match(list, /Respondido/);
    const open = text(v.supportTicket({ ticket: D('supportAdmin') }));
    assert.match(open, /data-form="admin-support-reply"/);
    assert.match(open, /data-action="admin-support-status"[^>]*data-status="CLOSED"/);
    assert.match(open, /data-confirm=/, 'encerrar pede segundo clique');
    assert.match(open, /não envia aviso por e-mail ao aluno/);
    assert.match(open, /Equipe/);
    assert.match(open, /Aluno/);
    const closed = text(v.supportTicket({ ticket: D('supportAdminClosed') }));
    assert.doesNotMatch(closed, /data-form="admin-support-reply"/);
    assert.match(closed, /data-status="OPEN"/);
    assert.match(closed, /Reabrir pedido/);
  });

  it('suporte (equipe): ações usam as rotas certas; resposta vazia é recusada sem chamar a API', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/support/tickets/t1/messages': () => ({}), 'PATCH /admin/support/tickets/t1': () => ({}) }, ADMIN);
    assert.deepEqual(await run('admin-support-reply', api, { message: '  Resolvido.  ' }, { id: 't1' }), { reload: true });
    assert.deepEqual(calls[0]?.body, { message: 'Resolvido.' });
    assert.deepEqual(await run('admin-support-status', api, {}, { id: 't1', status: 'CLOSED' }), { reload: true });
    assert.deepEqual(calls[1]?.body, { status: 'CLOSED' });
    await assert.rejects(run('admin-support-reply', api, { message: '   ' }, { id: 't1' }), (e: ApiError) => e.fields.message !== undefined);
    assert.equal(calls.length, 2);
  });

  it('suporte (equipe): carrega a lista com 20 por página e só os filtros preenchidos', async () => {
    const { api, calls } = fakeApi({ 'GET /admin/support/tickets': () => ({ data: [], meta: { page: 1, totalPages: 1 } }) }, ADMIN);
    await page('admin-support').load(api, m({}, { status: 'OPEN', category: '' }));
    assert.deepEqual((calls[0]?.opts as any)?.query, { status: 'OPEN', pageSize: 20 });
  });
});

describe('administração: conteúdo hostil nunca vira HTML', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const tryAll = (): string[] => {
    const out: string[] = [];
    out.push(text(v.courses({ items: [{ ...D('courses')[0], title: evil }], meta: { page: 1, totalPages: 1 }, query: { q: evil }, categories: [] })));
    out.push(text(v.courseEdit({ course: { ...course, title: evil, shortDescription: evil, description: evil }, categories: D('categories'), instructors: [], exam: null })));
    out.push(text(v.audit({ items: [{ ...D('audit')[0], action: evil, metadata: { x: evil } }], meta: { page: 1, totalPages: 1 }, query: { action: evil } })));
    out.push(text(v.supportList({ items: [{ ...D('supportAdminList')[0], subject: evil, student: { name: evil, email: evil } }], meta: { page: 1, totalPages: 1 }, query: { status: evil } })));
    out.push(text(v.supportTicket({ ticket: { ...D('supportAdmin'), subject: evil, student: { name: evil, email: evil }, messages: [{ id: 'm', fromStaff: false, body: evil, createdAt: '2026-01-01T12:00:00.000Z' }] } })));
    out.push(text(v.examEdit({ course, exam: { ...exam, questions: [{ ...exam.questions[0], statement: evil }] } })));
    out.push(text(v.users({ items: [{ ...D('user'), name: evil, email: evil }], meta: { page: 1, totalPages: 1 }, query: { q: evil }, me: ADMIN })));
    out.push(text(v.certificates({ items: [{ ...CERT, holderName: evil, courseTitle: evil, status: 'REVOKED', revokedReason: evil }], meta: { page: 1, totalPages: 1 }, query: { code: evil } })));
    return out;
  };
  it('tags, atributos e handlers vindos da API ou da URL saem escapados', () => {
    for (const out of tryAll()) {
      assert.ok(!out.includes('<img src=x'), 'tag solta');
      assert.ok(!/onerror=alert\(1\)>/.test(out.replace(/&lt;img src=x onerror=alert\(1\)&gt;/g, '')), 'handler solto');
    }
  });
});

describe('administração: carregamento de dados', () => {
  it('relatório repassa só os filtros preenchidos', async () => {
    const { api, calls } = fakeApi({ 'GET /admin/reports/sales': () => AD.report }, ADMIN);
    const d = await page('admin-reports').load(api, m({}, { from: '2026-01-01', to: '', groupBy: 'month', lixo: 'x' }));
    assert.deepEqual(calls[0]?.opts.query, { from: '2026-01-01', groupBy: 'month' });
    assert.equal(d.report.group, 'day');
  });

  it('relatório com período inválido (422) mostra o aviso e mantém o filtro; outros erros sobem', async () => {
    const bad = fakeApi({ 'GET /admin/reports/sales': () => apiError(422, 'VALIDATION_ERROR', 'Dados inválidos', { errors: { to: 'A data final não pode ser anterior à inicial.' } }) }, ADMIN);
    const d = await page('admin-reports').load(bad.api, m({}, { from: '2026-02-01', to: '2026-01-01' }));
    assert.equal(d.report, null);
    const out = text(page('admin-reports').render(d, ctx, m()));
    assert.match(out, /não pode ser anterior/);
    assert.match(out, /name="from" value="2026-02-01"/);
    assert.match(out, /<h1[ >]/);
    const down = fakeApi({ 'GET /admin/reports/sales': () => apiError(500, 'INTERNAL') }, ADMIN);
    await assert.rejects(page('admin-reports').load(down.api, m()));
  });

  it('listas pedem 20 por página e filtros conhecidos', async () => {
    const { api, calls } = fakeApi({ 'GET /admin/orders': () => AD.ordersPending }, ADMIN);
    const d = await page('admin-orders').load(api, m({}, { status: 'PENDING', page: '2', x: 'y' }));
    assert.deepEqual(calls[0]?.opts.query, { status: 'PENDING', page: '2', pageSize: 20 });
    assert.equal(d.items.length, 1);
  });

  it('curso sem avaliação (404) carrega com exam=null; outros erros sobem', async () => {
    const id = course.id;
    const base = { [`GET /admin/courses/${id}`]: () => AD.courseAfterPublish, 'GET /admin/categories': () => AD.categories, 'GET /admin/instructors': () => AD.instructors };
    const none = fakeApi({ ...base, [`GET /admin/courses/${id}/exam`]: () => apiError(404, 'NOT_FOUND') }, ADMIN);
    assert.equal((await page('admin-course').load(none.api, m({ id }))).exam, null);
    const down = fakeApi({ ...base, [`GET /admin/courses/${id}/exam`]: () => apiError(500, 'INTERNAL') }, ADMIN);
    await assert.rejects(page('admin-course').load(down.api, m({ id })));
  });

  it('auditoria e usuários usam as rotas certas', async () => {
    const { api, calls } = fakeApi({ 'GET /admin/audit-logs': () => AD.audit, 'GET /users': () => AD.users }, ADMIN);
    await page('admin-audit').load(api, m({}, { action: 'catalog.course_published' }));
    await page('admin-users').load(api, m({}, { q: 'ana', role: 'STUDENT' }));
    assert.deepEqual(calls.map((c) => c.key), ['GET /admin/audit-logs', 'GET /users']);
    assert.deepEqual(calls[1]?.opts.query, { q: 'ana', role: 'STUDENT', pageSize: 20 });
  });
});

describe('administração: formatos', () => {
  it('parseReais aceita formas brasileiras e recusa o resto, sem ponto flutuante', () => {
    const ok: [string, number][] = [['197', 19700], ['197,5', 19750], ['197,50', 19750], ['1.970,00', 197000], ['R$ 196,99', 19699], ['0', 0], ['0,01', 1], ['  12  ', 1200], ['10.000.000,00', 1000000000]];
    for (const [s, c] of ok) assert.equal(parseReais(s), c, s);
    for (const bad of ['', ' ', 'abc', '1,234', '1.97', '-5', '1,5,0', '12.34,5', '١٢', '1e3', '9999999999999999999,00']) assert.equal(parseReais(bad), null, bad);
    assert.equal(parseReais(undefined), null);
    assert.equal(parseReais('19,99'), 1999, 'sem erro de arredondamento');
  });
  it('reaisInput é o inverso de parseReais', () => {
    for (const c of [0, 1, 99, 100, 19699, 1000000]) assert.equal(parseReais(reaisInput(c)), c);
    assert.equal(reaisInput(null), '');
  });
  it('datas locais: Brasília é UTC−3 nos dois sentidos', () => {
    assert.equal(fromLocalInput('2026-06-01T09:00'), '2026-06-01T12:00:00.000Z');
    assert.equal(toLocalInput('2026-06-01T12:00:00.000Z'), '2026-06-01T09:00');
    assert.equal(fromLocalInput('2026-06-01T01:30'), '2026-06-01T04:30:00.000Z');
    assert.equal(toLocalInput(fromLocalInput('2026-12-31T23:59')), '2026-12-31T23:59');
    assert.equal(fromLocalInput(''), null);
    assert.equal(fromLocalInput('amanhã'), null);
    assert.equal(fromLocalInput('2026-13-45T99:99'), null);
    assert.equal(toLocalInput(null), '');
    assert.equal(toLocalInput('lixo'), '');
  });
  it('splitLines remove linhas vazias e espaços', () => {
    assert.deepEqual(splitLines('  a \r\n\n b\n   \nc'), ['a', 'b', 'c']);
    assert.deepEqual(splitLines(undefined), []);
  });
  it('CSV: aspas, separador e contra injeção de fórmula', () => {
    assert.equal(csvCell('a;b'), '"a;b"');
    assert.equal(csvCell('diz "oi"'), '"diz ""oi"""');
    assert.equal(csvCell('=HYPERLINK("http://x")'), `"'=HYPERLINK(""http://x"")"`);
    for (const f of ['=1+1', '+cmd', '-cmd', '@SUM(A1)', '\tx']) assert.ok(csvCell(f).startsWith("'") || csvCell(f).startsWith('"\''), f);
    assert.equal(csvCell(-5), '-5', 'número negativo legítimo');
    assert.equal(csvCell(null), '');
    assert.equal(csvRow(['a', 1, null]), 'a;1;');
  });
});

describe('administração: ações', () => {
  it('filtro monta a URL só com o que foi preenchido', async () => {
    const r = await run('admin-filter', fakeApi({}).api, { q: ' fibra ', status: '', role: 'STUDENT' }, { base: '/admin/alunos' });
    assert.deepEqual(r, { redirect: '/admin/alunos?q=fibra&role=STUDENT' });
    assert.deepEqual(await run('admin-filter', fakeApi({}).api, {}, { base: '/admin/pedidos' }), { redirect: '/admin/pedidos' });
  });

  it('curso: preço em reais vira centavos, promoção em horário de Brasília, acesso temporário', () => {
    const form = { title: ' Curso X ', shortDescription: 'Um resumo bom', description: '', categoryId: 'c1', instructorId: '', level: 'ADVANCED', workloadHours: '40', price: '196,99', promoPrice: '99,90', promoStart: '2026-06-01T00:00', promoEnd: '2026-06-30T23:59', accessType: 'TEMPORARY', accessDays: '365', thumbnailUrl: '' };
    assert.deepEqual(courseBody(form, false), {
      title: 'Curso X', shortDescription: 'Um resumo bom', description: null, categoryId: 'c1', instructorId: null, level: 'ADVANCED', workloadHours: 40, priceCents: 19699, accessType: 'TEMPORARY', accessDays: 365, thumbnailUrl: null,
      promo: { priceCents: 9990, startsAt: '2026-06-01T03:00:00.000Z', endsAt: '2026-07-01T02:59:00.000Z' },
    });
  });

  it('curso: sem promoção, ao criar não envia; ao editar envia null (remove). Vitalício zera os dias', () => {
    const form = { title: 'Curso X', shortDescription: 'Um resumo bom', categoryId: 'c1', workloadHours: '10', price: '0', accessType: 'LIFETIME', accessDays: '30' };
    assert.ok(!('promo' in courseBody(form, false)));
    assert.equal(courseBody(form, true).promo, null);
    assert.equal(courseBody(form, true).accessDays, null);
    assert.equal(courseBody(form, true).priceCents, 0);
  });

  it('curso: valores inválidos viram erro no campo certo, sem chamar a API', async () => {
    const { api, calls } = fakeApi({}, ADMIN);
    const form = { title: 'Curso X', shortDescription: 'Um resumo bom', categoryId: 'c1', workloadHours: '10', price: 'barato' };
    await assert.rejects(run('admin-course-create', api, form), (e: ApiError) => e.fields.price !== undefined);
    await assert.rejects(run('admin-course-create', api, { ...form, price: '10', workloadHours: 'dez' }), (e: ApiError) => e.fields.workloadHours !== undefined);
    await assert.rejects(run('admin-course-create', api, { ...form, price: '10', promoPrice: '5', promoStart: 'ontem' }), (e: ApiError) => e.fields.promoStart !== undefined);
    assert.equal(calls.length, 0);
  });

  it('curso: erro do servidor em priceCents aparece no campo "price"', async () => {
    const { api } = fakeApi({ 'POST /admin/courses': () => apiError(422, 'VALIDATION_ERROR', 'Dados inválidos', { errors: { priceCents: 'O valor máximo é 10000000.', 'promo.endsAt': 'Fim antes do início.', title: 'curto' } }) }, ADMIN);
    await assert.rejects(run('admin-course-create', api, { title: 'x', shortDescription: 'y', categoryId: 'c', workloadHours: '1', price: '1' }), (e: ApiError) => e.fields.price !== undefined && e.fields.promoEnd !== undefined && e.fields.title !== undefined && e.fields.priceCents === undefined);
  });

  it('curso criado leva para a tela do curso', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/courses': () => ({ id: 'novo/id' }) }, ADMIN);
    const r = await run('admin-course-create', api, { title: 'Curso X', shortDescription: 'Um resumo bom', categoryId: 'c1', workloadHours: '10', price: '10' });
    assert.deepEqual(r, { redirect: '/admin/cursos/novo%2Fid' });
    assert.equal(calls[0]?.body.priceCents, 1000);
  });

  it('reordenar: troca vizinhos e recusa fora dos limites', () => {
    assert.deepEqual(reordered('a,b,c', 'b', '-1'), ['b', 'a', 'c']);
    assert.deepEqual(reordered('a,b,c', 'b', '1'), ['a', 'c', 'b']);
    assert.throws(() => reordered('a,b,c', 'a', '-1'));
    assert.throws(() => reordered('a,b,c', 'c', '1'));
    assert.throws(() => reordered('a,b,c', 'z', '1'));
    assert.throws(() => reordered('', 'a', '1'));
  });

  it('mover aula manda todos os ids na nova ordem; mover módulo idem', async () => {
    const { api, calls } = fakeApi({ 'PUT /admin/modules/m1/lessons/order': () => ({}), 'PUT /admin/courses/c1/modules/order': () => ({}) }, ADMIN);
    assert.deepEqual(await run('move-lesson', api, {}, { moduleId: 'm1', id: 'l2', dir: '-1', ids: 'l1,l2,l3' }), { reload: true });
    assert.deepEqual(calls[0]?.body, { ids: ['l2', 'l1', 'l3'] });
    await run('move-module', api, {}, { courseId: 'c1', id: 'x', dir: '1', ids: 'x,y' });
    assert.deepEqual(calls[1]?.body, { ids: ['y', 'x'] });
  });

  it('aula: salva com checkboxes como booleanos e texto vazio como null', async () => {
    const { api, calls } = fakeApi({ 'PATCH /admin/lessons/l1': () => ({}) }, ADMIN);
    await run('admin-lesson-save', api, { title: 'Aula 1', description: '', type: 'TEXT', videoRef: '', content: 'Texto', durationSeconds: '600', status: 'PUBLISHED', isRequired: 'on' }, { id: 'l1' });
    assert.deepEqual(calls[0]?.body, { title: 'Aula 1', description: null, type: 'TEXT', videoRef: null, content: 'Texto', durationSeconds: 600, isRequired: true, isFreePreview: false, status: 'PUBLISHED' });
  });

  it('nova aula nasce como rascunho e abre a edição com a volta para o curso', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/modules/m1/lessons': () => ({ id: 'l9' }) }, ADMIN);
    const r = await run('admin-lesson-add', api, { title: 'Aula nova', type: 'VIDEO' }, { moduleId: 'm1', courseId: 'c1' });
    assert.deepEqual(calls[0]?.body, { title: 'Aula nova', type: 'VIDEO', status: 'DRAFT' });
    assert.deepEqual(r, { redirect: '/admin/aulas/l9?curso=c1' });
  });

  it('questão: exige 2 alternativas e uma correta preenchida; manda só as preenchidas', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/exams/e1/questions': () => ({}), 'PUT /admin/questions/q1': () => ({}) }, ADMIN);
    const data = { examId: 'e1', questionId: '' };
    await assert.rejects(run('admin-question-save', api, { statement: 'Pergunta?', opt0: 'só uma', correct: '0' }, data), (e: ApiError) => e.fields.options !== undefined);
    await assert.rejects(run('admin-question-save', api, { statement: 'Pergunta?', opt0: 'a', opt1: 'b', correct: '3' }, data), (e: ApiError) => e.fields.options !== undefined);
    assert.equal(calls.length, 0);
    await run('admin-question-save', api, { statement: ' Pergunta? ', opt0: 'a', opt1: '', opt2: 'c', correct: '2', weight: '1,5' }, data);
    assert.deepEqual(calls[0]?.body, { statement: 'Pergunta?', weight: 1.5, options: [{ text: 'a', isCorrect: false }, { text: 'c', isCorrect: true }] });
    await run('admin-question-save', api, { statement: 'Pergunta?', opt0: 'a', opt1: 'b', correct: '0' }, { examId: 'e1', questionId: 'q1' });
    assert.equal(calls[1]?.key, 'PUT /admin/questions/q1');
  });

  it('avaliação: criar e salvar convertem nota com vírgula e vazios em null (sem limite)', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/courses/c1/exam': () => ({}), 'PATCH /admin/exams/e1': () => ({}) }, ADMIN);
    await run('admin-exam-create', api, { title: 'Final', description: '', passingGrade: '7,5', maxAttempts: '', timeLimitMinutes: '60' }, { courseId: 'c1' });
    assert.deepEqual(calls[0]?.body, { title: 'Final', description: null, passingGrade: 7.5, maxAttempts: null, timeLimitMinutes: 60 });
    await assert.rejects(run('admin-exam-save', api, { title: 'F', passingGrade: 'sete' }, { id: 'e1' }), (e: ApiError) => e.fields.passingGrade !== undefined);
  });

  it('reembolso: motivo opcional; cancelamento e liberação usam as rotas certas', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/orders/o1/refund': () => ({}), 'POST /admin/orders/o1/cancel': () => ({}), 'POST /admin/enrollments': () => ({}), 'PATCH /admin/enrollments/e1': () => ({}) }, ADMIN);
    await run('admin-order-refund', api, { reason: '  ' }, { id: 'o1' });
    await run('admin-order-refund', api, { reason: ' pediu ' }, { id: 'o1' });
    assert.deepEqual([calls[0]?.body, calls[1]?.body], [{}, { reason: 'pediu' }]);
    await run('admin-order-cancel', api, {}, { id: 'o1' });
    await run('admin-enrollment-grant', api, { userId: ' u1 ', courseId: 'c1', accessType: 'TEMPORARY', accessDays: '90' });
    assert.deepEqual(calls[3]?.body, { userId: 'u1', courseId: 'c1', accessType: 'TEMPORARY', accessDays: 90 });
    await run('admin-enrollment-grant', api, { userId: 'u1', courseId: 'c1', accessType: '', accessDays: '90' });
    assert.deepEqual(calls[4]?.body, { userId: 'u1', courseId: 'c1' });
    await run('enrollment-status', api, {}, { id: 'e1', status: 'CANCELLED' });
    assert.deepEqual(calls[5]?.body, { status: 'CANCELLED' });
  });

  it('certificado: PDF com nome seguro; revogação exige motivo do servidor', async () => {
    const { api, calls } = fakeApi({ 'POST /admin/certificates/c1/revoke': () => ({}) }, ADMIN);
    const r = await run('admin-cert-pdf', api, {}, { id: 'c1', code: 'ZT-AAAA-BBBB-CCCC' });
    assert.equal(r.download.filename, 'certificado-ZT-AAAA-BBBB-CCCC.pdf');
    assert.equal((await run('admin-cert-pdf', api, {}, { id: 'c1', code: '../../x' })).download.filename, 'certificado.pdf');
    await run('admin-cert-revoke', api, { reason: ' Fraude ' }, { id: 'c1' });
    assert.deepEqual(calls.at(-1)?.body, { reason: 'Fraude' });
  });

  it('usuário: status e papel vão para as rotas /users', async () => {
    const { api, calls } = fakeApi({ 'PATCH /users/u1/status': () => ({}), 'PATCH /users/u1/role': () => ({}) }, SUPER);
    await run('user-status', api, {}, { id: 'u1', status: 'SUSPENDED' });
    await run('user-role', api, { role: 'INSTRUCTOR' }, { id: 'u1' });
    assert.deepEqual(calls.map((c) => c.body), [{ status: 'SUSPENDED' }, { role: 'INSTRUCTOR' }]);
  });

  it('CSV de vendas: BOM, ponto e vírgula, vírgula decimal e título de curso hostil neutralizado', () => {
    const csv = salesCsv({ rows: [{ period: '2026-01-05', paidOrders: 2, revenueCents: 39398, refundedOrders: 1, refundedCents: 5 }], totals: { paidOrders: 2, revenueCents: 39398, refundedOrders: 1, refundedCents: 5 }, topCourses: [{ title: '=CMD()', sales: 2, revenueCents: 39398 }] });
    assert.ok(csv.startsWith('﻿Período;'));
    assert.match(csv, /2026-01-05;2;393,98;1;0,05/);
    assert.match(csv, /'=CMD\(\);2;393,98/);
    assert.ok(csv.includes('\r\n'));
  });

  it('exportar CSV baixa o arquivo com nome do período', async () => {
    const { api, calls } = fakeApi({ 'GET /admin/reports/sales': () => AD.report }, ADMIN);
    const r = await run('export-sales-csv', api, {}, { from: '2026-01-01', to: '2026-01-31', group: 'day' });
    assert.equal(r.download.filename, 'vendas-2026-01-01-a-2026-01-31.csv');
    assert.deepEqual(calls[0]?.opts.query, { from: '2026-01-01', to: '2026-01-31', groupBy: 'day' });
    assert.match(await r.download.blob.text(), /Período;Vendas pagas/);
  });
});
