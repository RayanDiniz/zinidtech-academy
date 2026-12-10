import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { data, errs, req, setup, who } from '../helpers/api.ts';

const opts = (correct: number, n = 3) => Array.from({ length: n }, (_, i) => ({ text: `Alternativa ${i + 1}`, isCorrect: i === correct }));
const question = (i: number, over: Record<string, unknown> = {}) => ({ statement: `Pergunta número ${i}?`, options: opts(i % 3), ...over });

/**
 * Curso publicado com 5 aulas obrigatórias, aluno matriculado com 4 concluídas (80%),
 * e avaliação com `n` questões (padrões: 3 tentativas, sem limite de tempo), publicada.
 */
async function exam(over: { questions?: number; examBody?: Record<string, unknown>; completed?: number; publish?: boolean } = {}) {
  const s = await setup();
  const { h, A, S, student } = s;
  const c = await s.course();
  const m = await s.mod(c.id);
  const lessons: string[] = [];
  for (let i = 0; i < 5; i++) lessons.push(await s.lesson(m, { title: `Aula ${i + 1}` }));
  await s.publish(c.id);
  const enrollment = h.store.enroll(student.id, c.id);
  for (const l of lessons.slice(0, over.completed ?? 4)) assert.equal((await req(h, 'POST', `/me/lessons/${l}/complete`, undefined, S)).status, 200);

  const created = await req(h, 'POST', `/admin/courses/${c.id}/exam`, { title: 'Avaliação final', ...over.examBody }, A);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const examId = data(created).id as string;
  for (let i = 0; i < (over.questions ?? 3); i++) assert.equal((await req(h, 'POST', `/admin/exams/${examId}/questions`, question(i), A)).status, 201);
  if (over.publish !== false) assert.equal((await req(h, 'POST', `/admin/exams/${examId}/publish`, undefined, A)).status, 200);

  const key = async () => {
    const e = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A));
    return (e.questions as any[]).map((q) => ({ id: q.id as string, correct: q.options.find((o: any) => o.isCorrect).id as string, wrong: q.options.find((o: any) => !o.isCorrect).id as string }));
  };
  const start = () => req(h, 'POST', `/me/courses/${c.slug}/exam/attempts`, undefined, S);
  const answer = (attempt: string, q: string, option: string, token = S) => req(h, 'PUT', `/me/exam-attempts/${attempt}/answers/${q}`, { optionId: option }, token);
  const submit = (attempt: string, token = S) => req(h, 'POST', `/me/exam-attempts/${attempt}/submit`, undefined, token);
  /** Inicia, responde `rights` questões certas (e `wrongs` erradas, nas seguintes) e envia. */
  const take = async (rights: number, wrongs = 0) => {
    const st = await start();
    assert.ok(st.status === 201 || st.status === 200, JSON.stringify(st.body));
    const id = data(st).id as string;
    const k = await key();
    for (const [i, q] of k.entries()) {
      if (i < rights) assert.equal((await answer(id, q.id, q.correct)).status, 200);
      else if (i < rights + wrongs) assert.equal((await answer(id, q.id, q.wrong)).status, 200);
    }
    return { id, result: await submit(id) };
  };
  return { ...s, c, lessons, enrollment, examId, key, start, answer, submit, take, overview: () => req(h, 'GET', `/me/courses/${c.slug}/exam`, undefined, S) };
}

describe('administração da avaliação', () => {
  it('só administradores: 401 sem token e 403 para aluno em todas as rotas', async () => {
    const { h, c, S, examId } = await exam();
    const q = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, (await who(h, 'ADMIN', 'a2@exemplo.com.br')).token)).questions[0].id;
    for (const [m, p, b] of [
      ['GET', `/admin/courses/${c.id}/exam`], ['POST', `/admin/courses/${c.id}/exam`, { title: 'Outra' }], ['PATCH', `/admin/exams/${examId}`, { title: 'Novo título' }],
      ['POST', `/admin/exams/${examId}/publish`], ['POST', `/admin/exams/${examId}/unpublish`], ['POST', `/admin/exams/${examId}/questions`, question(1)],
      ['PUT', `/admin/questions/${q}`, question(1)], ['DELETE', `/admin/questions/${q}`],
    ] as const) {
      assert.equal((await req(h, m, p, b)).status, 401, `${m} ${p}`);
      assert.equal((await req(h, m, p, b, S)).status, 403, `${m} ${p}`);
    }
  });

  it('cria com os padrões (nota 7, 3 tentativas, sem tempo), em rascunho; um por curso', async () => {
    const { h, A, course } = await setup();
    const c = await course();
    assert.equal((await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A)).status, 404);
    const r = await req(h, 'POST', `/admin/courses/${c.id}/exam`, { title: 'Avaliação final' }, A);
    assert.equal(r.status, 201);
    assert.deepEqual([data(r).status, data(r).passingGrade, data(r).maxAttempts, data(r).timeLimitMinutes, data(r).contentLocked], ['DRAFT', 7, 3, null, false]);
    assert.equal((await req(h, 'POST', `/admin/courses/${c.id}/exam`, { title: 'Segunda' }, A)).status, 409);
    const none = await req(h, 'POST', '/admin/courses/00000000-0000-4000-8000-000000000000/exam', { title: 'Sem curso' }, A);
    assert.equal(none.status, 404);
    const ilim = await course({ title: 'Outro curso ilimitado' });
    const u = await req(h, 'POST', `/admin/courses/${ilim.id}/exam`, { title: 'Ilimitada', maxAttempts: null, passingGrade: 6.5, timeLimitMinutes: 45 }, A);
    assert.deepEqual([data(u).maxAttempts, data(u).passingGrade, data(u).timeLimitMinutes], [null, 6.5, 45]);
  });

  it('valida os dados da avaliação', async () => {
    const { h, A, course } = await setup();
    const c = await course();
    const bad = async (body: unknown, field: string) => {
      const r = await req(h, 'POST', `/admin/courses/${c.id}/exam`, body, A);
      assert.equal(r.status, 422, JSON.stringify(body));
      assert.ok(field in errs(r), `${field}: ${JSON.stringify(errs(r))}`);
    };
    await bad({}, 'title');
    await bad({ title: 'ab' }, 'title');
    await bad({ title: 'Prova', passingGrade: 10.5 }, 'passingGrade');
    await bad({ title: 'Prova', passingGrade: -1 }, 'passingGrade');
    await bad({ title: 'Prova', passingGrade: 7.123 }, 'passingGrade');
    await bad({ title: 'Prova', maxAttempts: 0 }, 'maxAttempts');
    await bad({ title: 'Prova', maxAttempts: 1.5 }, 'maxAttempts');
    await bad({ title: 'Prova', timeLimitMinutes: 0 }, 'timeLimitMinutes');
    await bad({ title: 'Prova', courseId: 'x' }, 'courseId');
  });

  it('valida questões: de 2 a 6 alternativas, exatamente uma correta, sem repetidas, peso positivo', async () => {
    const { h, A, examId } = await exam({ questions: 0, publish: false });
    const bad = async (body: unknown, field: string) => {
      const r = await req(h, 'POST', `/admin/exams/${examId}/questions`, body, A);
      assert.equal(r.status, 422, JSON.stringify(body));
      assert.ok(field in errs(r), `${field}: ${JSON.stringify(errs(r))}`);
    };
    await bad({ statement: 'Pergunta válida?', options: [{ text: 'só uma', isCorrect: true }] }, 'options');
    await bad({ statement: 'Pergunta válida?', options: opts(0, 7) }, 'options');
    await bad({ statement: 'Pergunta válida?', options: [{ text: 'a', isCorrect: true }, { text: 'b', isCorrect: true }] }, 'options');
    await bad({ statement: 'Pergunta válida?', options: [{ text: 'a', isCorrect: false }, { text: 'b', isCorrect: false }] }, 'options');
    await bad({ statement: 'Pergunta válida?', options: [{ text: 'igual', isCorrect: true }, { text: 'IGUAL', isCorrect: false }] }, 'options');
    await bad({ statement: 'ab', options: opts(0) }, 'statement');
    await bad({ statement: 'Pergunta válida?', weight: 0, options: opts(0) }, 'weight');
    await bad({ statement: 'Pergunta válida?', weight: 1.234, options: opts(0) }, 'weight');
    await bad({ statement: 'Pergunta válida?', options: [{ text: '', isCorrect: true }, { text: 'b', isCorrect: false }] }, 'options.0.text');
    assert.equal(h.examStore.questions.length, 0, 'nenhuma questão inválida foi gravada');
  });

  it('publicar exige questões; mostra o que falta por questão; publicar e despublicar', async () => {
    const { h, A, examId } = await exam({ questions: 0, publish: false });
    const r = await req(h, 'POST', `/admin/exams/${examId}/publish`, undefined, A);
    assert.equal(r.status, 422);
    assert.match(Object.values(errs(r)).join(' '), /ao menos uma questão/);
    await req(h, 'POST', `/admin/exams/${examId}/questions`, question(0), A);
    assert.equal((await req(h, 'POST', `/admin/exams/${examId}/publish`, undefined, A)).status, 200);
    assert.equal((await req(h, 'POST', `/admin/exams/${examId}/publish`, undefined, A)).status, 409);
    assert.equal((await req(h, 'POST', `/admin/exams/${examId}/unpublish`, undefined, A)).status, 200);
    assert.equal((await req(h, 'POST', `/admin/exams/${examId}/unpublish`, undefined, A)).status, 409);
    assert.equal((await req(h, 'POST', '/admin/exams/nao-e-uuid/publish', undefined, A)).status, 404);
  });

  it('o administrador vê o gabarito, o aluno nunca', async () => {
    const { h, A, c, S } = await exam();
    const e = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A));
    assert.equal(e.questions.length, 3);
    assert.ok(e.questions.every((q: any) => q.options.filter((o: any) => o.isCorrect).length === 1));
    const ov = await req(h, 'GET', `/me/courses/${c.slug}/exam`, undefined, S);
    assert.ok(!/isCorrect|gabarito/i.test(JSON.stringify(ov.body)));
  });

  it('edita e apaga questões; não apaga a última de uma prova publicada', async () => {
    const { h, A, c, examId } = await exam({ questions: 2 });
    const before = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A));
    const id = before.questions[0].id;
    const r = await req(h, 'PUT', `/admin/questions/${id}`, { statement: 'Enunciado novo?', weight: 2, options: opts(1, 4) }, A);
    assert.equal(r.status, 200);
    const q = data(r).questions.find((x: any) => x.id === id);
    assert.deepEqual([q.statement, q.weight, q.options.length, q.options.findIndex((o: any) => o.isCorrect)], ['Enunciado novo?', 2, 4, 1]);
    assert.equal((await req(h, 'PUT', `/admin/questions/${id}`, { statement: 'x', options: [] }, A)).status, 422);
    assert.equal((await req(h, 'PUT', '/admin/questions/00000000-0000-4000-8000-000000000000', question(1), A)).status, 404);
    assert.equal((await req(h, 'DELETE', `/admin/questions/${id}`, undefined, A)).status, 200);
    const last = before.questions[1].id;
    assert.equal((await req(h, 'DELETE', `/admin/questions/${last}`, undefined, A)).status, 409);
    await req(h, 'POST', `/admin/exams/${examId}/unpublish`, undefined, A);
    assert.equal((await req(h, 'DELETE', `/admin/questions/${last}`, undefined, A)).status, 200);
    assert.equal((await req(h, 'DELETE', `/admin/questions/${last}`, undefined, A)).status, 404);
  });

  it('depois da primeira tentativa o conteúdo trava; título e limite de tentativas ainda mudam, nota mínima e tempo não', async () => {
    const { h, A, c, examId, start } = await exam();
    assert.equal((await start()).status, 201);
    const e = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A));
    assert.equal(e.contentLocked, true);
    const qid = e.questions[0].id;
    assert.equal((await req(h, 'POST', `/admin/exams/${examId}/questions`, question(9), A)).status, 409);
    assert.equal((await req(h, 'PUT', `/admin/questions/${qid}`, question(9), A)).status, 409);
    assert.equal((await req(h, 'DELETE', `/admin/questions/${qid}`, undefined, A)).status, 409);
    assert.equal((await req(h, 'PATCH', `/admin/exams/${examId}`, { passingGrade: 9 }, A)).status, 409);
    assert.equal((await req(h, 'PATCH', `/admin/exams/${examId}`, { timeLimitMinutes: 5 }, A)).status, 409);
    assert.equal((await req(h, 'PATCH', `/admin/exams/${examId}`, { passingGrade: 7 }, A)).status, 200, 'o mesmo valor não é mudança');
    assert.equal((await req(h, 'PATCH', `/admin/exams/${examId}`, { title: 'Título novo', maxAttempts: 5 }, A)).status, 200);
    assert.deepEqual([data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A)).maxAttempts], [5]);
    assert.equal((await req(h, 'PATCH', `/admin/exams/${examId}`, {}, A)).status, 422);
  });
});

describe('o aluno e a avaliação', () => {
  it('exige matrícula ativa; sem prova publicada: 404', async () => {
    const t = await exam({ publish: false });
    const { h, c, S, overview, start } = t;
    assert.equal((await overview()).status, 404, 'rascunho não aparece');
    assert.equal((await start()).status, 404);
    assert.equal((await req(h, 'POST', `/admin/exams/${t.examId}/publish`, undefined, t.A)).status, 200);
    assert.equal((await overview()).status, 200);
    const stranger = await who(h, 'STUDENT', 'estranho@exemplo.com.br');
    for (const [m, p] of [['GET', `/me/courses/${c.slug}/exam`], ['POST', `/me/courses/${c.slug}/exam/attempts`]] as const) {
      assert.equal((await req(h, m, p)).status, 401);
      assert.equal((await req(h, m, p, undefined, stranger.token)).status, 403, 'sem matrícula');
    }
    t.h.store.enrollments[0]!.status = 'SUSPENDED';
    assert.equal((await overview()).status, 403);
    assert.equal((await start()).status, 403);
    assert.ok(S);
  });

  it('regra dos 80%: abaixo, não começa e a resposta explica; no limite, começa', async () => {
    const t = await exam({ completed: 3 });
    const ov = data(await t.overview());
    assert.deepEqual([ov.canStart, ov.reason, ov.progress.percent, ov.progress.eligibleForExam], [false, 'NOT_ELIGIBLE', 60, false]);
    const r = await t.start();
    assert.equal(r.status, 409);
    assert.match(r.body?.message ?? '', /80%/);
    assert.equal(t.h.examStore.attempts.length, 0);
    await req(t.h, 'POST', `/me/lessons/${t.lessons[3]}/complete`, undefined, t.S);
    assert.equal(data(await t.overview()).canStart, true);
    assert.equal((await t.start()).status, 201);
  });

  it('visão geral traz as regras, sem questões nem gabarito', async () => {
    const t = await exam({ examBody: { timeLimitMinutes: 40, passingGrade: 7 } });
    const r = await t.overview();
    const d = data(r);
    assert.deepEqual(d.exam, { id: t.examId, title: 'Avaliação final', description: null, passingGrade: 7, maxAttempts: 3, timeLimitMinutes: 40, questionCount: 3 });
    assert.deepEqual([d.attemptsUsed, d.attemptsLeft, d.inProgressAttemptId, d.canStart, d.reason, d.bestGrade, d.passed, d.attempts], [0, 3, null, true, null, null, false, []]);
    assert.ok(!/statement|Pergunta|isCorrect/.test(JSON.stringify(r.body)));
    assert.equal(r.headers['Cache-Control'], 'no-store');
  });

  it('iniciar: 201 com as questões embaralhadas, sem gabarito nem peso; repetir retoma a mesma com a mesma ordem', async () => {
    const t = await exam({ questions: 6 });
    const r = await t.start();
    assert.equal(r.status, 201);
    const a = data(r);
    assert.equal(a.status, 'IN_PROGRESS');
    assert.equal(a.questions.length, 6);
    assert.ok(!/isCorrect|weight|gabarito/.test(JSON.stringify(r.body)), 'nada que revele a correção');
    const admin = data(await req(t.h, 'GET', `/admin/courses/${t.c.id}/exam`, undefined, t.A));
    assert.deepEqual([...a.questions.map((q: any) => q.id)].sort(), admin.questions.map((q: any) => q.id).sort(), 'todas as questões, uma vez cada');
    for (const q of a.questions) {
      const orig = admin.questions.find((x: any) => x.id === q.id);
      assert.deepEqual(q.options.map((o: any) => o.id).sort(), orig.options.map((o: any) => o.id).sort());
      assert.deepEqual(Object.keys(q).sort(), ['id', 'number', 'options', 'statement']);
    }
    assert.deepEqual(a.questions.map((q: any) => q.number), [1, 2, 3, 4, 5, 6]);
    const again = await t.start();
    assert.equal(again.status, 200, 'retoma');
    assert.deepEqual(data(again), a, 'mesma tentativa, mesma ordem, mesmo conteúdo');
    const got = data(await req(t.h, 'GET', `/me/exam-attempts/${a.id}`, undefined, t.S));
    assert.deepEqual(got.questions, a.questions, 'ao recarregar a ordem não muda');
    assert.equal(t.h.examStore.attempts.length, 1);
  });

  it('cada tentativa tem uma ordem própria de questões e de alternativas', async () => {
    const t = await exam({ questions: 8, examBody: { maxAttempts: null } });
    const orders = new Set<string>();
    const optionOrders = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const a = data(await t.start());
      orders.add(a.questions.map((q: any) => q.id).join());
      optionOrders.add(a.questions.map((q: any) => q.options.map((o: any) => o.id).join('/')).join());
      assert.equal((await t.submit(a.id)).status, 200);
    }
    assert.ok(orders.size > 1, 'a ordem das questões variou entre as 6 tentativas');
    assert.ok(optionOrders.size > 1, 'a ordem das alternativas variou');
  });

  it('responder: salva, troca, mostra no GET; não revela se acertou', async () => {
    const t = await exam();
    const a = data(await t.start());
    const k = await t.key();
    const first = k[0]!;
    const r = await t.answer(a.id, first.id, first.correct);
    assert.equal(r.status, 200);
    assert.deepEqual(data(r), { questionId: first.id, optionId: first.correct });
    assert.ok(!/isCorrect|correct/i.test(JSON.stringify(r.body)));
    await t.answer(a.id, first.id, first.wrong);
    const got = data(await req(t.h, 'GET', `/me/exam-attempts/${a.id}`, undefined, t.S));
    assert.deepEqual(got.answers, { [first.id]: first.wrong });
    assert.equal(t.h.examStore.answers.length, 1);
    assert.ok(t.h.examStore.answers.every((x) => x.isCorrect === null), 'nada é corrigido antes de enviar');
  });

  it('responder: dados inválidos e alternativas que não são da questão', async () => {
    const t = await exam();
    const a = data(await t.start());
    const [q1, q2] = (await t.key()) as [any, any];
    const put = (q: string, body: unknown) => req(t.h, 'PUT', `/me/exam-attempts/${a.id}/answers/${q}`, body, t.S);
    assert.equal((await put(q1.id, {})).status, 422);
    assert.equal((await put(q1.id, { optionId: 'abc' })).status, 422);
    assert.equal((await put(q1.id, { optionId: q1.correct, extra: 1 })).status, 422);
    assert.equal((await put(q1.id, { optionId: q2.correct })).status, 422, 'alternativa de outra questão');
    assert.equal((await put('00000000-0000-4000-8000-000000000000', { optionId: q1.correct })).status, 422, 'questão que não existe na prova');
    assert.equal((await put('nao-uuid', { optionId: q1.correct })).status, 404);
    assert.equal((await t.answer('nao-uuid', q1.id, q1.correct)).status, 404);
    assert.equal(t.h.examStore.answers.length, 0);
  });

  it('só o dono vê, responde e envia a tentativa', async () => {
    const t = await exam();
    const a = data(await t.start());
    const q = (await t.key())[0]!;
    const other = await who(t.h, 'STUDENT', 'colega@exemplo.com.br');
    t.h.store.enroll(other.id, t.c.id);
    assert.equal((await req(t.h, 'GET', `/me/exam-attempts/${a.id}`, undefined, other.token)).status, 404);
    assert.equal((await t.answer(a.id, q.id, q.correct, other.token)).status, 404);
    assert.equal((await t.submit(a.id, other.token)).status, 404);
    assert.equal((await req(t.h, 'GET', `/me/exam-attempts/${a.id}`)).status, 401);
    assert.equal(t.h.examStore.answers.length, 0);
    assert.equal(t.h.examStore.attempts[0]?.status, 'IN_PROGRESS');
  });

  it('enviar: a nota é calculada no servidor; o resultado não revela o gabarito', async () => {
    const t = await exam();
    const { id, result } = await t.take(2, 1);
    assert.equal(result.status, 200);
    const d = data(result);
    assert.deepEqual([d.status, d.grade, d.passed, d.result.correctCount, d.result.totalQuestions, d.result.passingGrade, d.result.timedOut], ['SUBMITTED', 6.67, false, 2, 3, 7, false]);
    assert.deepEqual([d.questions, d.answers], [[], {}], 'depois de enviada, só o resultado');
    assert.ok(!/isCorrect|"correct"/.test(JSON.stringify(result.body)));
    const again = await req(t.h, 'GET', `/me/exam-attempts/${id}`, undefined, t.S);
    assert.deepEqual(data(again), d);
  });

  it('aprovação: nota igual à mínima aprova; abaixo reprova', async () => {
    const t = await exam({ examBody: { passingGrade: 6.67, maxAttempts: null } });
    assert.deepEqual([data((await t.take(2, 1)).result).grade, data((await t.take(2, 1)).result).passed], [6.67, true]);
    assert.equal(data((await t.take(1, 2)).result).passed, false);
  });

  it('enviar é idempotente: reenviar devolve o mesmo resultado sem corrigir de novo', async () => {
    const t = await exam();
    const { id, result } = await t.take(3);
    t.h.clock.t += 60_000;
    const again = await t.submit(id);
    assert.equal(again.status, 200);
    assert.deepEqual(data(again), data(result));
    assert.equal(t.h.audit.actions().filter((x) => x === 'exams.attempt_submitted').length, 1, 'auditado uma vez só');
    assert.equal(t.h.examStore.attempts.length, 1);
  });

  it('depois de enviada: não aceita resposta (409) nem volta a "em andamento"', async () => {
    const t = await exam();
    const { id } = await t.take(1);
    const q = (await t.key())[1]!;
    const r = await t.answer(id, q.id, q.correct);
    assert.equal(r.status, 409);
    assert.equal(data(await req(t.h, 'GET', `/me/exam-attempts/${id}`, undefined, t.S)).status, 'SUBMITTED');
  });

  it('aprovado com 3 de 3 (nota 10); a visão geral mostra histórico, melhor nota e aprovação', async () => {
    const t = await exam();
    await t.take(1, 2);
    const ok = await t.take(3);
    assert.deepEqual([data(ok.result).grade, data(ok.result).passed], [10, true]);
    const ov = data(await t.overview());
    assert.deepEqual([ov.attemptsUsed, ov.attemptsLeft, ov.bestGrade, ov.passed, ov.inProgressAttemptId], [2, 1, 10, true, null]);
    assert.deepEqual(ov.attempts.map((a: any) => [a.number, a.status, a.grade, a.passed]), [[1, 'SUBMITTED', 3.33, false], [2, 'SUBMITTED', 10, true]]);
    assert.equal(ov.canStart, true, 'ainda sobra tentativa');
  });

  it('limite de tentativas: a terceira é a última; a quarta é recusada', async () => {
    const t = await exam();
    for (let i = 0; i < 3; i++) assert.equal((await t.take(1)).result.status, 200);
    const ov = data(await t.overview());
    assert.deepEqual([ov.attemptsUsed, ov.attemptsLeft, ov.canStart, ov.reason], [3, 0, false, 'NO_ATTEMPTS_LEFT']);
    const r = await t.start();
    assert.equal(r.status, 409);
    assert.match(r.body?.message ?? '', /todas as tentativas/);
    assert.equal(t.h.examStore.attempts.length, 3);
  });

  it('o administrador pode aumentar o limite e o aluno ganha novas tentativas', async () => {
    const t = await exam();
    for (let i = 0; i < 3; i++) await t.take(1);
    assert.equal((await t.start()).status, 409);
    await req(t.h, 'PATCH', `/admin/exams/${t.examId}`, { maxAttempts: 4 }, t.A);
    assert.equal((await t.start()).status, 201);
  });

  it('com tentativa em andamento, a visão geral aponta para ela e o limite não impede retomar', async () => {
    const t = await exam({ examBody: { maxAttempts: 1 } });
    const a = data(await t.start());
    const ov = data(await t.overview());
    assert.deepEqual([ov.inProgressAttemptId, ov.attemptsLeft, ov.canStart], [a.id, 0, true]);
    assert.equal((await t.start()).status, 200);
  });

  it('limite de tempo: mostra o prazo; passou do prazo a resposta é recusada e a tentativa é corrigida com o salvo', async () => {
    const t = await exam({ examBody: { timeLimitMinutes: 10 } });
    const a = data(await t.start());
    assert.equal(a.remainingSeconds, 600);
    assert.equal(a.deadline, new Date(t.h.clock.t + 600_000).toISOString());
    const [q1, q2] = (await t.key()) as [any, any];
    assert.equal((await t.answer(a.id, q1.id, q1.correct)).status, 200);
    t.h.clock.t += 5 * 60_000;
    assert.equal(data(await req(t.h, 'GET', `/me/exam-attempts/${a.id}`, undefined, t.S)).remainingSeconds, 300);
    t.h.clock.t += 6 * 60_000; // 11 minutos: o prazo acabou (o token de acesso dura 15)
    const late = await t.answer(a.id, q2.id, q2.correct);
    assert.equal(late.status, 409);
    assert.match(late.body?.message ?? '', /tempo/i);
    const done = data(await req(t.h, 'GET', `/me/exam-attempts/${a.id}`, undefined, t.S));
    assert.deepEqual([done.status, done.grade, done.passed, done.result.timedOut, done.result.correctCount], ['EXPIRED', 3.33, false, true, 1]);
    assert.equal(t.h.examStore.answers.length, 1, 'a resposta fora do prazo não foi gravada');
  });

  it('enviar depois do prazo corrige com o que foi salvo e marca como tempo esgotado', async () => {
    const t = await exam({ examBody: { timeLimitMinutes: 10 } });
    const a = data(await t.start());
    for (const q of await t.key()) await t.answer(a.id, q.id, q.correct);
    t.h.clock.t += 11 * 60_000;
    const r = await t.submit(a.id);
    assert.equal(r.status, 200);
    assert.deepEqual([data(r).status, data(r).grade, data(r).passed, data(r).result.timedOut], ['EXPIRED', 10, true, true]);
  });

  it('iniciar depois do prazo encerra a tentativa vencida (usa uma tentativa) e abre outra', async () => {
    const t = await exam({ examBody: { timeLimitMinutes: 10 } });
    const a = data(await t.start());
    t.h.clock.t += 11 * 60_000;
    const ov = data(await t.overview());
    assert.deepEqual([ov.inProgressAttemptId, ov.attemptsUsed, ov.attempts[0].status], [null, 1, 'EXPIRED']);
    const b = data(await t.start());
    assert.notEqual(b.id, a.id);
    assert.equal(b.number, 2);
  });

  it('prova despublicada: quem já começou pode terminar, mas ninguém inicia nova', async () => {
    const t = await exam();
    const a = data(await t.start());
    await req(t.h, 'POST', `/admin/exams/${t.examId}/unpublish`, undefined, t.A);
    const q = (await t.key())[0]!;
    assert.equal((await t.answer(a.id, q.id, q.correct)).status, 200);
    assert.equal((await t.submit(a.id)).status, 200);
    assert.equal((await t.start()).status, 404);
  });

  it('matrícula suspensa no meio: bloqueia responder e enviar', async () => {
    const t = await exam();
    const a = data(await t.start());
    const q = (await t.key())[0]!;
    t.enrollment.status = 'SUSPENDED';
    assert.equal((await t.answer(a.id, q.id, q.correct)).status, 403);
    assert.equal((await t.submit(a.id)).status, 403);
    t.enrollment.status = 'ACTIVE';
    assert.equal((await t.submit(a.id)).status, 200);
  });

  it('curso arquivado: quem está matriculado ainda faz a avaliação', async () => {
    const t = await exam();
    assert.equal((await req(t.h, 'POST', `/admin/courses/${t.c.id}/archive`, undefined, t.A)).status, 200);
    assert.equal((await t.start()).status, 201);
  });

  it('as rotas novas estão documentadas, com autenticação', async () => {
    const { h } = await exam();
    const doc = h.openapi as any;
    for (const p of ['/api/v1/me/courses/{slug}/exam', '/api/v1/me/courses/{slug}/exam/attempts', '/api/v1/me/exam-attempts/{id}', '/api/v1/me/exam-attempts/{id}/answers/{questionId}', '/api/v1/me/exam-attempts/{id}/submit', '/api/v1/admin/courses/{id}/exam', '/api/v1/admin/exams/{id}/publish', '/api/v1/admin/questions/{id}']) {
      assert.ok(doc.paths[p], p);
    }
    assert.deepEqual(doc.paths['/api/v1/me/exam-attempts/{id}/submit'].post.security, [{ bearerAuth: [] }]);
    assert.ok(doc.paths['/api/v1/admin/exams/{id}/questions'].post.responses['403']);
  });
});
