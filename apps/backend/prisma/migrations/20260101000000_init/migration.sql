-- ZinidTech: migração inicial (Fase 4).
-- Escrita à mão e validada em PostgreSQL 16 real (ver apps/backend/test/db/).
-- Regras que o Prisma não expressa (CHECK, índices parciais, gatilhos, FKs compostas)
-- vivem aqui; o schema.prisma descreve tabelas, colunas e relações.

-- ---------------------------------------------------------------------------
-- Tipos enumerados
-- ---------------------------------------------------------------------------
CREATE TYPE "user_status" AS ENUM ('PENDING', 'ACTIVE', 'SUSPENDED', 'DELETED');
CREATE TYPE "publish_status" AS ENUM ('DRAFT', 'PUBLISHED');
CREATE TYPE "course_status" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');
CREATE TYPE "course_level" AS ENUM ('BEGINNER', 'INTERMEDIATE', 'ADVANCED');
CREATE TYPE "access_type" AS ENUM ('LIFETIME', 'TEMPORARY');
CREATE TYPE "lesson_type" AS ENUM ('VIDEO', 'TEXT', 'FILE');
CREATE TYPE "enrollment_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'EXPIRED', 'CANCELLED');
CREATE TYPE "enrollment_source" AS ENUM ('PAYMENT', 'ADMIN');
CREATE TYPE "attempt_status" AS ENUM ('IN_PROGRESS', 'SUBMITTED', 'EXPIRED');
CREATE TYPE "order_status" AS ENUM ('PENDING', 'PAID', 'CANCELLED', 'REFUNDED', 'EXPIRED');
CREATE TYPE "payment_provider" AS ENUM ('ASAAS', 'MERCADO_PAGO');
CREATE TYPE "payment_method" AS ENUM ('PIX', 'CREDIT_CARD', 'BOLETO');
CREATE TYPE "payment_status" AS ENUM ('PENDING', 'CONFIRMED', 'FAILED', 'REFUNDED', 'CANCELLED');
CREATE TYPE "webhook_status" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED');
CREATE TYPE "certificate_status" AS ENUM ('ISSUED', 'REVOKED');
CREATE TYPE "certificate_event_type" AS ENUM ('ISSUED', 'REVOKED', 'REISSUED', 'VERIFIED');

-- ---------------------------------------------------------------------------
-- Função de apoio: atualiza updated_at em qualquer UPDATE
-- ---------------------------------------------------------------------------
CREATE FUNCTION "set_updated_at"() RETURNS trigger AS $$
BEGIN
  NEW."updated_at" = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Identidade e acesso
-- ---------------------------------------------------------------------------
CREATE TABLE "roles" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"        text NOT NULL,
  "name"        text NOT NULL,
  "description" text,
  CONSTRAINT "roles_code_key" UNIQUE ("code"),
  CONSTRAINT "roles_code_check" CHECK ("code" IN ('SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'STUDENT'))
);

CREATE TABLE "permissions" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"        text NOT NULL,
  "description" text,
  CONSTRAINT "permissions_code_key" UNIQUE ("code")
);

CREATE TABLE "role_permissions" (
  "role_id"       uuid NOT NULL REFERENCES "roles"("id") ON DELETE CASCADE,
  "permission_id" uuid NOT NULL REFERENCES "permissions"("id") ON DELETE CASCADE,
  PRIMARY KEY ("role_id", "permission_id")
);
CREATE INDEX "role_permissions_permission_id_idx" ON "role_permissions"("permission_id");

CREATE TABLE "users" (
  "id"                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "role_id"           uuid NOT NULL REFERENCES "roles"("id") ON DELETE RESTRICT,
  "name"              text NOT NULL,
  "email"             text NOT NULL,
  -- CPF: nunca em texto puro; a forma protegida é definida na Fase 5.
  "cpf"               text,
  "phone"             text,
  "password_hash"     text,
  "status"            "user_status" NOT NULL DEFAULT 'PENDING',
  "email_verified_at" timestamptz,
  "last_login_at"     timestamptz,
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "updated_at"        timestamptz NOT NULL DEFAULT now(),
  "deleted_at"        timestamptz,
  CONSTRAINT "users_email_key" UNIQUE ("email"),
  CONSTRAINT "users_cpf_key" UNIQUE ("cpf"),
  CONSTRAINT "users_email_lower_check" CHECK ("email" = lower("email")),
  CONSTRAINT "users_name_check" CHECK (char_length(btrim("name")) >= 2),
  CONSTRAINT "users_deleted_check" CHECK (("status" = 'DELETED') = ("deleted_at" IS NOT NULL))
);
CREATE INDEX "users_role_id_idx" ON "users"("role_id");
CREATE INDEX "users_status_idx" ON "users"("status");

CREATE TABLE "user_sessions" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"            uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  -- Somente o hash do refresh token é guardado, nunca o token.
  "refresh_token_hash" text NOT NULL,
  -- Todos os tokens derivados de um mesmo login compartilham a família (detecção de reuso).
  "family_id"          uuid NOT NULL DEFAULT gen_random_uuid(),
  "user_agent"         text,
  "ip_address"         inet,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "expires_at"         timestamptz NOT NULL,
  "revoked_at"         timestamptz,
  "replaced_by_id"     uuid REFERENCES "user_sessions"("id") ON DELETE SET NULL,
  CONSTRAINT "user_sessions_refresh_token_hash_key" UNIQUE ("refresh_token_hash"),
  CONSTRAINT "user_sessions_expiry_check" CHECK ("expires_at" > "created_at")
);
CREATE INDEX "user_sessions_user_id_idx" ON "user_sessions"("user_id");
CREATE INDEX "user_sessions_replaced_by_id_idx" ON "user_sessions"("replaced_by_id");
CREATE INDEX "user_sessions_family_id_idx" ON "user_sessions"("family_id");
CREATE INDEX "user_sessions_expires_at_idx" ON "user_sessions"("expires_at");

-- ---------------------------------------------------------------------------
-- Educacional: catálogo
-- ---------------------------------------------------------------------------
CREATE TABLE "instructors" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "name"       text NOT NULL,
  "bio"        text,
  "photo_url"  text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "instructors_user_id_key" UNIQUE ("user_id")
);

CREATE TABLE "categories" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "slug"        text NOT NULL,
  "name"        text NOT NULL,
  "description" text,
  "sort_order"  integer NOT NULL DEFAULT 0,
  "is_active"   boolean NOT NULL DEFAULT true,
  CONSTRAINT "categories_slug_key" UNIQUE ("slug"),
  CONSTRAINT "categories_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

CREATE TABLE "courses" (
  "id"                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "category_id"       uuid NOT NULL REFERENCES "categories"("id") ON DELETE RESTRICT,
  "instructor_id"     uuid REFERENCES "instructors"("id") ON DELETE SET NULL,
  "slug"              text NOT NULL,
  "title"             text NOT NULL,
  "short_description" text NOT NULL,
  "description"       text,
  "level"             "course_level" NOT NULL DEFAULT 'BEGINNER',
  "workload_hours"    integer NOT NULL,
  -- Dinheiro sempre em centavos (inteiro).
  "price_cents"       integer NOT NULL,
  "currency"          char(3) NOT NULL DEFAULT 'BRL',
  "access_type"       "access_type" NOT NULL DEFAULT 'LIFETIME',
  "access_days"       integer,
  "thumbnail_url"     text,
  "status"            "course_status" NOT NULL DEFAULT 'DRAFT',
  "published_at"      timestamptz,
  "created_at"        timestamptz NOT NULL DEFAULT now(),
  "updated_at"        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "courses_slug_key" UNIQUE ("slug"),
  CONSTRAINT "courses_slug_check" CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "courses_workload_check" CHECK ("workload_hours" > 0),
  CONSTRAINT "courses_price_check" CHECK ("price_cents" >= 0),
  CONSTRAINT "courses_access_check" CHECK (
    ("access_type" = 'LIFETIME' AND "access_days" IS NULL)
    OR ("access_type" = 'TEMPORARY' AND "access_days" IS NOT NULL AND "access_days" > 0)
  ),
  CONSTRAINT "courses_published_check" CHECK ("status" <> 'PUBLISHED' OR "published_at" IS NOT NULL)
);
CREATE INDEX "courses_category_id_idx" ON "courses"("category_id");
CREATE INDEX "courses_instructor_id_idx" ON "courses"("instructor_id");
CREATE INDEX "courses_status_idx" ON "courses"("status");

CREATE TABLE "course_modules" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "course_id"   uuid NOT NULL REFERENCES "courses"("id") ON DELETE CASCADE,
  "title"       text NOT NULL,
  "description" text,
  "position"    integer NOT NULL,
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  "updated_at"  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "course_modules_position_check" CHECK ("position" >= 1),
  -- Adiável: permite reordenar vários módulos numa mesma transação.
  CONSTRAINT "course_modules_course_id_position_key" UNIQUE ("course_id", "position") DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE "lessons" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "module_id"        uuid NOT NULL REFERENCES "course_modules"("id") ON DELETE CASCADE,
  "title"            text NOT NULL,
  "description"      text,
  "type"             "lesson_type" NOT NULL DEFAULT 'VIDEO',
  -- Referência privada no provedor de vídeo; nunca uma URL pública.
  "video_ref"        text,
  "content"          text,
  "duration_seconds" integer,
  "is_free_preview"  boolean NOT NULL DEFAULT false,
  "position"         integer NOT NULL,
  "status"           "publish_status" NOT NULL DEFAULT 'DRAFT',
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  "updated_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "lessons_position_check" CHECK ("position" >= 1),
  CONSTRAINT "lessons_duration_check" CHECK ("duration_seconds" IS NULL OR "duration_seconds" >= 0),
  CONSTRAINT "lessons_module_id_position_key" UNIQUE ("module_id", "position") DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE "lesson_attachments" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "lesson_id"   uuid NOT NULL REFERENCES "lessons"("id") ON DELETE CASCADE,
  "name"        text NOT NULL,
  "storage_key" text NOT NULL,
  "mime_type"   text NOT NULL,
  "size_bytes"  bigint NOT NULL,
  "created_at"  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "lesson_attachments_size_check" CHECK ("size_bytes" >= 0)
);
CREATE INDEX "lesson_attachments_lesson_id_idx" ON "lesson_attachments"("lesson_id");

-- ---------------------------------------------------------------------------
-- Comercial (antes das matrículas, que podem apontar para um item de pedido)
-- ---------------------------------------------------------------------------
CREATE TABLE "orders" (
  "id"           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"      uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "status"       "order_status" NOT NULL DEFAULT 'PENDING',
  "total_cents"  integer NOT NULL,
  "currency"     char(3) NOT NULL DEFAULT 'BRL',
  "paid_at"      timestamptz,
  "cancelled_at" timestamptz,
  "created_at"   timestamptz NOT NULL DEFAULT now(),
  "updated_at"   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "orders_total_check" CHECK ("total_cents" >= 0),
  CONSTRAINT "orders_paid_check" CHECK ("status" NOT IN ('PAID', 'REFUNDED') OR "paid_at" IS NOT NULL)
);
CREATE INDEX "orders_user_id_idx" ON "orders"("user_id");
CREATE INDEX "orders_status_idx" ON "orders"("status");

CREATE TABLE "order_items" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "order_id"         uuid NOT NULL REFERENCES "orders"("id") ON DELETE CASCADE,
  "course_id"        uuid NOT NULL REFERENCES "courses"("id") ON DELETE RESTRICT,
  -- Fotografia do que foi vendido, para o histórico não mudar se o curso mudar.
  "title_snapshot"   text NOT NULL,
  "unit_price_cents" integer NOT NULL,
  CONSTRAINT "order_items_order_id_course_id_key" UNIQUE ("order_id", "course_id"),
  CONSTRAINT "order_items_price_check" CHECK ("unit_price_cents" >= 0)
);
CREATE INDEX "order_items_course_id_idx" ON "order_items"("course_id");

CREATE TABLE "payments" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "order_id"            uuid NOT NULL REFERENCES "orders"("id") ON DELETE RESTRICT,
  "provider"            "payment_provider" NOT NULL,
  "provider_payment_id" text NOT NULL,
  "method"              "payment_method" NOT NULL,
  "status"              "payment_status" NOT NULL DEFAULT 'PENDING',
  "amount_cents"        integer NOT NULL,
  "paid_at"             timestamptz,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "updated_at"          timestamptz NOT NULL DEFAULT now(),
  -- Nenhum dado de cartão é armazenado aqui.
  CONSTRAINT "payments_provider_provider_payment_id_key" UNIQUE ("provider", "provider_payment_id"),
  CONSTRAINT "payments_amount_check" CHECK ("amount_cents" >= 0),
  CONSTRAINT "payments_confirmed_check" CHECK ("status" <> 'CONFIRMED' OR "paid_at" IS NOT NULL)
);
CREATE INDEX "payments_order_id_idx" ON "payments"("order_id");
CREATE INDEX "payments_status_idx" ON "payments"("status");

CREATE TABLE "payment_webhook_events" (
  "id"                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "provider"          "payment_provider" NOT NULL,
  "provider_event_id" text NOT NULL,
  "event_type"        text NOT NULL,
  "payment_id"        uuid REFERENCES "payments"("id") ON DELETE SET NULL,
  "payload"           jsonb NOT NULL,
  "signature_valid"   boolean NOT NULL,
  "status"            "webhook_status" NOT NULL DEFAULT 'RECEIVED',
  "error_message"     text,
  "received_at"       timestamptz NOT NULL DEFAULT now(),
  "processed_at"      timestamptz,
  -- Idempotência: o mesmo evento do provedor nunca é gravado duas vezes.
  CONSTRAINT "payment_webhook_events_provider_event_key" UNIQUE ("provider", "provider_event_id")
);
CREATE INDEX "payment_webhook_events_payment_id_idx" ON "payment_webhook_events"("payment_id");
CREATE INDEX "payment_webhook_events_status_idx" ON "payment_webhook_events"("status");

-- ---------------------------------------------------------------------------
-- Educacional: matrículas, progresso, avaliações, certificados
-- ---------------------------------------------------------------------------
CREATE TABLE "enrollments" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"       uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "course_id"     uuid NOT NULL REFERENCES "courses"("id") ON DELETE RESTRICT,
  "order_item_id" uuid REFERENCES "order_items"("id") ON DELETE SET NULL,
  "granted_by_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "source"        "enrollment_source" NOT NULL,
  "status"        "enrollment_status" NOT NULL DEFAULT 'ACTIVE',
  "access_type"   "access_type" NOT NULL,
  "started_at"    timestamptz NOT NULL DEFAULT now(),
  "expires_at"    timestamptz,
  "completed_at"  timestamptz,
  "cancelled_at"  timestamptz,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "enrollments_access_check" CHECK (
    ("access_type" = 'LIFETIME' AND "expires_at" IS NULL)
    OR ("access_type" = 'TEMPORARY' AND "expires_at" IS NOT NULL AND "expires_at" > "started_at")
  ),
  CONSTRAINT "enrollments_source_check" CHECK (
    ("source" = 'PAYMENT' AND "order_item_id" IS NOT NULL)
    OR ("source" = 'ADMIN' AND "granted_by_id" IS NOT NULL)
  ),
  CONSTRAINT "enrollments_id_course_id_key" UNIQUE ("id", "course_id"),
  CONSTRAINT "enrollments_id_user_id_key" UNIQUE ("id", "user_id")
);
-- Uma matrícula em aberto (ativa ou suspensa) por usuário e curso.
CREATE UNIQUE INDEX "enrollments_one_open_per_user_course_idx"
  ON "enrollments"("user_id", "course_id") WHERE "status" IN ('ACTIVE', 'SUSPENDED');
CREATE INDEX "enrollments_user_id_idx" ON "enrollments"("user_id");
CREATE INDEX "enrollments_course_id_idx" ON "enrollments"("course_id");
CREATE INDEX "enrollments_order_item_id_idx" ON "enrollments"("order_item_id");
CREATE INDEX "enrollments_granted_by_id_idx" ON "enrollments"("granted_by_id");
CREATE INDEX "enrollments_expires_at_idx" ON "enrollments"("expires_at") WHERE "expires_at" IS NOT NULL;

CREATE TABLE "lesson_progress" (
  "id"                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "enrollment_id"         uuid NOT NULL REFERENCES "enrollments"("id") ON DELETE CASCADE,
  "lesson_id"             uuid NOT NULL REFERENCES "lessons"("id") ON DELETE CASCADE,
  "started_at"            timestamptz NOT NULL DEFAULT now(),
  "completed_at"          timestamptz,
  "last_position_seconds" integer NOT NULL DEFAULT 0,
  "updated_at"            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "lesson_progress_enrollment_id_lesson_id_key" UNIQUE ("enrollment_id", "lesson_id"),
  CONSTRAINT "lesson_progress_position_check" CHECK ("last_position_seconds" >= 0),
  CONSTRAINT "lesson_progress_completed_check" CHECK ("completed_at" IS NULL OR "completed_at" >= "started_at")
);
CREATE INDEX "lesson_progress_lesson_id_idx" ON "lesson_progress"("lesson_id");

CREATE TABLE "exams" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "course_id"          uuid NOT NULL REFERENCES "courses"("id") ON DELETE CASCADE,
  "title"              text NOT NULL,
  "description"        text,
  "passing_grade"      numeric(4,2) NOT NULL DEFAULT 7.00,
  -- NULL = tentativas ilimitadas.
  "max_attempts"       integer,
  "time_limit_minutes" integer,
  "status"             "publish_status" NOT NULL DEFAULT 'DRAFT',
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "updated_at"         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "exams_passing_grade_check" CHECK ("passing_grade" BETWEEN 0 AND 10),
  CONSTRAINT "exams_max_attempts_check" CHECK ("max_attempts" IS NULL OR "max_attempts" > 0),
  CONSTRAINT "exams_time_limit_check" CHECK ("time_limit_minutes" IS NULL OR "time_limit_minutes" > 0)
);
CREATE INDEX "exams_course_id_idx" ON "exams"("course_id");

CREATE TABLE "exam_questions" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id"    uuid NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
  "statement"  text NOT NULL,
  "position"   integer NOT NULL,
  "weight"     numeric(5,2) NOT NULL DEFAULT 1,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "exam_questions_position_check" CHECK ("position" >= 1),
  CONSTRAINT "exam_questions_weight_check" CHECK ("weight" > 0),
  CONSTRAINT "exam_questions_exam_id_position_key" UNIQUE ("exam_id", "position") DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE "exam_options" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "question_id" uuid NOT NULL REFERENCES "exam_questions"("id") ON DELETE CASCADE,
  "text"        text NOT NULL,
  "is_correct"  boolean NOT NULL DEFAULT false,
  "position"    integer NOT NULL,
  CONSTRAINT "exam_options_position_check" CHECK ("position" >= 1),
  CONSTRAINT "exam_options_question_id_position_key" UNIQUE ("question_id", "position") DEFERRABLE INITIALLY DEFERRED,
  -- Permite a chave estrangeira composta de exam_answers.
  CONSTRAINT "exam_options_id_question_id_key" UNIQUE ("id", "question_id")
);
-- Questões de resposta única: no máximo uma alternativa correta.
CREATE UNIQUE INDEX "exam_options_one_correct_per_question_idx" ON "exam_options"("question_id") WHERE "is_correct";

CREATE TABLE "exam_attempts" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id"        uuid NOT NULL REFERENCES "exams"("id") ON DELETE RESTRICT,
  "enrollment_id"  uuid NOT NULL REFERENCES "enrollments"("id") ON DELETE RESTRICT,
  "attempt_number" integer NOT NULL,
  "status"         "attempt_status" NOT NULL DEFAULT 'IN_PROGRESS',
  "started_at"     timestamptz NOT NULL DEFAULT now(),
  "submitted_at"   timestamptz,
  "grade"          numeric(4,2),
  "passed"         boolean,
  CONSTRAINT "exam_attempts_number_check" CHECK ("attempt_number" >= 1),
  CONSTRAINT "exam_attempts_grade_check" CHECK ("grade" IS NULL OR "grade" BETWEEN 0 AND 10),
  CONSTRAINT "exam_attempts_submitted_check" CHECK (
    "status" <> 'SUBMITTED' OR ("submitted_at" IS NOT NULL AND "grade" IS NOT NULL AND "passed" IS NOT NULL)
  ),
  CONSTRAINT "exam_attempts_enrollment_exam_number_key" UNIQUE ("enrollment_id", "exam_id", "attempt_number"),
  CONSTRAINT "exam_attempts_id_enrollment_key" UNIQUE ("id", "enrollment_id")
);
-- Uma tentativa em andamento por matrícula e avaliação.
CREATE UNIQUE INDEX "exam_attempts_one_in_progress_idx"
  ON "exam_attempts"("enrollment_id", "exam_id") WHERE "status" = 'IN_PROGRESS';
CREATE INDEX "exam_attempts_exam_id_idx" ON "exam_attempts"("exam_id");

CREATE TABLE "exam_answers" (
  "id"          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "attempt_id"  uuid NOT NULL REFERENCES "exam_attempts"("id") ON DELETE CASCADE,
  "question_id" uuid NOT NULL REFERENCES "exam_questions"("id") ON DELETE RESTRICT,
  "option_id"   uuid,
  "is_correct"  boolean,
  "answered_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "exam_answers_attempt_id_question_id_key" UNIQUE ("attempt_id", "question_id"),
  -- A alternativa escolhida precisa pertencer à questão respondida.
  CONSTRAINT "exam_answers_option_fkey" FOREIGN KEY ("option_id", "question_id")
    REFERENCES "exam_options"("id", "question_id") ON DELETE RESTRICT
);
CREATE INDEX "exam_answers_question_id_idx" ON "exam_answers"("question_id");
CREATE INDEX "exam_answers_option_id_idx" ON "exam_answers"("option_id");

CREATE TABLE "certificates" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "code"           text NOT NULL,
  "enrollment_id"  uuid NOT NULL REFERENCES "enrollments"("id") ON DELETE RESTRICT,
  "attempt_id"     uuid REFERENCES "exam_attempts"("id") ON DELETE RESTRICT,
  "user_id"        uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "course_id"      uuid NOT NULL REFERENCES "courses"("id") ON DELETE RESTRICT,
  -- Fotografia do que foi certificado. CPF e e-mail nunca entram aqui.
  "holder_name"    text NOT NULL,
  "course_title"   text NOT NULL,
  "workload_hours" integer NOT NULL,
  "status"         "certificate_status" NOT NULL DEFAULT 'ISSUED',
  "issued_at"      timestamptz NOT NULL DEFAULT now(),
  "revoked_at"     timestamptz,
  "revoked_reason" text,
  CONSTRAINT "certificates_code_key" UNIQUE ("code"),
  CONSTRAINT "certificates_enrollment_id_key" UNIQUE ("enrollment_id"),
  CONSTRAINT "certificates_code_check" CHECK ("code" ~ '^[A-Z0-9-]{8,64}$'),
  CONSTRAINT "certificates_workload_check" CHECK ("workload_hours" > 0),
  CONSTRAINT "certificates_revoked_check" CHECK (("status" = 'REVOKED') = ("revoked_at" IS NOT NULL)),
  -- Coerência: matrícula, tentativa, curso e usuário citados são consistentes entre si.
  CONSTRAINT "certificates_attempt_enrollment_fkey" FOREIGN KEY ("attempt_id", "enrollment_id")
    REFERENCES "exam_attempts"("id", "enrollment_id") ON DELETE RESTRICT,
  CONSTRAINT "certificates_enrollment_course_fkey" FOREIGN KEY ("enrollment_id", "course_id")
    REFERENCES "enrollments"("id", "course_id") ON DELETE RESTRICT,
  CONSTRAINT "certificates_enrollment_user_fkey" FOREIGN KEY ("enrollment_id", "user_id")
    REFERENCES "enrollments"("id", "user_id") ON DELETE RESTRICT
);
CREATE INDEX "certificates_attempt_id_idx" ON "certificates"("attempt_id");
CREATE INDEX "certificates_user_id_idx" ON "certificates"("user_id");
CREATE INDEX "certificates_course_id_idx" ON "certificates"("course_id");

CREATE TABLE "certificate_events" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "certificate_id" uuid NOT NULL REFERENCES "certificates"("id") ON DELETE CASCADE,
  "type"           "certificate_event_type" NOT NULL,
  "actor_user_id"  uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "metadata"       jsonb NOT NULL DEFAULT '{}',
  "created_at"     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX "certificate_events_certificate_id_created_at_idx" ON "certificate_events"("certificate_id", "created_at");
CREATE INDEX "certificate_events_actor_user_id_idx" ON "certificate_events"("actor_user_id");

-- ---------------------------------------------------------------------------
-- Transversal: auditoria imutável
-- ---------------------------------------------------------------------------
CREATE TABLE "audit_logs" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Sem chave estrangeira de propósito: a trilha é imutável e precisa sobreviver à remoção do usuário.
  "actor_user_id" uuid,
  "action"        text NOT NULL,
  "entity_type"   text NOT NULL,
  "entity_id"     text,
  "metadata"      jsonb NOT NULL DEFAULT '{}',
  "ip_address"    inet,
  "created_at"    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX "audit_logs_actor_user_id_idx" ON "audit_logs"("actor_user_id");
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs"("entity_type", "entity_id");
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

CREATE FUNCTION "audit_logs_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs é somente de inserção' USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_logs_no_update" BEFORE UPDATE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_immutable"();
CREATE TRIGGER "audit_logs_no_delete" BEFORE DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "audit_logs_immutable"();

-- ---------------------------------------------------------------------------
-- updated_at automático
-- ---------------------------------------------------------------------------
CREATE TRIGGER "users_set_updated_at" BEFORE UPDATE ON "users" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "instructors_set_updated_at" BEFORE UPDATE ON "instructors" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "courses_set_updated_at" BEFORE UPDATE ON "courses" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "course_modules_set_updated_at" BEFORE UPDATE ON "course_modules" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "lessons_set_updated_at" BEFORE UPDATE ON "lessons" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "orders_set_updated_at" BEFORE UPDATE ON "orders" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "payments_set_updated_at" BEFORE UPDATE ON "payments" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "enrollments_set_updated_at" BEFORE UPDATE ON "enrollments" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "lesson_progress_set_updated_at" BEFORE UPDATE ON "lesson_progress" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();
CREATE TRIGGER "exams_set_updated_at" BEFORE UPDATE ON "exams" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();

-- ---------------------------------------------------------------------------
-- Dados fixos: os quatro papéis definidos no plano.
-- Permissões não são semeadas aqui: serão definidas com a autenticação (Fase 5).
-- ---------------------------------------------------------------------------
INSERT INTO "roles" ("code", "name") VALUES
  ('SUPER_ADMIN', 'Super administrador'),
  ('ADMIN', 'Administrador'),
  ('INSTRUCTOR', 'Instrutor'),
  ('STUDENT', 'Aluno');
