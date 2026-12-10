import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { AppError, conflict, forbidden, notFound, validationError } from '../../http/errors.ts';
import { paginationMeta, parsePagination } from '../../http/pagination.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type { AuditLog, CertificateRecord, CertificateRepository, CertificateStatus } from '../../ports.ts';
import { buildCertificatePdf } from './pdf.ts';

export interface CertificatesDeps {
  certs: CertificateRepository;
  audit: AuditLog;
  log: Logger;
  now: () => Date;
  /** Endereço do frontend da Academy (o link de validação é `${academyOrigin}/validar/CODIGO`). */
  academyOrigin: string;
  /** Gerador do código; injetável nos testes. */
  newCode?: () => string;
}
export interface Student {
  userId: string;
}
export interface Actor {
  userId: string;
  ip?: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE = /^[A-Z0-9-]{8,64}$/;
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
// Sem 0, O, 1 e I, que se confundem ao ler ou digitar.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** ZT-XXXX-XXXX-XXXX: 12 caracteres sorteados de 32 (60 bits), com gerador criptográfico. */
export function generateCertificateCode(): string {
  const part = (): string => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `ZT-${part()}-${part()}-${part()}`;
}

const issueSchema = z.object({ courseId: z.string().uuid() }).strict();
const revokeSchema = z.object({ reason: z.string().trim().min(3, 'Informe o motivo (mínimo 3 caracteres).').max(200, 'No máximo 200 caracteres.') }).strict();
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const validationUrl = (deps: CertificatesDeps, code: string): string => `${deps.academyOrigin.replace(/\/+$/, '')}/validar/${code}`;

/** Visão do aluno dono. Nunca inclui CPF nem e-mail (nem existem no certificado). */
export function studentCertificate(deps: CertificatesDeps, c: CertificateRecord) {
  return {
    id: c.id, code: c.code, courseId: c.courseId, courseTitle: c.courseTitle, holderName: c.holderName, workloadHours: c.workloadHours, status: c.status,
    issuedAt: c.issuedAt.toISOString(), completedAt: c.completedAt.toISOString(), revokedAt: iso(c.revokedAt), validationUrl: validationUrl(deps, c.code),
  };
}
export function adminCertificate(deps: CertificatesDeps, c: CertificateRecord) {
  return { ...studentCertificate(deps, c), userId: c.userId, revokedReason: c.revokedReason };
}
/** Visão pública: o que a especificação manda mostrar, e nada além disso (sem ids, motivo da revogação, CPF ou e-mail). */
export function publicCertificate(c: CertificateRecord) {
  return {
    authentic: true,
    status: c.status === 'ISSUED' ? 'VALID' : 'REVOKED',
    code: c.code,
    holderName: c.holderName,
    courseTitle: c.courseTitle,
    workloadHours: c.workloadHours,
    completedAt: c.completedAt.toISOString(),
    issuedAt: c.issuedAt.toISOString(),
    revokedAt: iso(c.revokedAt),
    issuer: 'ZinidTech Academy',
    notice: 'Curso livre de capacitação. Não equivale a diploma de curso técnico ou de graduação reconhecido pelo MEC.',
  };
}

const REQUIREMENT: Record<string, { requirement: string; message: string }> = {
  payment_required: { requirement: 'payment', message: 'O pagamento deste curso ainda não foi confirmado.' },
  progress_insufficient: { requirement: 'progress', message: 'Conclua ao menos 80% das aulas obrigatórias para receber o certificado.' },
  no_exam: { requirement: 'exam', message: 'Este curso ainda não tem avaliação final publicada.' },
  exam_not_passed: { requirement: 'exam', message: 'Faça a avaliação final e seja aprovado com nota 7,0 ou mais para receber o certificado.' },
};

/** Emite (ou devolve) o certificado do aluno no curso. As condições são conferidas no banco, na mesma transação. */
export async function issueMine(deps: CertificatesDeps, who: Student, body: unknown, ip?: string | null) {
  const { courseId } = validate(issueSchema, body);
  const gen = deps.newCode ?? generateCertificateCode;
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await deps.certs.issue({ userId: who.userId, courseId, code: gen(), now: deps.now() });
    if (r.kind === 'code_taken') continue;
    if (r.kind === 'created' || r.kind === 'existing') {
      const c = await deps.certs.findById(r.id);
      if (c === null) throw notFound('Certificado não encontrado.');
      if (r.kind === 'created') {
        try {
          await deps.audit.record({ actorUserId: who.userId, action: 'certificates.issued', entityType: 'certificate', entityId: c.id, metadata: { courseId }, ip: ip ?? null });
        } catch (err) {
          deps.log.error('audit.failed', { action: 'certificates.issued', error: err instanceof Error ? err.name : 'desconhecido' });
        }
      }
      return { created: r.kind === 'created', certificate: studentCertificate(deps, c) };
    }
    if (r.kind === 'no_course') throw notFound('Curso não encontrado.');
    if (r.kind === 'no_access') throw forbidden('Você precisa de uma matrícula ativa neste curso para receber o certificado.');
    const req = REQUIREMENT[r.kind] as { requirement: string; message: string };
    throw new AppError(409, 'CONFLICT', req.message, { details: { requirement: req.requirement } });
  }
  deps.log.error('certificates.code_generation_exhausted', {});
  throw new AppError(503, 'SERVICE_UNAVAILABLE', 'Não foi possível emitir agora. Tente novamente em instantes.');
}

export async function listMine(deps: CertificatesDeps, who: Student) {
  return (await deps.certs.listByUser(who.userId)).map((c) => studentCertificate(deps, c));
}
async function loadOwn(deps: CertificatesDeps, who: Student, id: string): Promise<CertificateRecord> {
  const c = UUID.test(id) ? await deps.certs.findById(id) : null;
  // Certificado de outra pessoa é tratado como inexistente.
  if (c === null || c.userId !== who.userId) throw notFound('Certificado não encontrado.');
  return c;
}
export async function getMine(deps: CertificatesDeps, who: Student, id: string) {
  return studentCertificate(deps, await loadOwn(deps, who, id));
}

function pdfOf(deps: CertificatesDeps, c: CertificateRecord): Uint8Array {
  if (c.status === 'REVOKED') throw conflict('Este certificado foi revogado e não pode ser baixado.');
  return buildCertificatePdf({
    code: c.code, holderName: c.holderName, courseTitle: c.courseTitle, workloadHours: c.workloadHours, completedAt: c.completedAt, issuedAt: c.issuedAt, validationUrl: validationUrl(deps, c.code),
  });
}
export async function pdfMine(deps: CertificatesDeps, who: Student, id: string) {
  const c = await loadOwn(deps, who, id);
  return { code: c.code, data: pdfOf(deps, c) };
}

/** Validação pública por código. Inexistente (ou código malformado) é sempre o mesmo 404. */
export async function verifyPublic(deps: CertificatesDeps, rawCode: string) {
  const code = rawCode.trim().toUpperCase();
  const c = CODE.test(code) ? await deps.certs.findByCode(code) : null;
  if (c === null) throw notFound('Certificado inexistente.');
  return publicCertificate(c);
}

// --- Administração -------------------------------------------------------------------------------
export async function listAdmin(deps: CertificatesDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query);
  const errors: Record<string, string> = {};
  const status = one(query.status);
  const userId = one(query.userId);
  const courseId = one(query.courseId);
  const code = one(query.code);
  if (status && status !== 'ISSUED' && status !== 'REVOKED') errors.status = 'Situação inválida.';
  if (userId && !UUID.test(userId)) errors.userId = 'Identificador inválido.';
  if (courseId && !UUID.test(courseId)) errors.courseId = 'Identificador inválido.';
  if (Object.keys(errors).length > 0) throw validationError(errors);
  if (code) {
    // Busca exata por código (o painel usa para localizar um certificado).
    const c = CODE.test(code.trim().toUpperCase()) ? await deps.certs.findByCode(code.trim().toUpperCase()) : null;
    const items = c === null ? [] : [adminCertificate(deps, c)];
    return { items, meta: paginationMeta(p, items.length) };
  }
  const r = await deps.certs.list({ ...(status ? { status: status as CertificateStatus } : {}), ...(userId ? { userId } : {}), ...(courseId ? { courseId } : {}) }, p);
  return { items: r.items.map((c) => adminCertificate(deps, c)), meta: paginationMeta(p, r.total) };
}
async function loadAny(deps: CertificatesDeps, id: string): Promise<CertificateRecord> {
  const c = UUID.test(id) ? await deps.certs.findById(id) : null;
  if (c === null) throw notFound('Certificado não encontrado.');
  return c;
}
export async function getAdmin(deps: CertificatesDeps, id: string) {
  return adminCertificate(deps, await loadAny(deps, id));
}
export async function pdfAdmin(deps: CertificatesDeps, id: string) {
  const c = await loadAny(deps, id);
  return { code: c.code, data: pdfOf(deps, c) };
}
/** Revogação só por ação administrativa: evento no banco (`certificate_events`) e trilha de auditoria. */
export async function revoke(deps: CertificatesDeps, actor: Actor, id: string, body: unknown) {
  const { reason } = validate(revokeSchema, body);
  if (!UUID.test(id)) throw notFound('Certificado não encontrado.');
  const r = await deps.certs.revoke(id, actor.userId, reason, deps.now());
  if (r === 'not_found') throw notFound('Certificado não encontrado.');
  if (r === 'already_revoked') throw conflict('Este certificado já está revogado.');
  try {
    await deps.audit.record({ actorUserId: actor.userId, action: 'certificates.revoked', entityType: 'certificate', entityId: id, metadata: { reasonLength: reason.length }, ip: actor.ip ?? null });
  } catch (err) {
    deps.log.error('audit.failed', { action: 'certificates.revoked', error: err instanceof Error ? err.name : 'desconhecido' });
  }
  return getAdmin(deps, id);
}
