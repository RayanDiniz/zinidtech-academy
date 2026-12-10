/** Interfaces (portas) entre a lógica da API e o mundo externo. A lógica depende destas, não do Prisma nem do SMTP. */
import type { Pagination } from './http/pagination.ts';
import type { Role } from './http/types.ts';

export interface MailMessage {
  from: string;
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

// ---------------------------------------------------------------------------
// Suporte ao aluno
// ---------------------------------------------------------------------------
export type SupportCategory = 'PRE_SALE' | 'PAYMENT_ACCESS' | 'CERTIFICATE' | 'PRIVACY' | 'OTHER';
export type SupportStatus = 'OPEN' | 'ANSWERED' | 'CLOSED';

export interface SupportTicketRecord {
  id: string;
  userId: string;
  /** Preenchidos só nas consultas do painel. */
  userName?: string;
  userEmail?: string;
  category: SupportCategory;
  subject: string;
  status: SupportStatus;
  createdAt: Date;
  updatedAt: Date;
  lastMessageAt: Date;
  closedAt: Date | null;
}
export interface SupportMessageRecord {
  id: string;
  fromStaff: boolean;
  body: string;
  createdAt: Date;
}
export interface SupportFilter {
  status?: SupportStatus;
  category?: SupportCategory;
}
export interface SupportRepository {
  /** Abre o chamado com a primeira mensagem. `too_many_open`: o aluno já tem chamados demais em aberto. */
  open(data: { userId: string; category: SupportCategory; subject: string; body: string; maxOpen: number; now: Date }): Promise<{ outcome: 'created'; ticketId: string } | { outcome: 'no_user' } | { outcome: 'too_many_open' }>;
  listByUser(userId: string, p: Pagination): Promise<{ items: SupportTicketRecord[]; total: number }>;
  list(filter: SupportFilter, p: Pagination): Promise<{ items: SupportTicketRecord[]; total: number }>;
  /** Chamado com as mensagens em ordem cronológica. */
  find(id: string): Promise<{ ticket: SupportTicketRecord; messages: SupportMessageRecord[] } | null>;
  /** Atômico: grava a mensagem e ajusta o status. O aluno só escreve no próprio chamado (`not_found` caso contrário). */
  addMessage(data: { ticketId: string; authorUserId: string; fromStaff: boolean; body: string; now: Date }): Promise<'ok' | 'not_found' | 'closed'>;
  setStatus(id: string, status: 'OPEN' | 'CLOSED', now: Date): Promise<SupportTicketRecord | null>;
  countOpen(): Promise<number>;
}

export interface HealthRepository {
  /** Lança se o banco não responder. */
  ping(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Autenticação e usuários (Fase 5)
// ---------------------------------------------------------------------------

export type UserStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'DELETED';
export type TokenType = 'EMAIL_VERIFICATION' | 'PASSWORD_RESET';
export type RevokeReason = 'LOGOUT' | 'LOGOUT_ALL' | 'PASSWORD_CHANGED' | 'PASSWORD_RESET' | 'ADMIN' | 'SESSION_REVOKED';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: Role;
  status: UserStatus;
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
  failedLoginCount: number;
  lockedUntil: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  /** CPF cifrado (nunca o número); só o próprio módulo de perfil o decifra, para exibir mascarado. */
  cpfEncrypted: string | null;
}

export interface SessionRecord {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
}

export type RotateOutcome =
  | { outcome: 'rotated'; userId: string; sessionId: string }
  | { outcome: 'reused'; userId: string }
  | { outcome: 'invalid' };

export interface AuthRepository {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  /** Cria usuário PENDING com papel STUDENT. `duplicate` se e-mail ou CPF já existem. */
  createUser(input: {
    name: string;
    email: string;
    passwordHash: string;
    cpfHash: string;
    cpfEncrypted: string;
    consentAt: Date;
    policyVersion: string | null;
  }): Promise<{ kind: 'created'; id: string } | { kind: 'duplicate' }>;
  /** Cria usuário já ativo e verificado (criação do primeiro administrador). */
  createPrivilegedUser(input: { name: string; email: string; passwordHash: string; role: Role; now: Date }): Promise<{ kind: 'created'; id: string } | { kind: 'duplicate' }>;

  issueToken(userId: string, type: TokenType, tokenHash: string, expiresAt: Date): Promise<void>;
  /** Quando foi emitido o último token deste tipo (para limitar reenvios). */
  lastTokenAt(userId: string, type: TokenType): Promise<Date | null>;
  /** Consome (uso único) e devolve o id do usuário, ou null se inválido/expirado/já usado. */
  consumeToken(tokenHash: string, type: TokenType): Promise<string | null>;
  markEmailVerified(userId: string, now: Date): Promise<void>;

  createSession(input: { userId: string; refreshHash: string; expiresAt: Date; ip: string | null; userAgent: string | null }): Promise<{ id: string }>;
  rotateSession(input: { oldHash: string; newHash: string; expiresAt: Date; ip: string | null; userAgent: string | null }): Promise<RotateOutcome>;
  /** Papel e situação do usuário se a sessão estiver aberta e dentro da validade; senão null. */
  findActiveSession(sessionId: string, userId: string): Promise<{ role: Role; status: UserStatus } | null>;
  revokeSession(sessionId: string, userId: string, reason: RevokeReason): Promise<boolean>;
  revokeUserSessions(userId: string, reason: RevokeReason, exceptSessionId?: string): Promise<number>;
  listSessions(userId: string, limit: number): Promise<SessionRecord[]>;

  registerFailedLogin(userId: string, maxFailures: number, lockMinutes: number): Promise<Date | null>;
  recordSuccessfulLogin(userId: string, now: Date): Promise<void>;
  /** Zera falhas e desbloqueia a conta (após redefinição de senha). */
  clearLock(userId: string): Promise<void>;
  setPassword(userId: string, passwordHash: string, now: Date): Promise<void>;
}

export interface UserListFilter {
  q?: string;
  role?: Role;
  status?: UserStatus;
  sort: { field: 'createdAt' | 'name' | 'email'; direction: 'asc' | 'desc' };
}

export interface UserRepository {
  updateProfile(userId: string, changes: { name?: string; phone?: string | null }): Promise<UserRecord | null>;
  list(filter: UserListFilter, p: { skip: number; take: number }): Promise<{ items: UserRecord[]; total: number }>;
  setStatus(userId: string, status: UserStatus): Promise<void>;
  setRole(userId: string, role: Role): Promise<void>;
  countActiveByRole(role: Role): Promise<number>;
}

export interface AuditEntry {
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId?: string;
  /** Sem dados pessoais. */
  metadata?: Record<string, string | number | boolean | null>;
  ip?: string | null;
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}

// ---------------------------------------------------------------------------
// Cursos, módulos, aulas e progresso (Fase 6)
// ---------------------------------------------------------------------------
export type CourseStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
export type CourseLevel = 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED';
export type AccessType = 'LIFETIME' | 'TEMPORARY';
export type LessonType = 'VIDEO' | 'TEXT' | 'FILE';
export type LessonStatus = 'DRAFT' | 'PUBLISHED';

export interface CategoryRecord {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
}

export interface InstructorRecord {
  id: string;
  name: string;
  bio: string | null;
  photoUrl: string | null;
}

export interface AttachmentRecord {
  id: string;
  lessonId: string;
  name: string;
  /** Chave no armazenamento privado (ainda sem provedor). Nunca sai da API para alunos. */
  storageKey: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: Date;
}

export interface LessonRecord {
  id: string;
  moduleId: string;
  title: string;
  description: string | null;
  type: LessonType;
  /** Referência privada no provedor de vídeo (ainda sem provedor). Nunca sai da API para alunos. */
  videoRef: string | null;
  content: string | null;
  durationSeconds: number | null;
  isFreePreview: boolean;
  isRequired: boolean;
  position: number;
  status: LessonStatus;
  attachments: AttachmentRecord[];
}

export interface ModuleRecord {
  id: string;
  courseId: string;
  title: string;
  description: string | null;
  position: number;
  lessons: LessonRecord[];
}

export interface CourseRecord {
  id: string;
  slug: string;
  title: string;
  shortDescription: string;
  description: string | null;
  level: CourseLevel;
  workloadHours: number;
  priceCents: number;
  currency: string;
  promo: { priceCents: number; startsAt: Date | null; endsAt: Date | null } | null;
  accessType: AccessType;
  accessDays: number | null;
  thumbnailUrl: string | null;
  status: CourseStatus;
  publishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  category: { id: string; slug: string; name: string };
  instructor: InstructorRecord | null;
  /** Só aulas publicadas. */
  lessonCount: number;
  durationSeconds: number;
}

export interface CourseWrite {
  slug: string;
  title: string;
  shortDescription: string;
  description: string | null;
  categoryId: string;
  instructorId: string | null;
  level: CourseLevel;
  workloadHours: number;
  priceCents: number;
  promo: { priceCents: number; startsAt: Date | null; endsAt: Date | null } | null;
  accessType: AccessType;
  accessDays: number | null;
  thumbnailUrl: string | null;
}

export interface CourseFilter {
  q?: string;
  categorySlug?: string;
  categoryId?: string;
  level?: CourseLevel;
  status?: CourseStatus;
  sort: { field: 'title' | 'price' | 'publishedAt' | 'createdAt'; direction: 'asc' | 'desc' };
}

export type WriteOutcome<T = { id: string }> = ({ kind: 'ok' } & T) | { kind: 'duplicate' } | { kind: 'bad_reference' } | { kind: 'not_found' };

export interface LessonWrite {
  title: string;
  description: string | null;
  type: LessonType;
  videoRef: string | null;
  content: string | null;
  durationSeconds: number | null;
  isFreePreview: boolean;
  isRequired: boolean;
  status: LessonStatus;
}

export interface CatalogRepository {
  // categorias e instrutores
  listCategories(opts: { includeInactive: boolean }): Promise<CategoryRecord[]>;
  createCategory(input: { slug: string; name: string; description: string | null; sortOrder: number }): Promise<WriteOutcome>;
  updateCategory(id: string, changes: Partial<{ name: string; description: string | null; sortOrder: number; isActive: boolean }>): Promise<WriteOutcome>;
  listInstructors(): Promise<InstructorRecord[]>;
  createInstructor(input: { name: string; bio: string | null; photoUrl: string | null }): Promise<{ id: string }>;
  updateInstructor(id: string, changes: Partial<{ name: string; bio: string | null; photoUrl: string | null }>): Promise<WriteOutcome>;

  // cursos
  listPublishedCourses(f: CourseFilter, p: { skip: number; take: number }): Promise<{ items: CourseRecord[]; total: number }>;
  findPublishedCourseBySlug(slug: string): Promise<{ course: CourseRecord; modules: ModuleRecord[] } | null>;
  listCourses(f: CourseFilter, p: { skip: number; take: number }): Promise<{ items: CourseRecord[]; total: number }>;
  findCourseById(id: string): Promise<{ course: CourseRecord; modules: ModuleRecord[] } | null>;
  createCourse(data: CourseWrite): Promise<WriteOutcome>;
  updateCourse(id: string, data: CourseWrite): Promise<WriteOutcome>;
  setCourseStatus(id: string, status: CourseStatus, publishedAt: Date | null): Promise<void>;
  countPublishedLessons(courseId: string): Promise<number>;

  // módulos
  findModule(id: string): Promise<{ id: string; courseId: string } | null>;
  addModule(courseId: string, input: { title: string; description: string | null }): Promise<string | null>;
  updateModule(id: string, changes: Partial<{ title: string; description: string | null }>): Promise<boolean>;
  deleteModule(id: string): Promise<'deleted' | 'not_found' | 'has_progress'>;
  reorderModules(courseId: string, ids: string[]): Promise<'ok' | 'not_found' | 'mismatch'>;

  // aulas
  findLesson(id: string): Promise<{ lesson: LessonRecord; courseId: string } | null>;
  addLesson(moduleId: string, input: LessonWrite): Promise<string | null>;
  updateLesson(id: string, input: LessonWrite): Promise<boolean>;
  deleteLesson(id: string): Promise<'deleted' | 'not_found' | 'has_progress'>;
  reorderLessons(moduleId: string, ids: string[]): Promise<'ok' | 'not_found' | 'mismatch'>;
  addAttachment(lessonId: string, input: { name: string; storageKey: string; mimeType: string; sizeBytes: number }): Promise<AttachmentRecord | null>;
  findAttachment(id: string): Promise<{ attachment: AttachmentRecord; courseId: string } | null>;
  deleteAttachment(id: string): Promise<boolean>;
}

export interface LearnerEnrollment {
  id: string;
  courseId: string;
  accessType: AccessType;
  startedAt: Date;
  expiresAt: Date | null;
  course: { slug: string; title: string; thumbnailUrl: string | null; workloadHours: number };
  required: { total: number; completed: number };
}

export interface LearnerLesson {
  lesson: LessonRecord;
  moduleId: string;
  moduleTitle: string;
  completedAt: Date | null;
  lastPositionSeconds: number;
}

export interface LearnerOutline {
  courseId: string;
  modules: { id: string; title: string; description: string | null; position: number; lessons: LearnerLesson[] }[];
}

export type ProgressOutcome = 'ok' | 'no_access' | 'no_lesson';

export interface LearningRepository {
  /** Matrículas ACTIVE e dentro da validade. */
  listActiveEnrollments(userId: string, now: Date): Promise<LearnerEnrollment[]>;
  findActiveEnrollment(userId: string, courseId: string, now: Date): Promise<{ id: string; expiresAt: Date | null } | null>;
  findActiveEnrollmentBySlug(userId: string, courseSlug: string, now: Date): Promise<{ id: string; courseId: string; expiresAt: Date | null; course: { slug: string; title: string } } | null>;
  /** Só módulos e aulas PUBLICADAS, em ordem, com o progresso da matrícula. */
  loadOutline(courseId: string, enrollmentId: string): Promise<LearnerOutline>;
  /** Aula PUBLICADA e o curso a que pertence. */
  findPublishedLesson(lessonId: string): Promise<{ lesson: LessonRecord; courseId: string } | null>;
  record(input: { enrollmentId: string; userId: string; lessonId: string; positionSeconds: number | null; complete: boolean | null }): Promise<ProgressOutcome>;
}

// --- Avaliações (Fase 7) -------------------------------------------------------

export type ExamStatus = 'DRAFT' | 'PUBLISHED';
export type AttemptStatus = 'IN_PROGRESS' | 'SUBMITTED' | 'EXPIRED';

export interface ExamOptionRecord {
  id: string;
  text: string;
  isCorrect: boolean;
  position: number;
}
export interface ExamQuestionRecord {
  id: string;
  statement: string;
  weight: number;
  position: number;
  options: ExamOptionRecord[];
}
export interface ExamRecord {
  id: string;
  courseId: string;
  title: string;
  description: string | null;
  passingGrade: number;
  /** null = ilimitado. */
  maxAttempts: number | null;
  timeLimitMinutes: number | null;
  status: ExamStatus;
  /** Quantas tentativas já existem (de qualquer aluno): com tentativas, o conteúdo fica travado. */
  attemptCount: number;
  createdAt: Date;
  updatedAt: Date;
  questions: ExamQuestionRecord[];
}
export interface ExamWrite {
  title: string;
  description: string | null;
  passingGrade: number;
  maxAttempts: number | null;
  timeLimitMinutes: number | null;
}
export interface QuestionWrite {
  statement: string;
  weight: number;
  options: { text: string; isCorrect: boolean }[];
}
export type ExamWriteOutcome = { kind: 'ok'; id: string } | { kind: 'not_found' } | { kind: 'duplicate' } | { kind: 'locked' };

export interface AttemptRecord {
  id: string;
  examId: string;
  enrollmentId: string;
  attemptNumber: number;
  status: AttemptStatus;
  startedAt: Date;
  submittedAt: Date | null;
  grade: number | null;
  passed: boolean | null;
  answers: { questionId: string; optionId: string | null; isCorrect: boolean | null }[];
}
export type StartOutcome = { kind: 'created'; attemptId: string } | { kind: 'resumed'; attemptId: string } | { kind: 'no_access' } | { kind: 'unavailable' } | { kind: 'no_attempts_left' };
export type AnswerOutcome = 'ok' | 'not_found' | 'no_access' | 'closed' | 'expired' | 'invalid';
export type SubmitOutcome = 'ok' | 'already' | 'not_found' | 'no_access';

export interface ExamRepository {
  findByCourseId(courseId: string): Promise<ExamRecord | null>;
  findById(id: string): Promise<ExamRecord | null>;
  /** A prova a que a questão pertence. */
  findByQuestionId(questionId: string): Promise<ExamRecord | null>;
  courseExists(courseId: string): Promise<boolean>;
  create(courseId: string, write: ExamWrite): Promise<ExamWriteOutcome>;
  update(id: string, patch: Partial<ExamWrite>): Promise<ExamWriteOutcome>;
  setStatus(id: string, status: ExamStatus): Promise<'ok' | 'not_found' | 'incomplete'>;
  /** Cria (questionId nulo) ou substitui a questão com as alternativas, de forma atômica. */
  saveQuestion(examId: string, questionId: string | null, write: QuestionWrite): Promise<ExamWriteOutcome>;
  deleteQuestion(questionId: string): Promise<ExamWriteOutcome>;
  /** Encerra e corrige as tentativas em andamento cujo prazo acabou. */
  closeExpired(enrollmentId: string, examId: string, now: Date): Promise<void>;
  listAttempts(enrollmentId: string, examId: string): Promise<AttemptRecord[]>;
  /** Só devolve tentativa do próprio usuário; `answers` vem preenchido. */
  findAttempt(attemptId: string, userId: string): Promise<{ attempt: AttemptRecord; courseId: string } | null>;
  startAttempt(input: { enrollmentId: string; userId: string; examId: string; now: Date }): Promise<StartOutcome>;
  saveAnswer(input: { attemptId: string; userId: string; questionId: string; optionId: string; now: Date }): Promise<AnswerOutcome>;
  submit(input: { attemptId: string; userId: string; now: Date }): Promise<SubmitOutcome>;
}

// --- Pedidos, pagamentos e matrículas (Fase 8) ----------------------------------

export type OrderStatus = 'PENDING' | 'PAID' | 'CANCELLED' | 'REFUNDED' | 'EXPIRED';
export type PaymentStatus = 'PENDING' | 'CONFIRMED' | 'FAILED' | 'REFUNDED' | 'CANCELLED';
export type PaymentMethod = 'PIX' | 'CREDIT_CARD' | 'BOLETO';
export type PaymentProviderCode = 'INTER' | 'ASAAS' | 'MERCADO_PAGO';
export type EnrollmentStatus = 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED';
export type EnrollmentSource = 'PAYMENT' | 'ADMIN';

export interface OrderItemRecord {
  id: string;
  courseId: string;
  title: string;
  unitPriceCents: number;
}
export interface PaymentRecord {
  id: string;
  orderId: string;
  provider: PaymentProviderCode;
  providerPaymentId: string;
  method: PaymentMethod;
  status: PaymentStatus;
  amountCents: number;
  paidAt: Date | null;
  expiresAt: Date | null;
  /** Instruções ao pagador (PIX copia e cola, linha digitável...). Nunca dados de cartão. */
  data: Record<string, unknown>;
  createdAt: Date;
}
export interface OrderRecord {
  id: string;
  userId: string;
  status: OrderStatus;
  totalCents: number;
  currency: string;
  paidAt: Date | null;
  cancelledAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
  items: OrderItemRecord[];
  payments: PaymentRecord[];
}
export type CreateOrderOutcome =
  | { kind: 'created'; orderId: string }
  | { kind: 'paid_free'; orderId: string }
  | { kind: 'no_user' }
  | { kind: 'invalid' }
  | { kind: 'unavailable'; courseId: string }
  | { kind: 'already_enrolled'; courseId: string }
  | { kind: 'pending_exists'; courseId: string; orderId: string };
export type RegisterPaymentOutcome =
  | { kind: 'created'; paymentId: string }
  | { kind: 'pending_exists'; paymentId: string }
  | { kind: 'no_order' }
  | { kind: 'not_payable' }
  | { kind: 'amount_mismatch' };
export type ApplyPaymentOutcome = 'applied' | 'unchanged' | 'unknown_payment' | 'amount_mismatch' | 'duplicate_payment' | 'order_cancelled';
export type WebhookRecord = 'new' | 'done' | 'retry';

export interface EnrollmentRecord {
  id: string;
  userId: string;
  courseId: string;
  courseTitle: string;
  source: EnrollmentSource;
  status: EnrollmentStatus;
  accessType: AccessType;
  startedAt: Date;
  expiresAt: Date | null;
  cancelledAt: Date | null;
  grantedById: string | null;
  orderId: string | null;
}
export type GrantEnrollmentOutcome = { kind: 'created'; id: string } | { kind: 'no_user' } | { kind: 'no_course' } | { kind: 'already_enrolled' };

export interface OrderRepository {
  createOrder(input: { userId: string; items: { courseId: string; title: string; priceCents: number }[]; now: Date; expiresAt: Date }): Promise<CreateOrderOutcome>;
  findOrder(id: string): Promise<OrderRecord | null>;
  listOrders(filter: { userId?: string; status?: OrderStatus }, page: { skip: number; take: number }): Promise<{ items: OrderRecord[]; total: number }>;
  /** Encerra os pedidos pendentes vencidos do usuário. */
  expireStale(userId: string, now: Date): Promise<void>;
  /** Dados do pagador para o gateway. O CPF vem protegido (quem usa decifra). */
  findPayer(userId: string): Promise<{ name: string; email: string; cpfEncrypted: string | null } | null>;
  registerPayment(input: {
    orderId: string; userId: string; provider: PaymentProviderCode; providerPaymentId: string; method: PaymentMethod; amountCents: number;
    data: Record<string, unknown>; expiresAt: Date | null; now: Date;
  }): Promise<RegisterPaymentOutcome>;
  /** Aplica o estado que o GATEWAY informou ao consultar o pagamento (nunca o corpo do webhook). */
  applyPayment(input: {
    provider: PaymentProviderCode; providerPaymentId: string; status: 'CONFIRMED' | 'FAILED' | 'CANCELLED' | 'REFUNDED'; amountCents: number; paidAt: Date | null; now: Date;
  }): Promise<ApplyPaymentOutcome>;
  /** userId nulo = administração. */
  cancelOrder(orderId: string, userId: string | null, now: Date): Promise<'ok' | 'not_found' | 'not_pending'>;
  /** Marca como reembolsado (depois que o gateway já devolveu o dinheiro) e cancela as matrículas do pedido. */
  refundOrder(orderId: string, now: Date): Promise<'ok' | 'not_found' | 'not_paid'>;
  recordWebhook(input: { provider: PaymentProviderCode; eventId: string; type: string; payload: Record<string, unknown> }): Promise<WebhookRecord>;
  finishWebhook(input: { provider: PaymentProviderCode; eventId: string; status: 'PROCESSED' | 'IGNORED' | 'FAILED'; error: string | null; providerPaymentId: string | null; now: Date }): Promise<void>;

  grantEnrollment(input: { userId: string; courseId: string; adminId: string; accessType: AccessType | null; accessDays: number | null; now: Date }): Promise<GrantEnrollmentOutcome>;
  setEnrollmentStatus(id: string, status: 'ACTIVE' | 'SUSPENDED' | 'CANCELLED', now: Date): Promise<'ok' | 'not_found' | 'invalid_transition'>;
  findEnrollment(id: string): Promise<EnrollmentRecord | null>;
  listEnrollments(
    filter: { userId?: string; courseId?: string; status?: EnrollmentStatus; source?: EnrollmentSource },
    page: { skip: number; take: number },
  ): Promise<{ items: EnrollmentRecord[]; total: number }>;
}

// --- Gateway de pagamento (interface; nenhum gateway está implementado ainda) ------

export interface GatewayPayer {
  name: string;
  email: string;
  /** Só dígitos. Nunca registrado em log. */
  cpf: string | null;
}
export interface ChargeRequest {
  orderId: string;
  amountCents: number;
  method: PaymentMethod;
  payer: GatewayPayer;
  description: string;
  expiresAt: Date;
  /** Repetir a mesma chave não deve criar outra cobrança. */
  idempotencyKey: string;
}
export interface ChargeResult {
  providerPaymentId: string;
  expiresAt: Date | null;
  /** O que o front mostra ao pagador (ex.: pixCopyPaste, boletoDigitableLine). Sem dados de cartão. */
  instructions: Record<string, string | number | null>;
}
export interface GatewayPaymentState {
  status: 'PENDING' | 'CONFIRMED' | 'FAILED' | 'CANCELLED' | 'REFUNDED';
  amountCents: number;
  paidAt: Date | null;
}
export interface VerifiedWebhook {
  /** Identificador do evento no provedor (base da idempotência). */
  eventId: string;
  type: string;
  /** Pagamento a que o evento se refere, se houver. */
  providerPaymentId: string | null;
  /** O que fica guardado: sem segredos e sem dados pessoais desnecessários. */
  payload: Record<string, unknown>;
}
export interface WebhookInput {
  headers: Record<string, string | undefined>;
  /** Parâmetros da URL (alguns provedores autenticam por um segredo na URL). */
  query: Record<string, string | string[] | undefined>;
  rawBody: string;
  body: unknown;
}
export interface PaymentGateway {
  readonly provider: PaymentProviderCode;
  readonly methods: readonly PaymentMethod[];
  createCharge(request: ChargeRequest): Promise<ChargeResult>;
  /** Consulta direta: a fonte de verdade do estado do pagamento. */
  fetchPayment(providerPaymentId: string): Promise<GatewayPaymentState>;
  cancelCharge(providerPaymentId: string): Promise<void>;
  refund(providerPaymentId: string, amountCents: number): Promise<void>;
  /**
   * Confere a autenticidade da notificação. Devolve null se não for autêntica; senão, os eventos que ela traz
   * (uma notificação pode trazer vários; lista vazia = autêntica, mas sem nada a processar).
   */
  verifyWebhook(input: WebhookInput): VerifiedWebhook[] | null;
}
export interface GatewayRegistry {
  byProvider(provider: string): PaymentGateway | undefined;
  forMethod(method: PaymentMethod): PaymentGateway | undefined;
}

// ---------------------------------------------------------------------------
// Certificados (Fase 9)
// ---------------------------------------------------------------------------
export type CertificateStatus = 'ISSUED' | 'REVOKED';
export interface CertificateRecord {
  id: string;
  code: string;
  userId: string;
  courseId: string;
  holderName: string;
  courseTitle: string;
  workloadHours: number;
  status: CertificateStatus;
  issuedAt: Date;
  /** Data de conclusão: a da avaliação aprovada que habilitou o certificado. */
  completedAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
}
export type IssueCertificateOutcome =
  | { kind: 'created' | 'existing'; id: string }
  | { kind: 'no_course' | 'no_access' | 'payment_required' | 'progress_insufficient' | 'no_exam' | 'exam_not_passed' | 'code_taken' };
export interface CertificateRepository {
  /** Confere as 5 condições de emissão e emite, tudo numa transação (função SQL `certificate_issue`). */
  issue(input: { userId: string; courseId: string; code: string; now: Date }): Promise<IssueCertificateOutcome>;
  findById(id: string): Promise<CertificateRecord | null>;
  findByCode(code: string): Promise<CertificateRecord | null>;
  listByUser(userId: string): Promise<CertificateRecord[]>;
  list(filter: { status?: CertificateStatus; userId?: string; courseId?: string }, page: { skip: number; take: number }): Promise<{ items: CertificateRecord[]; total: number }>;
  revoke(id: string, adminId: string, reason: string, now: Date): Promise<'ok' | 'not_found' | 'already_revoked'>;
}

// ---------------------------------------------------------------------------
// Painel administrativo (Fase 11)
// ---------------------------------------------------------------------------
export interface TopCourseRow {
  courseId: string;
  slug: string;
  title: string;
  sales: number;
  revenueCents: number;
}
export interface DashboardData {
  generatedAt: string;
  students: { total: number; active: number; newLast30Days: number };
  courses: { total: number; published: number; draft: number; archived: number };
  enrollments: { total: number; active: number; newLast30Days: number };
  sales: { paidOrders: number; revenueCents: number; last30DaysOrders: number; last30DaysCents: number; refundedOrders: number; refundedCents: number };
  pendingPayments: { orders: number; cents: number };
  certificates: { issued: number; revoked: number };
  /** Pedidos de suporte aguardando a equipe (vem do módulo de suporte, não da função SQL do painel). */
  supportTickets: { open: number };
  topCourses: TopCourseRow[];
}
export interface SalesReportRow {
  period: string;
  paidOrders: number;
  revenueCents: number;
  refundedOrders: number;
  refundedCents: number;
}
export interface SalesReportData {
  from: string;
  to: string;
  group: 'day' | 'month';
  rows: SalesReportRow[];
  totals: { paidOrders: number; revenueCents: number; refundedOrders: number; refundedCents: number };
  topCourses: TopCourseRow[];
}
export interface AuditRow {
  id: string;
  actorUserId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
  createdAt: Date;
}
export interface AuditFilter {
  action?: string;
  entityType?: string;
  entityId?: string;
  actorUserId?: string;
}
export interface AdminMetricsRepository {
  dashboard(now: Date): Promise<Omit<DashboardData, 'supportTickets'>>;
  /** `to` é inclusivo. Datas no formato AAAA-MM-DD, no horário de Brasília. */
  salesReport(from: string, to: string, group: 'day' | 'month'): Promise<SalesReportData>;
  listAudit(filter: AuditFilter, p: Pagination): Promise<{ items: AuditRow[]; total: number }>;
}
