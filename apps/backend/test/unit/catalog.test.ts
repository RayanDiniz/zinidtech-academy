import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { effectivePrice } from '../../src/modules/catalog/pricing.ts';
import { slugify } from '../../src/modules/catalog/schema.ts';
import { computeProgress } from '../../src/modules/learning/progress.ts';
import { data, errs, req, setup } from '../helpers/api.ts';

describe('regras puras', () => {
  it('preço efetivo: promoção só vale dentro da janela (início inclusivo, fim exclusivo)', () => {
    const c = { priceCents: 10000, currency: 'BRL', promo: { priceCents: 7000, startsAt: new Date('2026-01-10T00:00:00Z'), endsAt: new Date('2026-01-20T00:00:00Z') } };
    assert.equal(effectivePrice(c, new Date('2026-01-09T23:59:59Z')).amountCents, 10000);
    assert.equal(effectivePrice(c, new Date('2026-01-10T00:00:00Z')).amountCents, 7000);
    assert.equal(effectivePrice(c, new Date('2026-01-19T23:59:59Z')).promotional?.endsAt, '2026-01-20T00:00:00.000Z');
    assert.equal(effectivePrice(c, new Date('2026-01-20T00:00:00Z')).amountCents, 10000);
    assert.equal(effectivePrice({ ...c, promo: { priceCents: 0, startsAt: null, endsAt: null } }, new Date()).amountCents, 0);
    assert.equal(effectivePrice({ ...c, promo: null }, new Date()).promotional, null);
    assert.equal(effectivePrice(c, new Date('2026-01-15T00:00:00Z')).fullCents, 10000);
  });

  it('progresso: percentual para baixo, 80% exato libera, 79,9% não, sem conteúdo nunca libera', () => {
    assert.deepEqual(computeProgress(5, 4), { requiredTotal: 5, requiredCompleted: 4, percent: 80, requiredPercent: 80, eligibleForExam: true });
    assert.equal(computeProgress(5, 3).eligibleForExam, false);
    assert.equal(computeProgress(9, 7).percent, 77);
    assert.equal(computeProgress(9, 7).eligibleForExam, false);
    assert.equal(computeProgress(1000, 799).eligibleForExam, false);
    assert.equal(computeProgress(1000, 800).eligibleForExam, true);
    assert.equal(computeProgress(3, 2).percent, 66);
    assert.equal(computeProgress(3, 3).percent, 100);
    assert.deepEqual(computeProgress(0, 0), { requiredTotal: 0, requiredCompleted: 0, percent: 0, requiredPercent: 80, eligibleForExam: false });
    assert.equal(computeProgress(3, 99).percent, 100, 'nunca passa de 100');
    assert.equal(computeProgress(3, -2).percent, 0);
  });

  it('slugify remove acentos e símbolos', () => {
    assert.equal(slugify('Segurança da Informação'), 'seguranca-da-informacao');
    assert.equal(slugify('  C++ & Redes!! '), 'c-redes');
    assert.equal(slugify('!!!'), '');
  });
});

describe('administração de cursos', () => {
  it('exige papel administrativo: 401 sem token, 403 para aluno', async () => {
    const { h, S } = await setup();
    for (const [m, p] of [['GET', '/admin/courses'], ['POST', '/admin/courses'], ['GET', '/admin/categories'], ['POST', '/admin/instructors']] as const) {
      assert.equal((await req(h, m, p, m === 'POST' ? {} : undefined)).status, 401, `${m} ${p}`);
      assert.equal((await req(h, m, p, m === 'POST' ? {} : undefined, S)).status, 403, `${m} ${p}`);
    }
  });

  it('cria em rascunho com slug gerado do título, audita e devolve o curso completo', async () => {
    const { h, A, course } = await setup();
    const c = await course({ title: 'Segurança da Informação Básica' });
    assert.equal(c.slug, 'seguranca-da-informacao-basica');
    const r = await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A);
    assert.equal(data(r).status, 'DRAFT');
    assert.equal(data(r).publishedAt, null);
    assert.deepEqual(data(r).access, { type: 'LIFETIME', days: null });
    assert.deepEqual(data(r).modules, []);
    assert.ok(h.audit.actions().includes('catalog.course_created'));
  });

  it('valida cada campo (422 com mensagens) e rejeita campos desconhecidos', async () => {
    const { h, A, cat } = await setup();
    const bad = await req(h, 'POST', '/admin/courses', { title: 'x', shortDescription: 'curto', categoryId: 'nao-uuid', workloadHours: 0, priceCents: -1, thumbnailUrl: 'http://x.com/a.png', level: 'EXPERT', status: 'PUBLISHED' }, A);
    assert.equal(bad.status, 422);
    assert.deepEqual(Object.keys(errs(bad)).sort(), ['categoryId', 'level', 'priceCents', 'shortDescription', 'status', 'thumbnailUrl', 'title', 'workloadHours']);
    assert.equal(errs(bad).status, 'Campo não reconhecido.');
    const empty = await req(h, 'POST', '/admin/courses', {}, A);
    assert.equal(errs(empty).title, 'Campo obrigatório.');
    assert.equal((await req(h, 'POST', '/admin/courses', { title: 'Curso X', shortDescription: 'Resumo longo o bastante', categoryId: cat.id, workloadHours: 1, priceCents: 1.5 }, A)).status, 422);
  });

  it('regras entre campos: prazo só no acesso temporário; promoção menor que o preço; janela coerente', async () => {
    const { h, A, cat } = await setup();
    const base = { title: 'Curso Teste', shortDescription: 'Resumo do curso de teste', categoryId: cat.id, workloadHours: 5, priceCents: 10000 };
    const post = (extra: Record<string, unknown>) => req(h, 'POST', '/admin/courses', { ...base, slug: `c-${Math.random().toString(36).slice(2, 8)}`, ...extra }, A);
    assert.equal(errs(await post({ accessType: 'TEMPORARY' })).accessDays, 'Informe o prazo em dias (ex.: 30, 90, 180, 365 ou personalizado).');
    assert.equal(errs(await post({ accessType: 'LIFETIME', accessDays: 30 })).accessDays, 'Acesso vitalício não tem prazo.');
    assert.equal((await post({ accessType: 'TEMPORARY', accessDays: 90 })).status, 201);
    assert.equal((await post({ accessType: 'TEMPORARY', accessDays: 45 })).status, 201, 'prazo personalizado');
    assert.equal((await post({ accessType: 'TEMPORARY', accessDays: 5000 })).status, 422);
    assert.ok(errs(await post({ promo: { priceCents: 10000 } }))['promo.priceCents']);
    assert.ok(errs(await post({ promo: { priceCents: 5000, startsAt: '2026-02-01T00:00:00Z', endsAt: '2026-01-01T00:00:00Z' } }))['promo.endsAt']);
    assert.equal((await post({ promo: { priceCents: 5000, startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-02-01T00:00:00Z' } })).status, 201);
  });

  it('slug repetido: 409; categoria ou instrutor inexistente: 422', async () => {
    const { h, A, cat, course } = await setup();
    await course({ slug: 'meu-curso' });
    const dup = await req(h, 'POST', '/admin/courses', { slug: 'meu-curso', title: 'Outro Curso', shortDescription: 'Resumo do outro curso', categoryId: cat.id, workloadHours: 5, priceCents: 0 }, A);
    assert.equal(dup.status, 409);
    assert.equal(dup.body?.meta.code, 'CONFLICT');
    const ghost = '00000000-0000-4000-8000-000000000000';
    assert.equal((await req(h, 'POST', '/admin/courses', { title: 'Sem Categoria', shortDescription: 'Resumo sem categoria', categoryId: ghost, workloadHours: 5, priceCents: 0 }, A)).status, 422);
    assert.equal((await req(h, 'POST', '/admin/courses', { title: 'Sem Instrutor', shortDescription: 'Resumo sem instrutor', categoryId: cat.id, instructorId: ghost, workloadHours: 5, priceCents: 0 }, A)).status, 422);
  });

  it('PATCH parcial: não troca o slug; vitalício limpa prazo; promoção entra e sai; preço não pode ficar abaixo da promoção', async () => {
    const { h, A, course } = await setup();
    const c = await course({ accessType: 'TEMPORARY', accessDays: 90 });
    const patch = (b: unknown) => req(h, 'PATCH', `/admin/courses/${c.id}`, b, A);
    assert.equal((await patch({ slug: 'novo' })).status, 422);
    assert.equal((await patch({})).status, 422);
    assert.equal((await patch({ title: 'Redes do Zero' })).status, 200);
    assert.equal(data(await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A)).slug, c.slug);
    assert.equal((await patch({ accessType: 'LIFETIME' })).status, 200);
    assert.deepEqual(data(await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A)).access, { type: 'LIFETIME', days: null });
    assert.equal((await patch({ promo: { priceCents: 9000 } })).status, 200);
    assert.equal(data(await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A)).effectivePrice.amountCents, 9000);
    assert.ok(errs(await patch({ priceCents: 8000 }))['promo.priceCents']);
    assert.equal((await patch({ promo: null })).status, 200);
    assert.equal((await patch({ priceCents: 8000 })).status, 200);
    assert.equal((await patch({ instructorId: null })).status, 200);
    assert.equal((await req(h, 'PATCH', '/admin/courses/xyz', { title: 'Abc' }, A)).status, 404);
  });

  it('publicar exige aula publicada; arquivar tira da vitrine; republicar mantém a data original', async () => {
    const { h, A, course, mod, lesson } = await setup();
    const c = await course();
    const pub = () => req(h, 'POST', `/admin/courses/${c.id}/publish`, undefined, A);
    assert.equal((await pub()).status, 409);
    const m = await mod(c.id);
    await lesson(m, { status: 'DRAFT' });
    assert.equal((await pub()).status, 409, 'só rascunho de aula não basta');
    await lesson(m);
    assert.equal((await pub()).status, 200);
    const first = data(await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A)).publishedAt;
    assert.ok(first);
    assert.equal((await pub()).status, 409, 'já publicado');
    assert.equal((await req(h, 'GET', `/courses/${c.slug}`)).status, 200);
    assert.equal((await req(h, 'POST', `/admin/courses/${c.id}/archive`, undefined, A)).status, 200);
    assert.equal((await req(h, 'GET', `/courses/${c.slug}`)).status, 404);
    assert.equal((await req(h, 'POST', `/admin/courses/${c.id}/archive`, undefined, A)).status, 409);
    h.clock.t += 60_000;
    assert.equal((await pub()).status, 200, 'arquivado pode ser republicado');
    assert.equal(data(await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A)).publishedAt, first);
    assert.equal((await req(h, 'POST', `/admin/courses/${c.id}/unarchive`, undefined, A)).status, 409, 'só arquivado volta a rascunho');
    assert.ok(h.audit.actions().includes('catalog.course_published'));
  });

  it('listagem administrativa vê rascunhos, filtra por situação e pagina', async () => {
    const { h, A, course } = await setup();
    await course({ title: 'Curso Um' });
    await course({ title: 'Curso Dois' });
    const all = await req(h, 'GET', '/admin/courses?pageSize=1', undefined, A);
    assert.equal(all.body?.meta.total, 2);
    assert.equal(data(all).length, 1);
    assert.equal(data(await req(h, 'GET', '/admin/courses?status=PUBLISHED', undefined, A)).length, 0);
    assert.equal((await req(h, 'GET', '/admin/courses?status=XX', undefined, A)).status, 422);
    assert.equal((await req(h, 'GET', '/admin/courses?categoryId=nao', undefined, A)).status, 422);
  });
});

describe('módulos, aulas e anexos', () => {
  it('módulos e aulas nascem em sequência; reordenar exige a lista exata', async () => {
    const { h, A, course, mod, lesson } = await setup();
    const c = await course();
    const [a, b, d] = [await mod(c.id, 'Mod A'), await mod(c.id, 'Mod B'), await mod(c.id, 'Mod D')];
    assert.equal((await req(h, 'PUT', `/admin/courses/${c.id}/modules/order`, { ids: [d, a, b] }, A)).status, 200);
    const full = data(await req(h, 'GET', `/admin/courses/${c.id}`, undefined, A));
    assert.deepEqual(full.modules.map((m: any) => `${m.title}${m.position}`), ['Mod D1', 'Mod A2', 'Mod B3']);
    for (const ids of [[d, a], [d, a, a], [d, a, 'x'], [d, a, b, b]]) assert.equal((await req(h, 'PUT', `/admin/courses/${c.id}/modules/order`, { ids }, A)).status, 422, JSON.stringify(ids));
    const [l1, l2] = [await lesson(a), await lesson(a)];
    assert.equal((await req(h, 'PUT', `/admin/modules/${a}/lessons/order`, { ids: [l2, l1] }, A)).status, 200);
    assert.equal(data(await req(h, 'GET', `/admin/lessons/${l2}`, undefined, A)).position, 1);
    assert.equal((await req(h, 'PUT', `/admin/modules/${a}/lessons/order`, { ids: [l1] }, A)).status, 422);
    assert.equal((await req(h, 'PUT', `/admin/courses/${'0'.repeat(8)}-0000-4000-8000-000000000000/modules/order`, { ids: [] }, A)).status, 404);
  });

  it('para publicar a aula: vídeo exige referência privada (não URL), texto exige conteúdo, arquivo exige anexo', async () => {
    const { h, A, course, mod } = await setup();
    const m = await mod((await course()).id);
    const post = (b: unknown) => req(h, 'POST', `/admin/modules/${m}/lessons`, b, A);
    assert.ok(errs(await post({ title: 'Vídeo', type: 'VIDEO', status: 'PUBLISHED' })).videoRef);
    assert.ok(errs(await post({ title: 'Vídeo', type: 'VIDEO', videoRef: 'https://youtu.be/abc' })).videoRef, 'URL pública não é referência privada');
    assert.equal((await post({ title: 'Vídeo', type: 'VIDEO', videoRef: 'priv-123', status: 'PUBLISHED' })).status, 201);
    assert.ok(errs(await post({ title: 'Texto', type: 'TEXT', status: 'PUBLISHED' })).content);
    assert.equal((await post({ title: 'Texto', type: 'TEXT', content: 'Olá', status: 'PUBLISHED' })).status, 201);
    assert.ok(errs(await post({ title: 'Arquivo', type: 'FILE', status: 'PUBLISHED' })).status);
    const f = data(await post({ title: 'Arquivo', type: 'FILE' })).id;
    assert.equal((await req(h, 'POST', `/admin/lessons/${f}/attachments`, { name: 'Apostila.pdf', storageKey: 'cursos/redes/apostila.pdf', mimeType: 'application/pdf', sizeBytes: 12345 }, A)).status, 201);
    assert.equal((await req(h, 'PATCH', `/admin/lessons/${f}`, { status: 'PUBLISHED' }, A)).status, 200);
    assert.equal((await post({ title: 'x' })).status, 422);
  });

  it('anexos: metadados validados; chave não pode escapar; último anexo de aula de arquivo publicada fica', async () => {
    const { h, A, course, mod } = await setup();
    const m = await mod((await course()).id);
    const f = data(await req(h, 'POST', `/admin/modules/${m}/lessons`, { title: 'Arquivos', type: 'FILE' }, A)).id;
    const add = (b: Record<string, unknown>) => req(h, 'POST', `/admin/lessons/${f}/attachments`, { name: 'a.pdf', storageKey: 'k/a.pdf', mimeType: 'application/pdf', sizeBytes: 1, ...b }, A);
    assert.equal((await add({ storageKey: '../segredo' })).status, 422);
    assert.equal((await add({ storageKey: '/etc/passwd' })).status, 422);
    assert.equal((await add({ mimeType: 'pdf' })).status, 422);
    assert.equal((await add({ sizeBytes: -1 })).status, 422);
    assert.equal((await add({ sizeBytes: 600_000_000 })).status, 422);
    const a1 = data(await add({})).id;
    await req(h, 'PATCH', `/admin/lessons/${f}`, { status: 'PUBLISHED' }, A);
    assert.equal((await req(h, 'DELETE', `/admin/attachments/${a1}`, undefined, A)).status, 409);
    const a2 = data(await add({ name: 'b.pdf', storageKey: 'k/b.pdf' })).id;
    assert.equal((await req(h, 'DELETE', `/admin/attachments/${a1}`, undefined, A)).status, 200);
    assert.equal((await req(h, 'DELETE', `/admin/attachments/${a2}`, undefined, A)).status, 409);
    assert.equal((await req(h, 'DELETE', `/admin/attachments/${a1}`, undefined, A)).status, 404);
  });

  it('curso publicado nunca fica sem aula publicada (despublicar, apagar aula ou módulo)', async () => {
    const { h, A, course, mod, lesson, publish } = await setup();
    const c = await course();
    const m = await mod(c.id);
    const l = await lesson(m);
    await publish(c.id);
    assert.equal((await req(h, 'PATCH', `/admin/lessons/${l}`, { status: 'DRAFT' }, A)).status, 409);
    assert.equal((await req(h, 'DELETE', `/admin/lessons/${l}`, undefined, A)).status, 409);
    assert.equal((await req(h, 'DELETE', `/admin/modules/${m}`, undefined, A)).status, 409);
    const l2 = await lesson(m);
    assert.equal((await req(h, 'PATCH', `/admin/lessons/${l}`, { status: 'DRAFT' }, A)).status, 200);
    assert.equal((await req(h, 'DELETE', `/admin/lessons/${l2}`, undefined, A)).status, 409);
  });

  it('aula/módulo com progresso de alunos não podem ser apagados', async () => {
    const { h, A, S, student, course, mod, lesson, publish } = await setup();
    const c = await course();
    const m = await mod(c.id);
    const l1 = await lesson(m);
    const l2 = await lesson(m);
    await publish(c.id);
    h.store.enroll(student.id, c.id);
    assert.equal((await req(h, 'POST', `/me/lessons/${l1}/complete`, undefined, S)).status, 200);
    assert.equal((await req(h, 'DELETE', `/admin/lessons/${l1}`, undefined, A)).status, 409);
    assert.equal((await req(h, 'DELETE', `/admin/modules/${m}`, undefined, A)).status, 409);
    assert.equal((await req(h, 'DELETE', `/admin/lessons/${l2}`, undefined, A)).status, 200);
  });

  it('categorias e instrutores: criar, alterar, desativar (some da vitrine) e validar', async () => {
    const { h, A } = await setup();
    const c = await req(h, 'POST', '/admin/categories', { name: 'Cloud e DevOps' }, A);
    assert.equal(c.status, 201);
    assert.equal(data(c).slug, 'cloud-e-devops');
    assert.equal((await req(h, 'POST', '/admin/categories', { name: 'Outra', slug: 'cloud-e-devops' }, A)).status, 409);
    assert.equal((await req(h, 'POST', '/admin/categories', { name: 'x' }, A)).status, 422);
    assert.ok((data(await req(h, 'GET', '/categories')) as any[]).some((x) => x.slug === 'cloud-e-devops'));
    assert.equal((await req(h, 'PATCH', `/admin/categories/${data(c).id}`, { isActive: false }, A)).status, 200);
    assert.ok(!(data(await req(h, 'GET', '/categories')) as any[]).some((x) => x.slug === 'cloud-e-devops'));
    assert.ok((data(await req(h, 'GET', '/admin/categories', undefined, A)) as any[]).some((x) => x.slug === 'cloud-e-devops'));
    const i = await req(h, 'POST', '/admin/instructors', { name: 'Ana Souza', bio: 'Engenheira de redes', photoUrl: 'https://exemplo.com.br/ana.jpg' }, A);
    assert.equal(i.status, 201);
    assert.equal((await req(h, 'POST', '/admin/instructors', { name: 'Ana', photoUrl: 'http://x.com/a.jpg' }, A)).status, 422);
    assert.equal((await req(h, 'PATCH', `/admin/instructors/${data(i).id}`, { bio: null }, A)).status, 200);
    assert.equal((await req(h, 'PATCH', '/admin/instructors/00000000-0000-4000-8000-000000000000', { bio: 'x' }, A)).status, 404);
  });
});

describe('vitrine pública', () => {
  async function shop() {
    const s = await setup();
    const { h, A, cat, course, mod, lesson, publish } = s;
    const ana = data(await req(h, 'POST', '/admin/instructors', { name: 'Ana Souza', bio: 'Bio' }, A)).id;
    const web = h.store.seedCategory('Desenvolvimento web', 'desenvolvimento-web');
    const a = await course({ title: 'Redes Básico', priceCents: 20000, instructorId: ana, level: 'BEGINNER' });
    const b = await course({ title: 'APIs com Node', priceCents: 10000, categoryId: web.id, level: 'ADVANCED', promo: { priceCents: 5000, startsAt: '2025-12-01T00:00:00Z', endsAt: '2025-12-20T00:00:00Z' } });
    const draft = await course({ title: 'Rascunho Secreto' });
    for (const c of [a, b]) {
      const m = await mod(c.id, 'Fundamentos');
      await lesson(m, { title: 'Aula pública', durationSeconds: 300 });
      await lesson(m, { title: 'Aula em rascunho', status: 'DRAFT', durationSeconds: 999 });
      await mod(c.id, 'Módulo vazio');
      await publish(c.id);
    }
    return { ...s, a, b, draft, cat, web };
  }

  it('lista só publicados, sem dados internos, com preço efetivo e totais de aulas publicadas', async () => {
    const { h, a } = await shop();
    const r = await req(h, 'GET', '/courses');
    assert.equal(r.status, 200);
    assert.equal(r.headers['Cache-Control'], 'public, max-age=60');
    assert.equal(data(r).length, 2);
    assert.ok(!JSON.stringify(r.body).includes('Rascunho Secreto'));
    const item = data(r).find((x: any) => x.slug === a.slug);
    assert.deepEqual(Object.keys(item).sort(), ['access', 'category', 'durationSeconds', 'id', 'instructor', 'lessonCount', 'level', 'price', 'publishedAt', 'shortDescription', 'slug', 'thumbnailUrl', 'title', 'workloadHours']);
    assert.equal(item.lessonCount, 1);
    assert.equal(item.durationSeconds, 300);
    assert.equal(item.price.amountCents, 20000);
    assert.deepEqual(item.instructor, { name: 'Ana Souza', bio: 'Bio', photoUrl: null });
    assert.deepEqual({ ...r.body?.meta }, { page: 1, pageSize: 12, total: 2, totalPages: 1 });
  });

  it('promoção vencida não vale (relógio do teste está após o fim); filtros, busca e ordenação', async () => {
    const { h, b, web } = await shop();
    const item = data(await req(h, 'GET', `/courses/${b.slug}`));
    assert.equal(item.price.amountCents, 10000, 'a promoção terminou em 20/12/2025');
    assert.equal(item.price.promotional, null);
    assert.equal(data(await req(h, 'GET', '/courses?category=desenvolvimento-web')).length, 1);
    assert.equal(data(await req(h, 'GET', '/courses?level=ADVANCED'))[0].slug, b.slug);
    assert.equal(data(await req(h, 'GET', '/courses?q=redes')).length, 1);
    assert.deepEqual(data(await req(h, 'GET', '/courses?sort=price')).map((x: any) => x.price.fullCents), [10000, 20000]);
    assert.deepEqual(data(await req(h, 'GET', '/courses?sort=-price')).map((x: any) => x.price.fullCents), [20000, 10000]);
    assert.equal(data(await req(h, 'GET', '/courses?pageSize=1&page=2')).length, 1);
    for (const q of ['level=X', 'sort=senha', 'category=A B', 'pageSize=500', 'status=DRAFT']) {
      const r = await req(h, 'GET', `/courses?${q}`);
      assert.ok(r.status === 422 || q.startsWith('status'), q);
    }
    assert.equal(data(await req(h, 'GET', '/courses?status=DRAFT')).length, 2, 'filtro de situação é ignorado na vitrine pública');
    assert.ok(web);
  });

  it('detalhe: programa só com aulas publicadas, sem módulos vazios, sem vídeo, conteúdo, anexos nem ids de módulos e aulas', async () => {
    const { h, a, draft } = await shop();
    const r = await req(h, 'GET', `/courses/${a.slug}`);
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.body);
    assert.equal(data(r).modules.length, 1);
    assert.deepEqual(data(r).modules[0].lessons.map((l: any) => l.title), ['Aula pública']);
    assert.ok(!text.includes('Aula em rascunho') && !text.includes('Módulo vazio') && !text.includes('Conteúdo da aula'));
    assert.ok(!/videoRef|storageKey/.test(text));
    assert.equal(data(r).id, a.id, 'só o curso mostra o id (a compra o exige)');
    assert.equal(JSON.stringify(data(r).modules).includes('"id"'), false, 'módulos e aulas não mostram id');
    assert.equal((await req(h, 'GET', `/courses/${draft.slug}`)).status, 404);
    assert.equal((await req(h, 'GET', '/courses/Nao Existe!')).status, 404);
  });

  it('promoção dentro da janela aparece com o preço promocional', async () => {
    const { h, b, A } = await shop();
    const id = data(await req(h, 'GET', '/admin/courses', undefined, A)).find((c: any) => c.slug === b.slug).id;
    assert.equal((await req(h, 'PATCH', `/admin/courses/${id}`, { promo: { priceCents: 5000, startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-01-02T00:00:00Z' } }, A)).status, 200);
    const item = data(await req(h, 'GET', `/courses/${b.slug}`));
    assert.equal(item.price.amountCents, 5000);
    assert.equal(item.price.fullCents, 10000);
    assert.equal(item.price.promotional.endsAt, '2026-01-02T00:00:00.000Z');
  });

  it('categorias públicas: só ativas, na ordem', async () => {
    const { h } = await shop();
    const r = await req(h, 'GET', '/categories');
    assert.deepEqual(data(r).map((c: any) => c.slug), ['redes-de-computadores', 'desenvolvimento-web']);
    assert.deepEqual(Object.keys(data(r)[0]).sort(), ['description', 'name', 'slug']);
  });
});
