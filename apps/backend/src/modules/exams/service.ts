import { conflict, forbidden, notFound, validationError } from '../../http/errors.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type { AttemptRecord, AuditLog, ExamRecord, ExamRepository, ExamWrite, ExamWriteOutcome, LearningRepository } from '../../ports.ts';
import { summarize } from '../learning/service.ts';
import { REQUIRED_PERCENT } from '../learning/progress.ts';
import { answerSchema, createExamSchema, publishProblems, questionSchema, toExamWrite, toQuestionWrite, updateExamSchema } from './schema.ts';
import { seededShuffle } from './shuffle.ts';

export interface ExamsDeps {
  exams: ExamRepository;
  learning: LearningRepository;
  audit: AuditLog;
  log: Logger;
  now: () => Date;
}
export interface Actor {
  userId: string;
  ip?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_ACCESS = 'Você não tem acesso ativo a este curso.';
const LOCKED = 'Esta avaliação já tem tentativas: as questões e alternativas não podem mais ser alteradas.';
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const needUuid = (id: string, what: string): string => {
  if (!UUID.test(id)) throw notFound(`${what} não encontrado(a).`);
  return id;
};

async function audit(deps: ExamsDeps, actor: Actor, action: string, entityType: string, entityId: string, metadata?: Record<string, string | number | boolean | null>): Promise<void> {
  try {
    await deps.audit.record({ actorUserId: actor.userId, action, entityType, entityId, ...(metadata ? { metadata } : {}), ip: actor.ip ?? null });
  } catch (err) {
    deps.log.error('audit.failed', { action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

// --- Administração -----------------------------------------------------------

/** Visão completa (com gabarito) — só para administradores. */
function adminExam(e: ExamRecord) {
  return {
    id: e.id,
    courseId: e.courseId,
    title: e.title,
    description: e.description,
    passingGrade: e.passingGrade,
    maxAttempts: e.maxAttempts,
    timeLimitMinutes: e.timeLimitMinutes,
    status: e.status,
    attemptCount: e.attemptCount,
    contentLocked: e.attemptCount > 0,
    createdAt: e.createdAt.toISOString(),
    updatedAt: e.updatedAt.toISOString(),
    questions: e.questions.map((q) => ({
      id: q.id,
      statement: q.statement,
      weight: q.weight,
      position: q.position,
      options: q.options.map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect, position: o.position })),
    })),
    publishProblems: e.status === 'PUBLISHED' ? [] : publishProblems(e),
  };
}

function failWrite(r: ExamWriteOutcome, what: string): string {
  if (r.kind === 'ok') return r.id;
  if (r.kind === 'locked') throw conflict(LOCKED);
  if (r.kind === 'duplicate') throw conflict('Este curso já tem uma avaliação.');
  throw notFound(`${what} não encontrado(a).`);
}

async function loadExam(deps: ExamsDeps, id: string): Promise<ExamRecord> {
  const exam = await deps.exams.findById(needUuid(id, 'Avaliação'));
  if (exam === null) throw notFound('Avaliação não encontrada.');
  return exam;
}

export async function getAdminExam(deps: ExamsDeps, courseId: string) {
  if (!UUID.test(courseId) || !(await deps.exams.courseExists(courseId))) throw notFound('Curso não encontrado.');
  const exam = await deps.exams.findByCourseId(courseId);
  if (exam === null) throw notFound('Este curso ainda não tem avaliação.');
  return adminExam(exam);
}

export async function createExam(deps: ExamsDeps, actor: Actor, courseId: string, body: unknown) {
  const write = toExamWrite(validate(createExamSchema, body));
  if (!UUID.test(courseId) || !(await deps.exams.courseExists(courseId))) throw notFound('Curso não encontrado.');
  const id = failWrite(await deps.exams.create(courseId, write), 'Curso');
  await audit(deps, actor, 'exams.exam_created', 'exam', id);
  return adminExam(await loadExam(deps, id));
}

export async function updateExam(deps: ExamsDeps, actor: Actor, id: string, body: unknown) {
  const patch = validate(updateExamSchema, body);
  const exam = await loadExam(deps, id);
  // Nota mínima e tempo valem para tentativas já feitas ou em andamento: não mudam depois que existem tentativas.
  if (exam.attemptCount > 0 && ((patch.passingGrade !== undefined && patch.passingGrade !== exam.passingGrade) || (patch.timeLimitMinutes !== undefined && patch.timeLimitMinutes !== exam.timeLimitMinutes))) {
    throw conflict('Esta avaliação já tem tentativas: nota mínima e tempo limite não podem mais mudar.');
  }
  const change: Partial<ExamWrite> = {};
  if (patch.title !== undefined) change.title = patch.title;
  if (patch.description !== undefined) change.description = patch.description;
  if (patch.passingGrade !== undefined) change.passingGrade = patch.passingGrade;
  if (patch.maxAttempts !== undefined) change.maxAttempts = patch.maxAttempts;
  if (patch.timeLimitMinutes !== undefined) change.timeLimitMinutes = patch.timeLimitMinutes;
  failWrite(await deps.exams.update(exam.id, change), 'Avaliação');
  await audit(deps, actor, 'exams.exam_updated', 'exam', exam.id);
}

export async function setExamStatus(deps: ExamsDeps, actor: Actor, id: string, status: 'DRAFT' | 'PUBLISHED') {
  const exam = await loadExam(deps, id);
  if (exam.status === status) throw conflict(status === 'PUBLISHED' ? 'A avaliação já está publicada.' : 'A avaliação já está em rascunho.');
  if (status === 'PUBLISHED') {
    const problems = publishProblems(exam);
    if (problems.length > 0) throw validationError(Object.fromEntries(problems.map((p, i) => [`questions.${i + 1}`, p])));
  }
  const r = await deps.exams.setStatus(exam.id, status);
  if (r === 'not_found') throw notFound('Avaliação não encontrada.');
  if (r === 'incomplete') throw conflict('A avaliação está incompleta: confira as questões e alternativas.');
  await audit(deps, actor, status === 'PUBLISHED' ? 'exams.exam_published' : 'exams.exam_unpublished', 'exam', exam.id);
}

export async function addQuestion(deps: ExamsDeps, actor: Actor, examId: string, body: unknown) {
  const write = toQuestionWrite(validate(questionSchema, body));
  const exam = await loadExam(deps, examId);
  if (exam.attemptCount > 0) throw conflict(LOCKED);
  const id = failWrite(await deps.exams.saveQuestion(exam.id, null, write), 'Avaliação');
  await audit(deps, actor, 'exams.question_added', 'exam_question', id);
  return adminExam(await loadExam(deps, exam.id));
}

export async function updateQuestion(deps: ExamsDeps, actor: Actor, questionId: string, body: unknown) {
  const write = toQuestionWrite(validate(questionSchema, body));
  const exam = await deps.exams.findByQuestionId(needUuid(questionId, 'Questão'));
  if (exam === null) throw notFound('Questão não encontrada.');
  if (exam.attemptCount > 0) throw conflict(LOCKED);
  failWrite(await deps.exams.saveQuestion(exam.id, questionId, write), 'Questão');
  await audit(deps, actor, 'exams.question_updated', 'exam_question', questionId);
  return adminExam(await loadExam(deps, exam.id));
}

export async function deleteQuestion(deps: ExamsDeps, actor: Actor, questionId: string) {
  const exam = await deps.exams.findByQuestionId(needUuid(questionId, 'Questão'));
  if (exam === null) throw notFound('Questão não encontrada.');
  if (exam.attemptCount > 0) throw conflict(LOCKED);
  if (exam.status === 'PUBLISHED' && exam.questions.length <= 1) throw conflict('Despublique a avaliação antes de apagar a última questão.');
  failWrite(await deps.exams.deleteQuestion(questionId), 'Questão');
  await audit(deps, actor, 'exams.question_deleted', 'exam_question', questionId);
}

// --- Aluno -------------------------------------------------------------------

export interface Learner {
  userId: string;
}

const attemptSummary = (a: AttemptRecord) => ({
  id: a.id,
  number: a.attemptNumber,
  status: a.status,
  startedAt: a.startedAt.toISOString(),
  submittedAt: iso(a.submittedAt),
  grade: a.grade,
  passed: a.passed,
});

function deadline(exam: ExamRecord, a: AttemptRecord): Date | null {
  return exam.timeLimitMinutes === null ? null : new Date(a.startedAt.getTime() + exam.timeLimitMinutes * 60_000);
}

/** Entrada comum: matrícula ativa pelo endereço do curso + a avaliação publicada dele. */
async function examContext(deps: ExamsDeps, who: Learner, slug: string) {
  const access = /^[a-z0-9-]{1,80}$/.test(slug) ? await deps.learning.findActiveEnrollmentBySlug(who.userId, slug, deps.now()) : null;
  if (access === null) throw forbidden(NO_ACCESS);
  const exam = await deps.exams.findByCourseId(access.courseId);
  if (exam === null || exam.status !== 'PUBLISHED') throw notFound('Este curso não tem avaliação disponível.');
  const progress = summarize(await deps.learning.loadOutline(access.courseId, access.id));
  return { access, exam, progress };
}

export async function examOverview(deps: ExamsDeps, who: Learner, slug: string) {
  const { access, exam, progress } = await examContext(deps, who, slug);
  await deps.exams.closeExpired(access.id, exam.id, deps.now());
  const attempts = await deps.exams.listAttempts(access.id, exam.id);
  const used = attempts.length;
  const left = exam.maxAttempts === null ? null : Math.max(0, exam.maxAttempts - used);
  const inProgress = attempts.find((a) => a.status === 'IN_PROGRESS') ?? null;
  const graded = attempts.filter((a) => a.grade !== null);
  const reason = inProgress !== null ? null : !progress.eligibleForExam ? 'NOT_ELIGIBLE' : left === 0 ? 'NO_ATTEMPTS_LEFT' : null;
  return {
    exam: { id: exam.id, title: exam.title, description: exam.description, passingGrade: exam.passingGrade, maxAttempts: exam.maxAttempts, timeLimitMinutes: exam.timeLimitMinutes, questionCount: exam.questions.length },
    progress,
    attemptsUsed: used,
    attemptsLeft: left,
    inProgressAttemptId: inProgress?.id ?? null,
    canStart: progress.eligibleForExam && (left === null || left > 0 || inProgress !== null),
    reason,
    bestGrade: graded.length === 0 ? null : Math.max(...graded.map((a) => a.grade as number)),
    passed: attempts.some((a) => a.passed === true),
    attempts: attempts.map(attemptSummary),
  };
}

/** Questões do aluno: sem gabarito, sem peso, em ordem embaralhada por tentativa. */
function attemptQuestions(exam: ExamRecord, a: AttemptRecord) {
  const ordered = seededShuffle(exam.questions, `q:${a.id}`);
  return ordered.map((q, i) => ({
    id: q.id,
    number: i + 1,
    statement: q.statement,
    options: seededShuffle(q.options, `o:${a.id}:${q.id}`).map((o) => ({ id: o.id, text: o.text })),
  }));
}

function attemptView(deps: ExamsDeps, exam: ExamRecord, a: AttemptRecord) {
  const base = { ...attemptSummary(a), examId: exam.id, examTitle: exam.title, passingGrade: exam.passingGrade };
  if (a.status === 'IN_PROGRESS') {
    const end = deadline(exam, a);
    return {
      ...base,
      deadline: iso(end),
      remainingSeconds: end === null ? null : Math.max(0, Math.floor((end.getTime() - deps.now().getTime()) / 1000)),
      questions: attemptQuestions(exam, a),
      answers: Object.fromEntries(a.answers.filter((x) => x.optionId !== null).map((x) => [x.questionId, x.optionId])),
      result: null,
    };
  }
  // Encerrada: só o resultado. O gabarito não é revelado, para a prova não vazar entre tentativas.
  return {
    ...base,
    deadline: null,
    remainingSeconds: null,
    questions: [],
    answers: {},
    result: {
      grade: a.grade,
      passed: a.passed,
      correctCount: a.answers.filter((x) => x.isCorrect === true).length,
      totalQuestions: exam.questions.length,
      passingGrade: exam.passingGrade,
      timedOut: a.status === 'EXPIRED',
    },
  };
}

export async function startAttempt(deps: ExamsDeps, who: Learner, slug: string) {
  const { access, exam, progress } = await examContext(deps, who, slug);
  if (!progress.eligibleForExam) {
    throw conflict(`Conclua ao menos ${REQUIRED_PERCENT}% das aulas obrigatórias para fazer a avaliação (você está em ${progress.percent}%).`);
  }
  const r = await deps.exams.startAttempt({ enrollmentId: access.id, userId: who.userId, examId: exam.id, now: deps.now() });
  if (r.kind === 'no_access') throw forbidden(NO_ACCESS);
  if (r.kind === 'unavailable') throw notFound('Este curso não tem avaliação disponível.');
  if (r.kind === 'no_attempts_left') throw conflict('Você já usou todas as tentativas desta avaliação.');
  const found = await deps.exams.findAttempt(r.attemptId, who.userId);
  if (found === null) throw notFound('Tentativa não encontrada.');
  return { created: r.kind === 'created', attempt: attemptView(deps, exam, found.attempt) };
}

async function ownAttempt(deps: ExamsDeps, who: Learner, attemptId: string) {
  const first = UUID.test(attemptId) ? await deps.exams.findAttempt(attemptId, who.userId) : null;
  if (first === null) throw notFound('Tentativa não encontrada.');
  const exam = await deps.exams.findById(first.attempt.examId);
  if (exam === null) throw notFound('Tentativa não encontrada.');
  // Tentativa vencida é encerrada e corrigida na primeira vez que alguém olha para ela.
  await deps.exams.closeExpired(first.attempt.enrollmentId, exam.id, deps.now());
  const found = (await deps.exams.findAttempt(attemptId, who.userId)) ?? first;
  return { exam, attempt: found.attempt, courseId: found.courseId };
}

export async function getAttempt(deps: ExamsDeps, who: Learner, attemptId: string) {
  const { exam, attempt } = await ownAttempt(deps, who, attemptId);
  return attemptView(deps, exam, attempt);
}

export async function saveAnswer(deps: ExamsDeps, who: Learner, attemptId: string, questionId: string, body: unknown) {
  const { optionId } = validate(answerSchema, body);
  if (!UUID.test(attemptId)) throw notFound('Tentativa não encontrada.');
  if (!UUID.test(questionId)) throw notFound('Questão não encontrada.');
  const r = await deps.exams.saveAnswer({ attemptId, userId: who.userId, questionId, optionId, now: deps.now() });
  if (r === 'not_found') throw notFound('Tentativa não encontrada.');
  if (r === 'no_access') throw forbidden(NO_ACCESS);
  if (r === 'closed') throw conflict('Esta tentativa já foi enviada.');
  if (r === 'invalid') throw validationError({ optionId: 'Alternativa inválida para esta questão.' });
  if (r === 'expired') {
    await deps.exams.submit({ attemptId, userId: who.userId, now: deps.now() });
    throw conflict('O tempo da avaliação acabou: a tentativa foi encerrada e corrigida com as respostas salvas no prazo.');
  }
  return { questionId, optionId };
}

export async function submitAttempt(deps: ExamsDeps, who: Learner, attemptId: string) {
  if (!UUID.test(attemptId)) throw notFound('Tentativa não encontrada.');
  const r = await deps.exams.submit({ attemptId, userId: who.userId, now: deps.now() });
  if (r === 'not_found') throw notFound('Tentativa não encontrada.');
  if (r === 'no_access') throw forbidden(NO_ACCESS);
  const view = await getAttempt(deps, who, attemptId);
  if (r === 'ok') {
    try {
      await deps.audit.record({ actorUserId: who.userId, action: 'exams.attempt_submitted', entityType: 'exam_attempt', entityId: attemptId, metadata: { passed: view.passed ?? false, status: view.status }, ip: null });
    } catch (err) {
      deps.log.error('audit.failed', { action: 'exams.attempt_submitted', error: err instanceof Error ? err.name : 'desconhecido' });
    }
  }
  return view;
}
