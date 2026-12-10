import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco das avaliações não executados';
const T0 = '2026-03-01 12:00:00+00';
/** Instante `min` minutos depois de T0. */
const at = (min: number): string => `'${T0}'::timestamptz + interval '${min} minutes'`;

describe('banco: avaliações (migração 0004)', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;
  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  const rejects = (sql: string, re: RegExp | string): void => {
    const r = db.run(sql);
    assert.equal(r.ok, false, `aceitou SQL que deveria recusar:\n${sql}`);
    assert.match(r.stderr, typeof re === 'string' ? new RegExp(re) : re);
  };
  const json = (n: number, correct: number): string =>
    `'${JSON.stringify(Array.from({ length: n }, (_, i) => ({ text: `Alternativa ${i + 1}`, isCorrect: i === correct })))}'::jsonb`;
  /** Cria questão pela função; devolve ids da questão e das alternativas, em ordem. */
  const question = (exam: string, over: { correct?: number; n?: number; weight?: number } = {}): { id: string; options: string[] } => {
    const id = db.scalar(`select exam_save_question('${exam}', null, 'Enunciado?', ${over.weight ?? 1}, ${json(over.n ?? 3, over.correct ?? 0)})`);
    return { id, options: db.rows(`select id from exam_options where question_id = '${id}' order by position`).map((r) => r[0] as string) };
  };
  const newExam = (over: { max?: number | null; limit?: number | null; passing?: number; publish?: boolean; course?: string } = {}): { exam: string; course: string } => {
    const course = over.course ?? fx.course();
    const max = over.max === undefined ? 3 : over.max;
    const exam = db.scalar(
      `insert into exams (course_id, title, passing_grade, max_attempts, time_limit_minutes) values ('${course}', 'Final', ${over.passing ?? 7}, ${max === null ? 'null' : max}, ${over.limit ?? 'null'}) returning id`,
    );
    return { exam, course };
  };
  const publish = (exam: string): string => db.scalar(`select exam_set_status('${exam}', 'PUBLISHED')`);
  const student = (course: string, status = 'ACTIVE'): { user: string; enrollment: string } => {
    const user = fx.user();
    return { user, enrollment: fx.enrollment(user, course, status) };
  };
  const start = (en: string, user: string, exam: string, t = 0): { outcome: string; attempt: string } => {
    const [outcome = '', attempt = ''] = db.rows(`select outcome, attempt_id from exam_start_attempt('${en}', '${user}', '${exam}', ${at(t)})`)[0] ?? [];
    return { outcome, attempt };
  };
  const answer = (attempt: string, user: string, q: string, o: string, t = 1): string => db.scalar(`select exam_save_answer('${attempt}', '${user}', '${q}', '${o}', ${at(t)})`);
  const submit = (attempt: string, user: string, t = 2): string => db.scalar(`select exam_submit('${attempt}', '${user}', ${at(t)})`);
  const state = (attempt: string): string => db.rows(`select status, grade, passed from exam_attempts where id = '${attempt}'`)[0]?.join('|') ?? '';
  /** Prova publicada com `n` questões (a 1ª alternativa é a correta), mais um aluno matriculado. */
  const ready = (n = 4, over: Parameters<typeof newExam>[0] = {}) => {
    const { exam, course } = newExam(over);
    const qs = Array.from({ length: n }, () => question(exam));
    assert.equal(publish(exam), 'ok');
    return { exam, course, qs, ...student(course) };
  };

  describe('estrutura', () => {
    it('só uma avaliação por curso', () => {
      const { course } = newExam();
      rejects(`insert into exams (course_id, title) values ('${course}', 'outra')`, 'exams_course_id_key');
    });

    it('exam_save_question: cria na ordem, recusa alternativas inválidas e devolve nulo para prova inexistente', () => {
      const { exam } = newExam();
      const q1 = question(exam);
      const q2 = question(exam);
      assert.equal(db.rows(`select position from exam_questions where exam_id = '${exam}' order by position`).join(';'), '1;2');
      assert.ok(q1.id !== q2.id);
      assert.equal(db.scalar(`select exam_save_question('00000000-0000-4000-8000-000000000000', null, 'x', 1, ${json(3, 0)})`), '');
      for (const [n, c] of [[1, 0], [7, 0], [3, -1]] as const) rejects(`select exam_save_question('${exam}', null, 'x', 1, ${json(n, c)})`, 'exam_invalid_options');
      rejects(`select exam_save_question('${exam}', null, 'x', 1, '[{"text":"a","isCorrect":true},{"text":"b","isCorrect":true}]'::jsonb)`, 'exam_invalid_options');
      assert.equal(db.scalar(`select count(*) from exam_questions where exam_id = '${exam}'`), '2', 'nada ficou pela metade');
    });

    it('substituir uma questão troca enunciado, peso e alternativas; questão de outra prova devolve nulo', () => {
      const { exam } = newExam();
      const other = newExam().exam;
      const q = question(exam);
      assert.equal(db.scalar(`select exam_save_question('${exam}', '${q.id}', 'Novo?', 2.5, ${json(2, 1)})`), q.id);
      assert.equal(db.rows(`select statement, weight::text from exam_questions where id = '${q.id}'`)[0]?.join('|'), 'Novo?|2.50');
      assert.equal(db.rows(`select text, is_correct from exam_options where question_id = '${q.id}' order by position`).join(';'), 'Alternativa 1,f;Alternativa 2,t');
      assert.equal(db.scalar(`select exam_save_question('${other}', '${q.id}', 'x', 1, ${json(2, 0)})`), '');
      assert.equal(db.scalar(`select statement from exam_questions where id = '${q.id}'`), 'Novo?');
    });

    it('20 questões criadas ao mesmo tempo não repetem nem pulam posição', async () => {
      const { exam } = newExam();
      const rs = await Promise.all(Array.from({ length: 20 }, () => db.runAsync(`select exam_save_question('${exam}', null, 'Q', 1, ${json(3, 1)})`)));
      assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? '');
      assert.equal(db.rows(`select position from exam_questions where exam_id = '${exam}' order by position`).map((r) => r[0]).join(','), Array.from({ length: 20 }, (_, i) => i + 1).join(','));
    });

    it('publicar exige questões completas; voltar a rascunho sempre vale', () => {
      const { exam } = newExam();
      assert.equal(publish(exam), 'incomplete', 'sem questões');
      const q = question(exam);
      db.run(`delete from exam_options where id = '${q.options[1]}'`);
      db.run(`delete from exam_options where id = '${q.options[2]}'`);
      assert.equal(publish(exam), 'incomplete', 'uma alternativa só');
      db.run(`update exam_options set is_correct = false where id = '${q.options[0]}'`);
      db.run(`insert into exam_options (question_id, text, position) values ('${q.id}', 'b', 2)`);
      assert.equal(publish(exam), 'incomplete', 'nenhuma correta');
      db.run(`update exam_options set is_correct = true where id = '${q.options[0]}'`);
      assert.equal(publish(exam), 'ok');
      assert.equal(db.scalar(`select status from exams where id = '${exam}'`), 'PUBLISHED');
      assert.equal(db.scalar(`select exam_set_status('${exam}', 'DRAFT')`), 'ok');
      assert.equal(db.scalar(`select exam_set_status('00000000-0000-4000-8000-000000000000', 'DRAFT')`), 'not_found');
    });
  });

  describe('trava de conteúdo', () => {
    it('sem tentativas tudo pode mudar (inclusive apagar a prova); com tentativa, nada em questões e alternativas', () => {
      const free = newExam();
      const fq = question(free.exam);
      accepts(`update exam_questions set statement = 'x' where id = '${fq.id}'`);
      accepts(`delete from exams where id = '${free.exam}'`);

      const { exam, qs, user, enrollment } = ready(2);
      const a = start(enrollment, user, exam);
      assert.equal(a.outcome, 'created');
      const q = qs[0] as { id: string; options: string[] };
      rejects(`update exam_questions set statement = 'mudou' where id = '${q.id}'`, 'exam_locked');
      rejects(`update exam_options set is_correct = not is_correct where id = '${q.options[0]}'`, 'exam_locked');
      rejects(`insert into exam_options (question_id, text, position) values ('${q.id}', 'nova', 9)`, 'exam_locked');
      rejects(`delete from exam_options where id = '${q.options[2]}'`, 'exam_locked');
      rejects(`insert into exam_questions (exam_id, statement, position) values ('${exam}', 'nova', 9)`, 'exam_locked');
      rejects(`delete from exam_questions where id = '${q.id}'`, 'exam_locked');
      rejects(`select exam_save_question('${exam}', '${q.id}', 'x', 1, ${json(2, 0)})`, 'exam_locked');
      rejects(`select exam_save_question('${exam}', null, 'x', 1, ${json(2, 0)})`, 'exam_locked');
      assert.equal(db.scalar(`select statement from exam_questions where id = '${q.id}'`), 'Enunciado?');
      rejects(`delete from exams where id = '${exam}'`, /exam_locked|violates foreign key/);
    });
    const accepts = (sql: string): void => {
      const r = db.run(sql);
      assert.equal(r.ok, true, r.stderr);
    };
  });

  describe('iniciar tentativa', () => {
    it('cria a primeira tentativa em andamento e numera as seguintes', () => {
      const { exam, user, enrollment } = ready();
      const a = start(enrollment, user, exam);
      assert.equal(a.outcome, 'created');
      assert.equal(state(a.attempt), 'IN_PROGRESS||');
      assert.equal(db.scalar(`select attempt_number from exam_attempts where id = '${a.attempt}'`), '1');
      assert.equal(submit(a.attempt, user), 'ok');
      const b = start(enrollment, user, exam, 3);
      assert.equal(b.outcome, 'created');
      assert.equal(db.scalar(`select attempt_number from exam_attempts where id = '${b.attempt}'`), '2');
    });

    it('com uma tentativa em andamento, retoma a mesma', () => {
      const { exam, user, enrollment } = ready();
      const a = start(enrollment, user, exam);
      const b = start(enrollment, user, exam, 1);
      assert.deepEqual([b.outcome, b.attempt], ['resumed', a.attempt]);
      assert.equal(db.scalar(`select count(*) from exam_attempts where enrollment_id = '${enrollment}'`), '1');
    });

    it('recusa: dono diferente, matrícula inativa ou vencida, prova em rascunho ou de outro curso', () => {
      const { exam, course, user, enrollment } = ready();
      assert.equal(start(enrollment, fx.user(), exam).outcome, 'no_access');
      const sus = student(course, 'SUSPENDED');
      assert.equal(start(sus.enrollment, sus.user, exam).outcome, 'no_access');
      const u = fx.user();
      const { itemId } = fx.order(u, course);
      const exp = db.scalar(
        `insert into enrollments (user_id, course_id, order_item_id, source, status, access_type, started_at, expires_at)
         values ('${u}', '${course}', '${itemId}', 'PAYMENT', 'ACTIVE', 'TEMPORARY', '${T0}'::timestamptz - interval '40 days', '${T0}'::timestamptz - interval '1 minute') returning id`,
      );
      assert.equal(start(exp, u, exam).outcome, 'no_access');
      assert.equal(db.scalar(`select exam_set_status('${exam}', 'DRAFT')`), 'ok');
      assert.equal(start(enrollment, user, exam).outcome, 'unavailable');
      assert.equal(db.scalar(`select exam_set_status('${exam}', 'PUBLISHED')`), 'ok');
      const foreign = ready().exam;
      assert.equal(start(enrollment, user, foreign).outcome, 'unavailable', 'prova de outro curso');
      assert.equal(db.scalar(`select count(*) from exam_attempts where enrollment_id in ('${enrollment}', '${sus.enrollment}', '${exp}')`), '0');
    });

    it('limite de tentativas: a última é a de número igual ao limite; ilimitado nunca esgota', () => {
      const lim = ready(2, { max: 2 });
      for (let i = 0; i < 2; i++) {
        const a = start(lim.enrollment, lim.user, lim.exam, i * 5);
        assert.equal(a.outcome, 'created');
        submit(a.attempt, lim.user, i * 5 + 1);
      }
      assert.equal(start(lim.enrollment, lim.user, lim.exam, 20).outcome, 'no_attempts_left');
      const other = student(lim.course);
      assert.equal(start(other.enrollment, other.user, lim.exam, 20).outcome, 'created', 'o limite é por matrícula');

      const unl = ready(2, { max: null });
      for (let i = 0; i < 6; i++) submit(start(unl.enrollment, unl.user, unl.exam, i * 5).attempt, unl.user, i * 5 + 1);
      assert.equal(db.scalar(`select count(*) from exam_attempts where enrollment_id = '${unl.enrollment}'`), '6');
    });

    it('10 inícios simultâneos da mesma matrícula geram uma única tentativa', async () => {
      const { exam, user, enrollment } = ready();
      const rs = await Promise.all(Array.from({ length: 10 }, () => db.runAsync(`select outcome from exam_start_attempt('${enrollment}', '${user}', '${exam}', ${at(0)})`)));
      assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? '');
      assert.equal(db.scalar(`select count(*) from exam_attempts where enrollment_id = '${enrollment}'`), '1');
      assert.equal(rs.filter((r) => r.stdout.trim() === 'created').length, 1);
    });

    it('com limite de 1 tentativa, inícios simultâneos não passam do limite', async () => {
      const { exam, user, enrollment } = ready(2, { max: 1 });
      const first = start(enrollment, user, exam);
      submit(first.attempt, user);
      const rs = await Promise.all(Array.from({ length: 8 }, () => db.runAsync(`select outcome from exam_start_attempt('${enrollment}', '${user}', '${exam}', ${at(5)})`)));
      assert.ok(rs.every((r) => r.stdout.trim() === 'no_attempts_left'), rs.map((r) => r.stdout).join());
      assert.equal(db.scalar(`select count(*) from exam_attempts where enrollment_id = '${enrollment}'`), '1');
    });
  });

  describe('respostas', () => {
    it('salva, troca (sem duplicar) e recusa alternativa que não é da questão ou questão de outra prova', () => {
      const { exam, qs, user, enrollment } = ready(2);
      const [q1, q2] = qs as [{ id: string; options: string[] }, { id: string; options: string[] }];
      const a = start(enrollment, user, exam).attempt;
      assert.equal(answer(a, user, q1.id, q1.options[1] as string), 'ok');
      assert.equal(answer(a, user, q1.id, q1.options[0] as string), 'ok');
      assert.equal(db.scalar(`select count(*) from exam_answers where attempt_id = '${a}'`), '1');
      assert.equal(db.scalar(`select option_id from exam_answers where attempt_id = '${a}'`), q1.options[0]);
      assert.equal(answer(a, user, q1.id, q2.options[0] as string), 'invalid', 'alternativa de outra questão');
      const alien = ready(1);
      const aq = alien.qs[0] as { id: string; options: string[] };
      assert.equal(answer(a, user, aq.id, aq.options[0] as string), 'invalid', 'questão de outra prova');
      assert.equal(db.scalar(`select is_correct is null from exam_answers where attempt_id = '${a}'`), 't', 'a resposta não é corrigida ao salvar');
    });

    it('só o dono salva; depois de enviada a tentativa fecha; matrícula suspensa no meio bloqueia', () => {
      const { exam, qs, user, enrollment } = ready(2);
      const q = qs[0] as { id: string; options: string[] };
      const a = start(enrollment, user, exam).attempt;
      assert.equal(answer(a, fx.user(), q.id, q.options[0] as string), 'not_found');
      db.run(`update enrollments set status = 'SUSPENDED' where id = '${enrollment}'`);
      assert.equal(answer(a, user, q.id, q.options[0] as string), 'no_access');
      assert.equal(submit(a, user), 'no_access');
      db.run(`update enrollments set status = 'ACTIVE' where id = '${enrollment}'`);
      assert.equal(answer(a, user, q.id, q.options[0] as string), 'ok');
      assert.equal(submit(a, user), 'ok');
      assert.equal(answer(a, user, q.id, q.options[1] as string), 'closed');
    });

    it('com limite de tempo: salva até o prazo e recusa depois', () => {
      const { exam, qs, user, enrollment } = ready(2, { limit: 30 });
      const q = qs[0] as { id: string; options: string[] };
      const a = start(enrollment, user, exam).attempt;
      assert.equal(answer(a, user, q.id, q.options[0] as string, 30), 'ok', 'exatamente no prazo ainda vale');
      assert.equal(answer(a, user, q.id, q.options[1] as string, 31), 'expired');
      assert.equal(db.scalar(`select option_id from exam_answers where attempt_id = '${a}'`), q.options[0], 'a resposta fora do prazo não entrou');
    });
  });

  describe('correção (feita no banco)', () => {
    it('nota = 10 × pesos certos ÷ pesos totais; aprovação a partir da nota mínima; sem resposta conta como errada', () => {
      const { exam, qs, user, enrollment } = ready(10);
      const a = start(enrollment, user, exam).attempt;
      qs.forEach((q, i) => {
        if (i < 6) answer(a, user, q.id, q.options[0] as string); // 6 certas
        else if (i < 8) answer(a, user, q.id, q.options[1] as string); // 2 erradas; 2 em branco
      });
      assert.equal(submit(a, user), 'ok');
      assert.equal(state(a), 'SUBMITTED|6.00|f');
      assert.equal(db.scalar(`select count(*) from exam_answers where attempt_id = '${a}' and is_correct`), '6');
      assert.ok(db.scalar(`select submitted_at from exam_attempts where id = '${a}'`).length > 0);

      const b = start(enrollment, user, exam, 5).attempt;
      qs.forEach((q, i) => answer(b, user, q.id, q.options[i < 7 ? 0 : 2] as string, 6));
      submit(b, user, 7);
      assert.equal(state(b), 'SUBMITTED|7.00|t', 'exatamente a nota mínima aprova');
    });

    it('os pesos mandam: questão de peso 3 vale três vezes uma de peso 1; arredonda a 2 casas', () => {
      const { exam, course } = newExam({ passing: 7 });
      const heavy = question(exam, { weight: 3 });
      const light = question(exam, { weight: 1 });
      const third = question(exam, { weight: 1 });
      publish(exam);
      const s = student(course);
      const a = start(s.enrollment, s.user, exam).attempt;
      answer(a, s.user, heavy.id, heavy.options[0] as string);
      submit(a, s.user);
      assert.equal(state(a), 'SUBMITTED|6.00|f', '3 de 5');
      const b = start(s.enrollment, s.user, exam, 5).attempt;
      answer(b, s.user, light.id, light.options[0] as string, 6);
      answer(b, s.user, third.id, third.options[0] as string, 6);
      submit(b, s.user, 7);
      assert.equal(state(b), 'SUBMITTED|4.00|f', '2 de 5');
      const c = start(s.enrollment, s.user, exam, 9).attempt;
      for (const q of [heavy, light]) answer(c, s.user, q.id, q.options[0] as string, 10);
      submit(c, s.user, 11);
      assert.equal(state(c), 'SUBMITTED|8.00|t', '4 de 5');
      const odd = newExam();
      const q3 = [question(odd.exam), question(odd.exam), question(odd.exam)];
      publish(odd.exam);
      const t = student(odd.course);
      const d = start(t.enrollment, t.user, odd.exam).attempt;
      for (const q of q3.slice(0, 2)) answer(d, t.user, q.id, q.options[0] as string);
      submit(d, t.user);
      assert.equal(state(d), 'SUBMITTED|6.67|f', '2 de 3 arredonda para 6,67');
    });

    it('nota máxima e mínima: tudo certo = 10; nada respondido = 0', () => {
      const { exam, qs, user, enrollment } = ready(3);
      const a = start(enrollment, user, exam).attempt;
      submit(a, user);
      assert.equal(state(a), 'SUBMITTED|0.00|f');
      const b = start(enrollment, user, exam, 5).attempt;
      for (const q of qs) answer(b, user, q.id, q.options[0] as string, 6);
      submit(b, user, 7);
      assert.equal(state(b), 'SUBMITTED|10.00|t');
    });

    it('enviar é idempotente e só o dono envia', () => {
      const { exam, qs, user, enrollment } = ready(2);
      const a = start(enrollment, user, exam).attempt;
      answer(a, user, (qs[0] as { id: string }).id, (qs[0] as { options: string[] }).options[0] as string);
      assert.equal(submit(a, fx.user()), 'not_found');
      assert.equal(submit(a, user), 'ok');
      const before = state(a);
      assert.equal(submit(a, user, 50), 'already');
      assert.equal(state(a), before, 'não corrige de novo');
    });

    it('envios simultâneos corrigem uma única vez', async () => {
      const { exam, qs, user, enrollment } = ready(2);
      const a = start(enrollment, user, exam).attempt;
      answer(a, user, (qs[0] as { id: string }).id, (qs[0] as { options: string[] }).options[0] as string);
      const rs = await Promise.all(Array.from({ length: 8 }, () => db.runAsync(`select exam_submit('${a}', '${user}', ${at(2)})`)));
      const out = rs.map((r) => r.stdout.trim()).sort();
      assert.deepEqual(out, ['already', 'already', 'already', 'already', 'already', 'already', 'already', 'ok']);
    });

    it('depois do prazo: corrigida com o que foi salvo no prazo e marcada EXPIRED, com horário de envio igual ao prazo', () => {
      const { exam, qs, user, enrollment } = ready(2, { limit: 30 });
      const a = start(enrollment, user, exam).attempt;
      answer(a, user, (qs[0] as { id: string }).id, (qs[0] as { options: string[] }).options[0] as string, 10);
      assert.equal(submit(a, user, 45), 'ok');
      assert.equal(state(a), 'EXPIRED|5.00|f');
      assert.equal(db.scalar(`select submitted_at = '${T0}'::timestamptz + interval '30 minutes' from exam_attempts where id = '${a}'`), 't');
    });

    it('iniciar depois do prazo encerra a tentativa vencida (conta como usada) e abre outra', () => {
      const { exam, qs, user, enrollment } = ready(2, { limit: 10, max: 2 });
      const a = start(enrollment, user, exam).attempt;
      answer(a, user, (qs[0] as { id: string }).id, (qs[0] as { options: string[] }).options[0] as string, 5);
      const b = start(enrollment, user, exam, 60);
      assert.equal(b.outcome, 'created');
      assert.equal(state(a), 'EXPIRED|5.00|f');
      assert.equal(db.scalar(`select attempt_number from exam_attempts where id = '${b.attempt}'`), '2');
      // a segunda também estoura: o limite de 2 já foi usado
      assert.equal(db.scalar(`select exam_close_expired('${enrollment}', '${exam}', ${at(120)})`), '1');
      assert.equal(start(enrollment, user, exam, 121).outcome, 'no_attempts_left');
    });

    it('as notas e a aprovação ficam registradas por tentativa mesmo se a nota mínima da prova mudar depois', () => {
      const { exam, qs, user, enrollment } = ready(2, { passing: 5 });
      const a = start(enrollment, user, exam).attempt;
      answer(a, user, (qs[0] as { id: string }).id, (qs[0] as { options: string[] }).options[0] as string);
      submit(a, user);
      assert.equal(state(a), 'SUBMITTED|5.00|t');
      db.run(`update exams set passing_grade = 9 where id = '${exam}'`);
      assert.equal(state(a), 'SUBMITTED|5.00|t');
    });
  });
});
