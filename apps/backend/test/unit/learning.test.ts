import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { data, req, setup, who } from '../helpers/api.ts';

/** Curso publicado com 2 módulos: 5 aulas obrigatórias + 1 opcional + 1 rascunho; aluno matriculado. */
async function course() {
  const s = await setup();
  const { h, A, S, student } = s;
  const c = await s.course({ title: 'Redes Completo' });
  const m1 = await s.mod(c.id, 'Fundamentos');
  const m2 = await s.mod(c.id, 'Roteamento');
  const mk = (m: string, title: string, over: Record<string, unknown> = {}) => s.lesson(m, { title, durationSeconds: 100, ...over });
  const l1 = await mk(m1, 'Aula 1', { type: 'VIDEO', videoRef: 'segredo-do-provedor-1', content: undefined });
  const l2 = await mk(m1, 'Aula 2');
  const opt = await mk(m1, 'Extra opcional', { isRequired: false });
  const l3 = await mk(m2, 'Aula 3');
  const l4 = await mk(m2, 'Aula 4');
  const l5 = await mk(m2, 'Aula 5');
  const draft = await mk(m2, 'Aula futura', { status: 'DRAFT' });
  await req(h, 'POST', `/admin/lessons/${l2}/attachments`, { name: 'Apostila.pdf', storageKey: 'chave-privada/apostila.pdf', mimeType: 'application/pdf', sizeBytes: 999 }, A);
  await s.publish(c.id);
  const enrollment = h.store.enroll(student.id, c.id);
  return { ...s, c, l1, l2, l3, l4, l5, opt, draft, m1, m2, enrollment, required: [l1, l2, l3, l4, l5] };
}

describe('acesso ao conteúdo (matrícula)', () => {
  it('sem token: 401; sem matrícula: 403 em todas as rotas do aluno', async () => {
    const { h, c, l1, admin } = await course();
    const stranger = await who(h, 'STUDENT', 'outro@exemplo.com.br');
    for (const [m, p] of [['GET', '/me/courses/redes-completo'], ['GET', `/me/lessons/${l1}`], ['PUT', `/me/lessons/${l1}/progress`], ['POST', `/me/lessons/${l1}/complete`], ['DELETE', `/me/lessons/${l1}/complete`]] as const) {
      const body = m === 'PUT' ? { positionSeconds: 1 } : undefined;
      assert.equal((await req(h, m, p, body)).status, 401, `${m} ${p} sem token`);
      assert.equal((await req(h, m, p, body, stranger.token)).status, 403, `${m} ${p} sem matrícula`);
      assert.equal((await req(h, m, p, body, admin.token)).status, 403, `${m} ${p}: ser admin não dá acesso de aluno`);
    }
    assert.equal(data(await req(h, 'GET', '/me/courses', undefined, stranger.token)).length, 0);
    assert.ok(c);
  });

  it('matrícula suspensa, cancelada, expirada (status ou data) não dá acesso', async () => {
    const { h, c, l1, enrollment, S, student } = await course();
    for (const status of ['SUSPENDED', 'CANCELLED', 'EXPIRED'] as const) {
      enrollment.status = status;
      assert.equal((await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).status, 403, status);
      assert.equal((await req(h, 'POST', `/me/lessons/${l1}/complete`, undefined, S)).status, 403, status);
    }
    enrollment.status = 'ACTIVE';
    enrollment.expiresAt = new Date(h.clock.t + 3600_000);
    assert.equal((await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).status, 200);
    h.clock.t += 5 * 60_000; // ainda dentro da validade, e o token de acesso (15 min) segue válido
    assert.equal((await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).status, 200);
    enrollment.expiresAt = new Date(h.clock.t - 1);
    assert.equal((await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).status, 403, 'expirada por data, mesmo com status ACTIVE');
    assert.equal(data(await req(h, 'GET', '/me/courses', undefined, S)).length, 0);
    assert.ok(c && student);
  });

  it('um aluno não acessa a matrícula de outro', async () => {
    const { h, l1 } = await course();
    const other = await who(h, 'STUDENT', 'outro@exemplo.com.br');
    assert.equal((await req(h, 'POST', `/me/lessons/${l1}/complete`, undefined, other.token)).status, 403);
    assert.equal(h.store.progress.length, 0);
  });

  it('curso arquivado continua acessível a quem já está matriculado', async () => {
    const { h, A, c, S } = await course();
    assert.equal((await req(h, 'POST', `/admin/courses/${c.id}/archive`, undefined, A)).status, 200);
    assert.equal((await req(h, 'GET', `/courses/${c.slug}`)).status, 404);
    assert.equal((await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).status, 200);
  });

  it('IDs inválidos: 404 (aula) / 403 (curso sem matrícula), nunca erro 500', async () => {
    const { h, S } = await course();
    assert.equal((await req(h, 'GET', '/me/lessons/nao-uuid', undefined, S)).status, 404);
    assert.equal((await req(h, 'GET', '/me/lessons/00000000-0000-4000-8000-000000000000', undefined, S)).status, 404);
    assert.equal((await req(h, 'GET', '/me/courses/Nao%20Existe', undefined, S)).status, 403);
  });
});

describe('conteúdo e navegação', () => {
  it('lista módulos e aulas publicados em ordem, com retomada na primeira aula pendente; sem segredos', async () => {
    const { h, S, l1, draft } = await course();
    const r = await req(h, 'GET', '/me/courses/redes-completo', undefined, S);
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes('segredo-do-provedor') && !text.includes('chave-privada') && !text.includes('Aula futura') && !/videoRef|storageKey/.test(text));
    assert.ok(!text.includes(draft));
    assert.deepEqual(data(r).modules.map((m: any) => m.title), ['Fundamentos', 'Roteamento']);
    assert.deepEqual(data(r).modules.flatMap((m: any) => m.lessons.map((l: any) => l.title)), ['Aula 1', 'Aula 2', 'Extra opcional', 'Aula 3', 'Aula 4', 'Aula 5']);
    assert.equal(data(r).resumeLessonId, l1);
    assert.deepEqual(data(r).progress, { requiredTotal: 5, requiredCompleted: 0, percent: 0, requiredPercent: 80, eligibleForExam: false });
    assert.equal((await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).headers['Cache-Control'], 'no-store');
  });

  it('aula: anterior/próxima atravessam módulos; anexos só com metadados; vídeo só como indicador', async () => {
    const { h, S, l1, l2, opt, l3 } = await course();
    const a = data(await req(h, 'GET', `/me/lessons/${l1}`, undefined, S));
    assert.equal(a.previous, null);
    assert.deepEqual(a.next, { id: l2, title: 'Aula 2' });
    assert.equal(a.hasVideo, true);
    assert.equal(a.module.title, 'Fundamentos');
    const b = data(await req(h, 'GET', `/me/lessons/${l2}`, undefined, S));
    assert.deepEqual(b.attachments, [{ id: b.attachments[0].id, name: 'Apostila.pdf', mimeType: 'application/pdf', sizeBytes: 999 }]);
    assert.equal(b.content, 'Conteúdo da aula');
    const edge = data(await req(h, 'GET', `/me/lessons/${opt}`, undefined, S));
    assert.equal(edge.next?.id, l3, 'a próxima aula pode estar em outro módulo');
    assert.ok(!/videoRef|storageKey|segredo/.test(JSON.stringify(a) + JSON.stringify(b)));
  });

  it('aula em rascunho (ou de outro curso sem matrícula) não é acessível ao aluno', async () => {
    const { h, S, draft, A, cat, mod, lesson, publish } = await course();
    assert.equal((await req(h, 'GET', `/me/lessons/${draft}`, undefined, S)).status, 404);
    const other = await req(h, 'POST', '/admin/courses', { title: 'Curso Alheio', shortDescription: 'Resumo do curso alheio', categoryId: cat.id, workloadHours: 1, priceCents: 0 }, A);
    const m = await mod(data(other).id);
    const lx = await lesson(m);
    await publish(data(other).id);
    assert.equal((await req(h, 'GET', `/me/lessons/${lx}`, undefined, S)).status, 403);
    assert.equal((await req(h, 'POST', `/me/lessons/${lx}/complete`, undefined, S)).status, 403);
  });
});

describe('progresso', () => {
  it('iniciar/salvar posição: cria o registro, é idempotente e não conclui', async () => {
    const { h, S, l1 } = await course();
    const put = (n: unknown) => req(h, 'PUT', `/me/lessons/${l1}/progress`, { positionSeconds: n }, S);
    const r = await put(40);
    assert.equal(r.status, 200);
    assert.equal(data(r).completed, false);
    assert.equal(data(r).lastPositionSeconds, 40);
    await put(55);
    assert.equal(h.store.progress.length, 1);
    assert.equal(data(await req(h, 'GET', `/me/lessons/${l1}`, undefined, S)).lastPositionSeconds, 55);
    assert.equal(data(await put(9999)).lastPositionSeconds, 100, 'posição além da duração conhecida é cortada');
    assert.equal(data(r).progress.requiredCompleted, 0);
  });

  it('corpo inválido: 422', async () => {
    const { h, S, l1 } = await course();
    for (const b of [{ positionSeconds: -1 }, { positionSeconds: 1.5 }, { positionSeconds: '10' }, {}, { positionSeconds: 1, completed: true }, { positionSeconds: 999999999 }]) {
      assert.equal((await req(h, 'PUT', `/me/lessons/${l1}/progress`, b, S)).status, 422, JSON.stringify(b));
    }
    assert.equal(h.store.progress.length, 0);
  });

  it('concluir: percentual calculado no servidor; idempotente; reabrir desfaz', async () => {
    const { h, S, l1, l2 } = await course();
    const done = await req(h, 'POST', `/me/lessons/${l1}/complete`, undefined, S);
    assert.equal(done.status, 200);
    assert.equal(data(done).completed, true);
    assert.equal(data(done).progress.percent, 20);
    const first = h.store.progress[0]?.completedAt?.getTime();
    h.clock.t += 5000;
    assert.equal(data(await req(h, 'POST', `/me/lessons/${l1}/complete`, undefined, S)).progress.percent, 20);
    assert.equal(h.store.progress[0]?.completedAt?.getTime(), first, 'mantém a primeira data de conclusão');
    await req(h, 'POST', `/me/lessons/${l2}/complete`, undefined, S);
    assert.equal(data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).progress.percent, 40);
    const re = await req(h, 'DELETE', `/me/lessons/${l1}/complete`, undefined, S);
    assert.equal(data(re).completed, false);
    assert.equal(data(re).progress.percent, 20);
    assert.equal(data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).resumeLessonId, l1);
  });

  it('regra dos 80%: 4 de 5 obrigatórias libera a avaliação; 3 de 5 não; aula opcional não conta', async () => {
    const { h, S, required, opt } = await course();
    const done = (id: string) => req(h, 'POST', `/me/lessons/${id}/complete`, undefined, S);
    for (const id of required.slice(0, 3)) await done(id);
    let p = data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).progress;
    assert.deepEqual([p.percent, p.eligibleForExam], [60, false]);
    p = data(await done(opt)).progress;
    assert.deepEqual([p.requiredCompleted, p.percent, p.eligibleForExam], [3, 60, false]);
    p = data(await done(required[3] as string)).progress;
    assert.deepEqual([p.requiredCompleted, p.percent, p.eligibleForExam], [4, 80, true]);
    p = data(await done(required[4] as string)).progress;
    assert.deepEqual([p.percent, p.eligibleForExam], [100, true]);
    const mine = data(await req(h, 'GET', '/me/courses', undefined, S));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].course.slug, 'redes-completo');
    assert.match(mine[0].courseId, /^[0-9a-f-]{36}$/, 'o id do curso é necessário para emitir o certificado');
    assert.equal(data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).courseId, mine[0].courseId);
    assert.equal(mine[0].progress.eligibleForExam, true);
    assert.equal(mine[0].access.type, 'LIFETIME');
  });

  it('o percentual acompanha o conteúdo: despublicar aula concluída ou publicar nova recalcula', async () => {
    const { h, A, S, m2, required } = await course();
    for (const id of required.slice(0, 4)) await req(h, 'POST', `/me/lessons/${id}/complete`, undefined, S);
    assert.equal(data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).progress.eligibleForExam, true);
    const extra = data(await req(h, 'POST', `/admin/modules/${m2}/lessons`, { title: 'Aula nova', type: 'TEXT', content: 'x', status: 'PUBLISHED' }, A)).id;
    let p = data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).progress;
    assert.deepEqual([p.requiredTotal, p.requiredCompleted, p.percent, p.eligibleForExam], [6, 4, 66, false]);
    await req(h, 'PATCH', `/admin/lessons/${extra}`, { status: 'DRAFT' }, A);
    await req(h, 'PATCH', `/admin/lessons/${required[0]}`, { status: 'DRAFT' }, A);
    p = data(await req(h, 'GET', '/me/courses/redes-completo', undefined, S)).progress;
    assert.deepEqual([p.requiredTotal, p.requiredCompleted], [4, 3], 'conclusão de aula despublicada deixa de contar');
    assert.equal((await req(h, 'POST', `/me/lessons/${required[0]}/complete`, undefined, S)).status, 404);
  });

  it('o progresso de um aluno não aparece para outro', async () => {
    const { h, c, S, l1 } = await course();
    const other = await who(h, 'STUDENT', 'colega@exemplo.com.br');
    h.store.enroll(other.id, c.id);
    await req(h, 'POST', `/me/lessons/${l1}/complete`, undefined, S);
    const p = data(await req(h, 'GET', '/me/courses/redes-completo', undefined, other.token)).progress;
    assert.equal(p.requiredCompleted, 0);
    assert.equal(data(await req(h, 'GET', `/me/lessons/${l1}`, undefined, other.token)).completed, false);
  });

  it('nada do aprendizado é cacheável e a documentação lista as rotas novas', async () => {
    const { h, S, l1 } = await course();
    for (const r of [await req(h, 'GET', '/me/courses', undefined, S), await req(h, 'GET', `/me/lessons/${l1}`, undefined, S)]) assert.equal(r.headers['Cache-Control'], 'no-store');
    const paths = Object.keys((h.openapi as any).paths);
    for (const p of ['/api/v1/courses', '/api/v1/courses/{slug}', '/api/v1/categories', '/api/v1/me/courses', '/api/v1/me/lessons/{id}/complete', '/api/v1/admin/courses/{id}/publish', '/api/v1/admin/modules/{id}/lessons/order']) assert.ok(paths.includes(p), p);
    const doc = h.openapi as any;
    assert.deepEqual(doc.paths['/api/v1/me/courses'].get.security, [{ bearerAuth: [] }]);
    assert.equal(doc.paths['/api/v1/courses'].get.security, undefined);
    assert.ok(doc.paths['/api/v1/admin/courses'].post.responses['403']);
  });
});
