import { randomUUID } from 'node:crypto';
import type {
  AnswerOutcome, AttemptRecord, AttemptStatus, ExamRecord, ExamRepository, ExamStatus, ExamWrite, ExamWriteOutcome, QuestionWrite, StartOutcome, SubmitOutcome,
} from '../../src/ports.ts';
import type { FakeCatalogStore } from './catalog-fakes.ts';

interface ExamRow extends ExamWrite { id: string; courseId: string; status: ExamStatus; createdAt: Date; updatedAt: Date }
interface QuestionRow { id: string; examId: string; statement: string; weight: number; position: number }
interface OptionRow { id: string; questionId: string; text: string; isCorrect: boolean; position: number }
interface AttemptRow { id: string; examId: string; enrollmentId: string; attemptNumber: number; status: AttemptStatus; startedAt: Date; submittedAt: Date | null; grade: number | null; passed: boolean | null }
interface AnswerRow { attemptId: string; questionId: string; optionId: string | null; isCorrect: boolean | null }

/** Reproduz em memória as funções SQL da migração 0004 (testadas à parte no PostgreSQL real). */
export class FakeExamStore implements ExamRepository {
  exams = new Map<string, ExamRow>();
  questions: QuestionRow[] = [];
  options: OptionRow[] = [];
  attempts: AttemptRow[] = [];
  answers: AnswerRow[] = [];
  private catalog: FakeCatalogStore;
  constructor(catalog: FakeCatalogStore) {
    this.catalog = catalog;
  }
  private get now(): Date {
    return new Date(this.catalog.clock.t);
  }

  private record(e: ExamRow): ExamRecord {
    return {
      ...e,
      attemptCount: this.attempts.filter((a) => a.examId === e.id).length,
      questions: this.questions
        .filter((q) => q.examId === e.id)
        .sort((a, b) => a.position - b.position)
        .map((q) => ({ id: q.id, statement: q.statement, weight: q.weight, position: q.position, options: this.options.filter((o) => o.questionId === q.id).sort((a, b) => a.position - b.position).map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect, position: o.position })) })),
    };
  }
  private locked(examId: string): boolean {
    return this.attempts.some((a) => a.examId === examId);
  }

  async findByCourseId(courseId: string) {
    const e = [...this.exams.values()].find((x) => x.courseId === courseId);
    return e ? this.record(e) : null;
  }
  async findById(id: string) {
    const e = this.exams.get(id);
    return e ? this.record(e) : null;
  }
  async findByQuestionId(questionId: string) {
    const q = this.questions.find((x) => x.id === questionId);
    return q ? this.findById(q.examId) : null;
  }
  async courseExists(courseId: string) {
    return this.catalog.courses.has(courseId);
  }
  async create(courseId: string, w: ExamWrite): Promise<ExamWriteOutcome> {
    if (!this.catalog.courses.has(courseId)) return { kind: 'not_found' };
    if ([...this.exams.values()].some((e) => e.courseId === courseId)) return { kind: 'duplicate' };
    const e: ExamRow = { id: randomUUID(), courseId, status: 'DRAFT', createdAt: this.now, updatedAt: this.now, ...w };
    this.exams.set(e.id, e);
    return { kind: 'ok', id: e.id };
  }
  async update(id: string, patch: Partial<ExamWrite>): Promise<ExamWriteOutcome> {
    const e = this.exams.get(id);
    if (!e) return { kind: 'not_found' };
    Object.assign(e, patch, { updatedAt: this.now });
    return { kind: 'ok', id };
  }
  async setStatus(id: string, status: ExamStatus) {
    const e = this.exams.get(id);
    if (!e) return 'not_found' as const;
    if (status === 'PUBLISHED') {
      const qs = this.questions.filter((q) => q.examId === id);
      const bad = qs.length === 0 || qs.some((q) => {
        const os = this.options.filter((o) => o.questionId === q.id);
        return os.length < 2 || os.length > 6 || os.filter((o) => o.isCorrect).length !== 1;
      });
      if (bad) return 'incomplete' as const;
    }
    e.status = status;
    return 'ok' as const;
  }
  async saveQuestion(examId: string, questionId: string | null, w: QuestionWrite): Promise<ExamWriteOutcome> {
    if (!this.exams.has(examId)) return { kind: 'not_found' };
    if (w.options.length < 2 || w.options.length > 6 || w.options.filter((o) => o.isCorrect).length !== 1) throw new Error('exam_invalid_options');
    if (this.locked(examId)) return { kind: 'locked' };
    let q: QuestionRow | undefined;
    if (questionId === null) {
      const max = Math.max(0, ...this.questions.filter((x) => x.examId === examId).map((x) => x.position));
      q = { id: randomUUID(), examId, statement: w.statement, weight: w.weight, position: max + 1 };
      this.questions.push(q);
    } else {
      q = this.questions.find((x) => x.id === questionId && x.examId === examId);
      if (!q) return { kind: 'not_found' };
      q.statement = w.statement;
      q.weight = w.weight;
      this.options = this.options.filter((o) => o.questionId !== q?.id);
    }
    const qid = q.id;
    w.options.forEach((o, i) => this.options.push({ id: randomUUID(), questionId: qid, text: o.text, isCorrect: o.isCorrect, position: i + 1 }));
    return { kind: 'ok', id: qid };
  }
  async deleteQuestion(questionId: string): Promise<ExamWriteOutcome> {
    const q = this.questions.find((x) => x.id === questionId);
    if (!q) return { kind: 'not_found' };
    if (this.locked(q.examId)) return { kind: 'locked' };
    this.questions = this.questions.filter((x) => x.id !== questionId);
    this.options = this.options.filter((o) => o.questionId !== questionId);
    return { kind: 'ok', id: questionId };
  }

  // --- tentativas -------------------------------------------------------------
  private deadline(a: AttemptRow): Date | null {
    const ex = this.exams.get(a.examId);
    return ex?.timeLimitMinutes == null ? null : new Date(a.startedAt.getTime() + ex.timeLimitMinutes * 60_000);
  }
  private finalize(a: AttemptRow, now: Date): void {
    const ex = this.exams.get(a.examId) as ExamRow;
    const end = this.deadline(a);
    const expired = end !== null && now > end;
    const qs = this.questions.filter((q) => q.examId === a.examId);
    const cents = (w: number): number => Math.round(w * 100);
    let earned = 0;
    for (const ans of this.answers.filter((x) => x.attemptId === a.id)) {
      ans.isCorrect = this.options.find((o) => o.id === ans.optionId)?.isCorrect ?? false;
      if (ans.isCorrect) earned += cents(qs.find((q) => q.id === ans.questionId)?.weight ?? 0);
    }
    const total = qs.reduce((s, q) => s + cents(q.weight), 0);
    // 10 × earned ÷ total, em centésimos, arredondando metade para cima (igual ao numeric do PostgreSQL)
    const gradeCents = total === 0 ? 0 : Math.floor((2 * 1000 * earned + total) / (2 * total));
    a.grade = gradeCents / 100;
    a.passed = gradeCents >= Math.round(ex.passingGrade * 100);
    a.status = expired ? 'EXPIRED' : 'SUBMITTED';
    a.submittedAt = expired ? (end as Date) : now;
  }
  private enrollmentOk(enrollmentId: string, now: Date) {
    const e = this.catalog.enrollments.find((x) => x.id === enrollmentId);
    return e && e.status === 'ACTIVE' && (e.expiresAt === null || e.expiresAt > now) ? e : null;
  }
  async closeExpired(enrollmentId: string, examId: string, now: Date) {
    for (const a of this.attempts) {
      const end = this.deadline(a);
      if (a.enrollmentId === enrollmentId && a.examId === examId && a.status === 'IN_PROGRESS' && end !== null && now > end) this.finalize(a, now);
    }
  }
  private view(a: AttemptRow, withAnswers: boolean): AttemptRecord {
    return { ...a, answers: withAnswers ? this.answers.filter((x) => x.attemptId === a.id).map((x) => ({ questionId: x.questionId, optionId: x.optionId, isCorrect: x.isCorrect })) : [] };
  }
  async listAttempts(enrollmentId: string, examId: string) {
    return this.attempts.filter((a) => a.enrollmentId === enrollmentId && a.examId === examId).sort((a, b) => a.attemptNumber - b.attemptNumber).map((a) => this.view(a, false));
  }
  async findAttempt(attemptId: string, userId: string) {
    const a = this.attempts.find((x) => x.id === attemptId);
    const e = a && this.catalog.enrollments.find((x) => x.id === a.enrollmentId && x.userId === userId);
    return a && e ? { attempt: this.view(a, true), courseId: e.courseId } : null;
  }
  async startAttempt({ enrollmentId, userId, examId, now }: { enrollmentId: string; userId: string; examId: string; now: Date }): Promise<StartOutcome> {
    const e = this.enrollmentOk(enrollmentId, now);
    if (!e || e.userId !== userId) return { kind: 'no_access' };
    const ex = this.exams.get(examId);
    if (!ex || ex.courseId !== e.courseId || ex.status !== 'PUBLISHED') return { kind: 'unavailable' };
    await this.closeExpired(enrollmentId, examId, now);
    const mine = this.attempts.filter((a) => a.enrollmentId === enrollmentId && a.examId === examId);
    const running = mine.find((a) => a.status === 'IN_PROGRESS');
    if (running) return { kind: 'resumed', attemptId: running.id };
    if (ex.maxAttempts !== null && mine.length >= ex.maxAttempts) return { kind: 'no_attempts_left' };
    const a: AttemptRow = { id: randomUUID(), examId, enrollmentId, attemptNumber: Math.max(0, ...mine.map((x) => x.attemptNumber)) + 1, status: 'IN_PROGRESS', startedAt: now, submittedAt: null, grade: null, passed: null };
    this.attempts.push(a);
    return { kind: 'created', attemptId: a.id };
  }
  private owned(attemptId: string, userId: string): AttemptRow | null {
    const a = this.attempts.find((x) => x.id === attemptId);
    const e = a && this.catalog.enrollments.find((x) => x.id === a.enrollmentId);
    return a && e?.userId === userId ? a : null;
  }
  async saveAnswer({ attemptId, userId, questionId, optionId, now }: { attemptId: string; userId: string; questionId: string; optionId: string; now: Date }): Promise<AnswerOutcome> {
    const a = this.owned(attemptId, userId);
    if (!a) return 'not_found';
    if (a.status !== 'IN_PROGRESS') return 'closed';
    const end = this.deadline(a);
    if (end !== null && now > end) return 'expired';
    if (!this.enrollmentOk(a.enrollmentId, now)) return 'no_access';
    if (!this.questions.some((q) => q.id === questionId && q.examId === a.examId) || !this.options.some((o) => o.id === optionId && o.questionId === questionId)) return 'invalid';
    const old = this.answers.find((x) => x.attemptId === attemptId && x.questionId === questionId);
    if (old) Object.assign(old, { optionId, isCorrect: null });
    else this.answers.push({ attemptId, questionId, optionId, isCorrect: null });
    return 'ok';
  }
  async submit({ attemptId, userId, now }: { attemptId: string; userId: string; now: Date }): Promise<SubmitOutcome> {
    const a = this.owned(attemptId, userId);
    if (!a) return 'not_found';
    if (a.status !== 'IN_PROGRESS') return 'already';
    if (!this.enrollmentOk(a.enrollmentId, now)) return 'no_access';
    this.finalize(a, now);
    return 'ok';
  }
}
