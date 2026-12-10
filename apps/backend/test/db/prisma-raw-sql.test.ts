import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { backendRoot, createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { parsePrismaSchema } from './prisma-schema.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; SQL dos repositórios não conferido';

/**
 * Os repositórios Prisma de autenticação não rodam aqui (sem Prisma Client). Mas o SQL bruto deles
 * ($queryRaw / $executeRaw) pode ser conferido no PostgreSQL real: tabelas, colunas, funções, enums e tipos.
 * Cada `${param}` vira NULL (a cláusula `::tipo` que o acompanha é mantida) e o comando roda numa transação desfeita.
 * Isso NÃO prova que o Prisma envia os parâmetros com os tipos esperados; prova que o SQL é válido contra o banco.
 */
describe('SQL bruto dos repositórios Prisma x banco real', { skip }, () => {
  let db: TestDb;
  before(() => {
    db = createTestDb();
  });
  after(() => db?.drop());

  const files = ['auth-repositories.ts', 'catalog-repositories.ts', 'exam-repositories.ts', 'order-repositories.ts', 'certificate-repositories.ts', 'admin-repositories.ts', 'support-repositories.ts'];
  const sources = files.map((f) => readFileSync(join(backendRoot, 'src', 'infra', 'prisma', f), 'utf8'));
  const source = sources.join('\n');
  const statements = [...source.matchAll(/\$(?:queryRaw|executeRaw)(?:<[^`]*>)?`([^`]*)`/g)].map((m) => (m[1] as string).replace(/\$\{[^}]*\}/g, 'NULL').trim());

  it('encontra todas as consultas brutas esperadas', () => {
    assert.ok(statements.length >= 30, `só ${statements.length} consultas extraídas`);
  });

  it('cada consulta é válida contra o esquema migrado (nomes e tipos)', () => {
    for (const sql of statements) {
      const r = db.run(`begin; ${sql}; rollback;`);
      // Funções chamadas com NULL podem esbarrar em restrições de dados (NOT NULL/CHECK): isso prova que o nome e os tipos
      // resolveram. Qualquer outro erro (tabela, coluna, função, tipo ou sintaxe inexistente) reprova.
      const dataOnly = !r.ok && /violates (not-null|check) constraint/.test(r.stderr);
      assert.ok(r.ok || dataOnly, `SQL recusado pelo PostgreSQL:\n${sql}\n${r.stderr}`);
    }
  });

  it('os modelos e campos usados em prisma.<modelo>.<operação> existem no schema.prisma', () => {
    const { models } = parsePrismaSchema();
    const names = new Set(models.map((m) => m.name.charAt(0).toLowerCase() + m.name.slice(1)));
    const used = [...source.matchAll(/prisma\.(\w+)\.(?:findMany|findFirst|findUnique|create|update|delete|count)\(/g)].map((m) => m[1] as string);
    assert.ok(used.length >= 20);
    for (const d of used) assert.ok(names.has(d), `prisma.${d} não existe`);
    const user = new Set(models.find((m) => m.name === 'User')?.fields.map((f) => f.name));
    for (const f of ['cpfHash', 'cpfEncrypted', 'failedLoginCount', 'lockedUntil', 'passwordChangedAt', 'privacyConsentAt', 'privacyPolicyVersion', 'emailVerifiedAt', 'lastLoginAt', 'deletedAt', 'role', 'status']) assert.ok(user.has(f), `User.${f}`);
    const sess = new Set(models.find((m) => m.name === 'UserSession')?.fields.map((f) => f.name));
    for (const f of ['refreshTokenHash', 'lastUsedAt', 'revokedReason', 'revokedAt', 'userAgent', 'ipAddress', 'createdAt', 'expiresAt']) assert.ok(sess.has(f), `UserSession.${f}`);
    const tok = new Set(models.find((m) => m.name === 'AuthToken')?.fields.map((f) => f.name));
    for (const f of ['userId', 'type', 'createdAt']) assert.ok(tok.has(f), `AuthToken.${f}`);
    const audit = new Set(models.find((m) => m.name === 'AuditLog')?.fields.map((f) => f.name));
    for (const f of ['actorUserId', 'action', 'entityType', 'entityId', 'metadata', 'ipAddress']) assert.ok(audit.has(f), `AuditLog.${f}`);
    const fields = (m: string): Set<string> => new Set(models.find((x) => x.name === m)?.fields.map((f) => f.name));
    const need: Record<string, string[]> = {
      Course: ['promoPriceCents', 'promoStartsAt', 'promoEndsAt', 'shortDescription', 'workloadHours', 'priceCents', 'accessType', 'accessDays', 'thumbnailUrl', 'publishedAt', 'categoryId', 'instructorId', 'category', 'instructor', 'modules', 'slug', 'level', 'status'],
      Lesson: ['isRequired', 'isFreePreview', 'videoRef', 'content', 'durationSeconds', 'position', 'status', 'type', 'attachments', 'module', 'moduleId'],
      CourseModule: ['courseId', 'position', 'title', 'description', 'lessons'],
      LessonAttachment: ['lessonId', 'name', 'storageKey', 'mimeType', 'sizeBytes', 'createdAt'],
      LessonProgress: ['enrollmentId', 'lessonId', 'completedAt', 'lastPositionSeconds'],
      Enrollment: ['userId', 'courseId', 'status', 'expiresAt', 'startedAt', 'accessType', 'course', 'source', 'cancelledAt', 'grantedById', 'orderItem', 'createdAt'],
      Order: ['userId', 'status', 'totalCents', 'currency', 'paidAt', 'cancelledAt', 'expiresAt', 'createdAt', 'items', 'payments'],
      OrderItem: ['orderId', 'courseId', 'titleSnapshot', 'unitPriceCents'],
      Payment: ['orderId', 'provider', 'providerPaymentId', 'method', 'status', 'amountCents', 'paidAt', 'expiresAt', 'paymentData', 'createdAt'],
      PaymentWebhookEvent: ['provider', 'providerEventId', 'eventType', 'paymentId', 'payload', 'signatureValid', 'status', 'errorMessage'],
      Category: ['slug', 'name', 'description', 'sortOrder', 'isActive'],
      Instructor: ['name', 'bio', 'photoUrl'],
      Exam: ['courseId', 'title', 'description', 'passingGrade', 'maxAttempts', 'timeLimitMinutes', 'status', 'createdAt', 'updatedAt', 'questions', 'attempts'],
      ExamQuestion: ['examId', 'statement', 'weight', 'position', 'options'],
      ExamOption: ['questionId', 'text', 'isCorrect', 'position'],
      ExamAttempt: ['examId', 'enrollmentId', 'attemptNumber', 'status', 'startedAt', 'submittedAt', 'grade', 'passed', 'answers', 'enrollment'],
      Certificate: ['code', 'userId', 'courseId', 'holderName', 'courseTitle', 'workloadHours', 'status', 'issuedAt', 'revokedAt', 'revokedReason', 'attempt'],
      ExamAnswer: ['attemptId', 'questionId', 'optionId', 'isCorrect'],
      SupportTicket: ['userId', 'category', 'subject', 'status', 'createdAt', 'updatedAt', 'lastMessageAt', 'closedAt', 'messages', 'user'],
      SupportMessage: ['ticketId', 'authorUserId', 'fromStaff', 'body', 'createdAt'],
      AuditLog: ['actorUserId', 'action', 'entityType', 'entityId', 'metadata', 'ipAddress', 'createdAt'],
    };
    for (const [m, list] of Object.entries(need)) for (const f of list) assert.ok(fields(m).has(f), `${m}.${f}`);
  });
});
