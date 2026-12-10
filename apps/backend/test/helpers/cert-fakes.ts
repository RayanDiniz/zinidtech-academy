import { randomUUID } from 'node:crypto';
import type { CertificateRecord, CertificateRepository, CertificateStatus, IssueCertificateOutcome } from '../../src/ports.ts';
import type { FakeAuthRepo } from './auth-fakes.ts';
import type { FakeCatalogStore } from './catalog-fakes.ts';
import type { FakeExamStore } from './exam-fakes.ts';
import type { FakeOrderStore } from './order-fakes.ts';

interface CertRow extends Omit<CertificateRecord, 'completedAt'> { enrollmentId: string; attemptId: string }
export interface CertEvent { certificateId: string; type: 'ISSUED' | 'REVOKED'; actorUserId: string; metadata: Record<string, unknown> }

/** Reproduz em memória `certificate_issue` e `certificate_revoke` (testadas à parte no PostgreSQL real). */
export class FakeCertStore implements CertificateRepository {
  certs: CertRow[] = [];
  events: CertEvent[] = [];
  private catalog: FakeCatalogStore;
  private exams: FakeExamStore;
  private orders: FakeOrderStore;
  private auth: FakeAuthRepo;
  constructor(catalog: FakeCatalogStore, exams: FakeExamStore, orders: FakeOrderStore, auth: FakeAuthRepo) {
    this.catalog = catalog;
    this.exams = exams;
    this.orders = orders;
    this.auth = auth;
  }

  private record(c: CertRow): CertificateRecord {
    const attempt = this.exams.attempts.find((a) => a.id === c.attemptId);
    const { enrollmentId: _e, attemptId: _a, ...rest } = c;
    return { ...rest, completedAt: attempt?.submittedAt ?? c.issuedAt };
  }

  async issue({ userId, courseId, code, now }: { userId: string; courseId: string; code: string; now: Date }): Promise<IssueCertificateOutcome> {
    const course = this.catalog.courses.get(courseId);
    if (!course) return { kind: 'no_course' };
    const user = this.auth.users.get(userId);
    if (user?.status !== 'ACTIVE') return { kind: 'no_access' };
    const already = this.certs.filter((c) => c.userId === userId && c.courseId === courseId).sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime())[0];
    if (already) return { kind: 'existing', id: already.id };
    const e = this.catalog.enrollments
      .filter((x) => x.userId === userId && x.courseId === courseId && x.status === 'ACTIVE' && (x.expiresAt === null || x.expiresAt > now))
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0];
    if (!e) return { kind: 'no_access' };
    if ((e.source ?? 'PAYMENT') === 'PAYMENT') {
      const item = this.orders.items.find((i) => i.id === e.orderItemId);
      const paid = item !== undefined && this.orders.orders.find((o) => o.id === item.orderId)?.status === 'PAID';
      if (!paid) return { kind: 'payment_required' };
    }
    const required = this.catalog.lessons.filter((l) => this.catalog.modules.some((m) => m.id === l.moduleId && m.courseId === courseId) && l.status === 'PUBLISHED' && l.isRequired);
    const done = required.filter((l) => this.catalog.progress.some((p) => p.enrollmentId === e.id && p.lessonId === l.id && p.completedAt !== null)).length;
    if (required.length === 0 || done * 100 < required.length * 80) return { kind: 'progress_insufficient' };
    const exam = [...this.exams.exams.values()].find((x) => x.courseId === courseId && x.status === 'PUBLISHED');
    if (!exam) return { kind: 'no_exam' };
    const att = this.exams.attempts
      .filter((a) => a.enrollmentId === e.id && a.examId === exam.id && a.status === 'SUBMITTED' && a.passed === true && (a.grade ?? 0) >= 7 && (a.grade ?? 0) >= exam.passingGrade)
      .sort((a, b) => (b.grade ?? 0) - (a.grade ?? 0) || (a.submittedAt?.getTime() ?? 0) - (b.submittedAt?.getTime() ?? 0))[0];
    if (!att) return { kind: 'exam_not_passed' };
    if (this.certs.some((c) => c.code === code)) return { kind: 'code_taken' };
    const row: CertRow = {
      id: randomUUID(), code, enrollmentId: e.id, attemptId: att.id, userId, courseId, holderName: user.name, courseTitle: course.title, workloadHours: course.workloadHours,
      status: 'ISSUED', issuedAt: now, revokedAt: null, revokedReason: null,
    };
    this.certs.push(row);
    this.events.push({ certificateId: row.id, type: 'ISSUED', actorUserId: userId, metadata: { attemptId: att.id, grade: att.grade } });
    return { kind: 'created', id: row.id };
  }
  async findById(id: string) {
    const c = this.certs.find((x) => x.id === id);
    return c ? this.record(c) : null;
  }
  async findByCode(code: string) {
    const c = this.certs.find((x) => x.code === code);
    return c ? this.record(c) : null;
  }
  async listByUser(userId: string) {
    return this.certs.filter((c) => c.userId === userId).sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime()).map((c) => this.record(c));
  }
  async list(f: { status?: CertificateStatus; userId?: string; courseId?: string }, page: { skip: number; take: number }) {
    const all = this.certs.filter((c) => (!f.status || c.status === f.status) && (!f.userId || c.userId === f.userId) && (!f.courseId || c.courseId === f.courseId));
    return { items: all.slice(page.skip, page.skip + page.take).map((c) => this.record(c)), total: all.length };
  }
  async revoke(id: string, adminId: string, reason: string, now: Date) {
    const c = this.certs.find((x) => x.id === id);
    if (!c) return 'not_found' as const;
    if (c.status === 'REVOKED') return 'already_revoked' as const;
    Object.assign(c, { status: 'REVOKED', revokedAt: now, revokedReason: reason });
    this.events.push({ certificateId: id, type: 'REVOKED', actorUserId: adminId, metadata: { reason } });
    return 'ok' as const;
  }
}
