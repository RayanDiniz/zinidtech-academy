import type { PrismaClient } from '@prisma/client';
import type { AnswerOutcome, AttemptRecord, ExamRecord, ExamRepository, ExamWrite, ExamWriteOutcome, StartOutcome, SubmitOutcome } from '../../ports.ts';

/**
 * Repositório das avaliações.
 * Salvar questão, publicar, iniciar tentativa, salvar resposta e corrigir são funções PL/pgSQL da migração
 * `20260104000000_exams` (testadas em PostgreSQL real); aqui só as chamamos. A correção (nota, aprovação) é feita
 * inteiramente no banco, a partir do gabarito que nunca sai do servidor.
 * Ainda não foi executado através do Prisma Client neste ambiente (ver docs/EXAMS.md).
 */

const errCode = (e: unknown): string | undefined => (typeof e === 'object' && e !== null ? (e as { code?: string }).code : undefined);
const errText = (e: unknown): string => {
  if (typeof e !== 'object' || e === null) return '';
  const x = e as { message?: unknown; meta?: unknown };
  return `${String(x.message ?? '')} ${JSON.stringify(x.meta ?? {})}`;
};
const isLocked = (e: unknown): boolean => errText(e).includes('exam_locked');

interface DecimalLike {
  toString(): string;
}
const num = (d: DecimalLike | number): number => Number(d.toString());

const EXAM_SELECT = {
  id: true, courseId: true, title: true, description: true, passingGrade: true, maxAttempts: true, timeLimitMinutes: true, status: true, createdAt: true, updatedAt: true,
  _count: { select: { attempts: true } },
  questions: {
    orderBy: { position: 'asc' as const },
    select: { id: true, statement: true, weight: true, position: true, options: { orderBy: { position: 'asc' as const }, select: { id: true, text: true, isCorrect: true, position: true } } },
  },
} as const;

interface ExamRow {
  id: string; courseId: string; title: string; description: string | null; passingGrade: DecimalLike; maxAttempts: number | null; timeLimitMinutes: number | null;
  status: ExamRecord['status']; createdAt: Date; updatedAt: Date; _count: { attempts: number };
  questions: { id: string; statement: string; weight: DecimalLike; position: number; options: { id: string; text: string; isCorrect: boolean; position: number }[] }[];
}

const toExam = (r: ExamRow): ExamRecord => ({
  id: r.id, courseId: r.courseId, title: r.title, description: r.description, passingGrade: num(r.passingGrade), maxAttempts: r.maxAttempts,
  timeLimitMinutes: r.timeLimitMinutes, status: r.status, attemptCount: r._count.attempts, createdAt: r.createdAt, updatedAt: r.updatedAt,
  questions: r.questions.map((q) => ({ id: q.id, statement: q.statement, weight: num(q.weight), position: q.position, options: q.options.map((o) => ({ ...o })) })),
});

interface AttemptRow {
  id: string; examId: string; enrollmentId: string; attemptNumber: number; status: AttemptRecord['status']; startedAt: Date; submittedAt: Date | null;
  grade: DecimalLike | null; passed: boolean | null; answers?: { questionId: string; optionId: string | null; isCorrect: boolean | null }[];
}
const toAttempt = (r: AttemptRow): AttemptRecord => ({
  id: r.id, examId: r.examId, enrollmentId: r.enrollmentId, attemptNumber: r.attemptNumber, status: r.status, startedAt: r.startedAt, submittedAt: r.submittedAt,
  grade: r.grade === null ? null : num(r.grade), passed: r.passed, answers: (r.answers ?? []).map((a) => ({ ...a })),
});
const ATTEMPT_SELECT = { id: true, examId: true, enrollmentId: true, attemptNumber: true, status: true, startedAt: true, submittedAt: true, grade: true, passed: true } as const;

export function createExamRepository(prisma: PrismaClient): ExamRepository {
  return {
    async findByCourseId(courseId) {
      const r = await prisma.exam.findUnique({ where: { courseId }, select: EXAM_SELECT });
      return r === null ? null : toExam(r as unknown as ExamRow);
    },
    async findById(id) {
      const r = await prisma.exam.findUnique({ where: { id }, select: EXAM_SELECT });
      return r === null ? null : toExam(r as unknown as ExamRow);
    },
    async findByQuestionId(questionId) {
      const q = await prisma.examQuestion.findUnique({ where: { id: questionId }, select: { examId: true } });
      if (q === null) return null;
      const r = await prisma.exam.findUnique({ where: { id: q.examId }, select: EXAM_SELECT });
      return r === null ? null : toExam(r as unknown as ExamRow);
    },
    async courseExists(courseId) {
      return (await prisma.course.count({ where: { id: courseId } })) > 0;
    },
    async create(courseId, w): Promise<ExamWriteOutcome> {
      try {
        const r = await prisma.exam.create({
          data: { courseId, title: w.title, description: w.description, passingGrade: w.passingGrade, maxAttempts: w.maxAttempts, timeLimitMinutes: w.timeLimitMinutes },
          select: { id: true },
        });
        return { kind: 'ok', id: r.id };
      } catch (e) {
        if (errCode(e) === 'P2002') return { kind: 'duplicate' };
        if (errCode(e) === 'P2003') return { kind: 'not_found' };
        throw e;
      }
    },
    async update(id, patch: Partial<ExamWrite>): Promise<ExamWriteOutcome> {
      try {
        await prisma.exam.update({ where: { id }, data: patch, select: { id: true } });
        return { kind: 'ok', id };
      } catch (e) {
        if (errCode(e) === 'P2025') return { kind: 'not_found' };
        throw e;
      }
    },
    async setStatus(id, status) {
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT exam_set_status(${id}::uuid, ${status}::publish_status) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'incomplete' ? r : 'not_found';
    },
    async saveQuestion(examId, questionId, w): Promise<ExamWriteOutcome> {
      try {
        const options = JSON.stringify(w.options.map((o) => ({ text: o.text, isCorrect: o.isCorrect })));
        const rows = await prisma.$queryRaw<{ id: string | null }[]>`
          SELECT exam_save_question(${examId}::uuid, ${questionId}::uuid, ${w.statement}::text, ${w.weight}::numeric, ${options}::jsonb) AS id`;
        const id = rows[0]?.id ?? null;
        return id === null ? { kind: 'not_found' } : { kind: 'ok', id };
      } catch (e) {
        if (isLocked(e)) return { kind: 'locked' };
        throw e;
      }
    },
    async deleteQuestion(questionId): Promise<ExamWriteOutcome> {
      try {
        await prisma.examQuestion.delete({ where: { id: questionId }, select: { id: true } });
        return { kind: 'ok', id: questionId };
      } catch (e) {
        if (errCode(e) === 'P2025') return { kind: 'not_found' };
        if (errCode(e) === 'P2003' || isLocked(e)) return { kind: 'locked' };
        throw e;
      }
    },
    async closeExpired(enrollmentId, examId, now) {
      await prisma.$queryRaw`SELECT exam_close_expired(${enrollmentId}::uuid, ${examId}::uuid, ${now}::timestamptz) AS n`;
    },
    async listAttempts(enrollmentId, examId) {
      const rows = await prisma.examAttempt.findMany({ where: { enrollmentId, examId }, orderBy: { attemptNumber: 'asc' }, select: ATTEMPT_SELECT });
      return (rows as unknown as AttemptRow[]).map(toAttempt);
    },
    async findAttempt(attemptId, userId) {
      const r = await prisma.examAttempt.findFirst({
        where: { id: attemptId, enrollment: { userId } },
        select: { ...ATTEMPT_SELECT, answers: { select: { questionId: true, optionId: true, isCorrect: true } }, enrollment: { select: { courseId: true } } },
      });
      if (r === null) return null;
      const row = r as unknown as AttemptRow & { enrollment: { courseId: string } };
      return { attempt: toAttempt(row), courseId: row.enrollment.courseId };
    },
    async startAttempt({ enrollmentId, userId, examId, now }): Promise<StartOutcome> {
      const rows = await prisma.$queryRaw<{ outcome: string; attempt_id: string | null }[]>`
        SELECT outcome, attempt_id FROM exam_start_attempt(${enrollmentId}::uuid, ${userId}::uuid, ${examId}::uuid, ${now}::timestamptz)`;
      const r = rows[0];
      if ((r?.outcome === 'created' || r?.outcome === 'resumed') && r.attempt_id !== null) return { kind: r.outcome, attemptId: r.attempt_id };
      if (r?.outcome === 'no_access' || r?.outcome === 'no_attempts_left') return { kind: r.outcome };
      return { kind: 'unavailable' };
    },
    async saveAnswer({ attemptId, userId, questionId, optionId, now }): Promise<AnswerOutcome> {
      const rows = await prisma.$queryRaw<{ r: string }[]>`
        SELECT exam_save_answer(${attemptId}::uuid, ${userId}::uuid, ${questionId}::uuid, ${optionId}::uuid, ${now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'no_access' || r === 'closed' || r === 'expired' || r === 'invalid' ? r : 'not_found';
    },
    async submit({ attemptId, userId, now }): Promise<SubmitOutcome> {
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT exam_submit(${attemptId}::uuid, ${userId}::uuid, ${now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'already' || r === 'no_access' ? r : 'not_found';
    },
  };
}
