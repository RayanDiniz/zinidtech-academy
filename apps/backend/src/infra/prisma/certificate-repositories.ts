import type { PrismaClient } from '@prisma/client';
import type { CertificateRecord, CertificateRepository, CertificateStatus, IssueCertificateOutcome } from '../../ports.ts';

/**
 * Repositório de certificados. A emissão e a revogação são funções PL/pgSQL da migração `20260106000000_certificates`
 * (testadas em PostgreSQL real); aqui só as chamamos. Ainda não foi executado através do Prisma Client neste ambiente.
 */
const SELECT = {
  id: true, code: true, userId: true, courseId: true, holderName: true, courseTitle: true, workloadHours: true, status: true, issuedAt: true, revokedAt: true, revokedReason: true,
  attempt: { select: { submittedAt: true } },
} as const;
interface Row {
  id: string; code: string; userId: string; courseId: string; holderName: string; courseTitle: string; workloadHours: number; status: CertificateStatus;
  issuedAt: Date; revokedAt: Date | null; revokedReason: string | null; attempt: { submittedAt: Date | null } | null;
}
const toRecord = (r: Row): CertificateRecord => ({
  id: r.id, code: r.code, userId: r.userId, courseId: r.courseId, holderName: r.holderName, courseTitle: r.courseTitle, workloadHours: r.workloadHours, status: r.status,
  issuedAt: r.issuedAt, completedAt: r.attempt?.submittedAt ?? r.issuedAt, revokedAt: r.revokedAt, revokedReason: r.revokedReason,
});

export function createCertificateRepository(prisma: PrismaClient): CertificateRepository {
  return {
    async issue({ userId, courseId, code, now }): Promise<IssueCertificateOutcome> {
      const rows = await prisma.$queryRaw<{ outcome: string; certificate_id: string | null }[]>`
        SELECT outcome, certificate_id FROM certificate_issue(${userId}::uuid, ${courseId}::uuid, ${code}::text, ${now}::timestamptz)`;
      const r = rows[0];
      if ((r?.outcome === 'created' || r?.outcome === 'existing') && r.certificate_id !== null) return { kind: r.outcome, id: r.certificate_id };
      switch (r?.outcome) {
        case 'no_course': case 'payment_required': case 'progress_insufficient': case 'no_exam': case 'exam_not_passed': case 'code_taken':
          return { kind: r.outcome };
        default:
          return { kind: 'no_access' };
      }
    },
    async findById(id) {
      const r = await prisma.certificate.findUnique({ where: { id }, select: SELECT });
      return r === null ? null : toRecord(r as unknown as Row);
    },
    async findByCode(code) {
      const r = await prisma.certificate.findUnique({ where: { code }, select: SELECT });
      return r === null ? null : toRecord(r as unknown as Row);
    },
    async listByUser(userId) {
      const rows = await prisma.certificate.findMany({ where: { userId }, orderBy: { issuedAt: 'desc' }, select: SELECT });
      return (rows as unknown as Row[]).map(toRecord);
    },
    async list(filter, page) {
      const where = { ...(filter.status ? { status: filter.status } : {}), ...(filter.userId ? { userId: filter.userId } : {}), ...(filter.courseId ? { courseId: filter.courseId } : {}) };
      const [items, total] = await Promise.all([
        prisma.certificate.findMany({ where, orderBy: { issuedAt: 'desc' }, skip: page.skip, take: page.take, select: SELECT }),
        prisma.certificate.count({ where }),
      ]);
      return { items: (items as unknown as Row[]).map(toRecord), total };
    },
    async revoke(id, adminId, reason, now) {
      const rows = await prisma.$queryRaw<{ r: string }[]>`SELECT certificate_revoke(${id}::uuid, ${adminId}::uuid, ${reason}::text, ${now}::timestamptz) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'already_revoked' ? r : 'not_found';
    },
  };
}
