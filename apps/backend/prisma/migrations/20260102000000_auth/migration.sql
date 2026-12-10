-- ZinidTech: autenticação e usuários (Fase 5).
-- Escrita à mão e validada em PostgreSQL 16 real (apps/backend/test/db/auth-*.test.ts).
-- A lógica que precisa ser atômica (rotação de refresh token, consumo de token de uso único,
-- contagem de falhas de login) vive em funções SQL, para que seja testada no banco de verdade.

CREATE TYPE "auth_token_type" AS ENUM ('EMAIL_VERIFICATION', 'PASSWORD_RESET');

-- ---------------------------------------------------------------------------
-- users: CPF protegido, bloqueio por falhas de login, consentimento (LGPD)
-- ---------------------------------------------------------------------------
-- "cpf" passa a guardar apenas o ÍNDICE CEGO (HMAC-SHA256 do CPF só com dígitos, em hexadecimal):
-- permite garantir unicidade e buscar por CPF sem guardar o número. O valor recuperável fica
-- cifrado (AES-256-GCM) em cpf_encrypted. Chaves ficam fora do banco (variáveis de ambiente).
ALTER TABLE "users" RENAME COLUMN "cpf" TO "cpf_hash";
ALTER TABLE "users" RENAME CONSTRAINT "users_cpf_key" TO "users_cpf_hash_key";

ALTER TABLE "users"
  ADD COLUMN "cpf_encrypted"           text,
  ADD COLUMN "failed_login_count"      integer NOT NULL DEFAULT 0,
  ADD COLUMN "locked_until"            timestamptz,
  ADD COLUMN "password_changed_at"     timestamptz,
  ADD COLUMN "privacy_consent_at"      timestamptz,
  ADD COLUMN "privacy_policy_version"  text,
  ADD CONSTRAINT "users_cpf_hash_format_check" CHECK ("cpf_hash" IS NULL OR "cpf_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "users_cpf_pair_check" CHECK (("cpf_hash" IS NULL) = ("cpf_encrypted" IS NULL)),
  ADD CONSTRAINT "users_failed_login_check" CHECK ("failed_login_count" >= 0);

-- ---------------------------------------------------------------------------
-- user_sessions: histórico de sessões e motivo de encerramento
-- ---------------------------------------------------------------------------
ALTER TABLE "user_sessions"
  ADD COLUMN "last_used_at"   timestamptz,
  ADD COLUMN "revoked_reason" text,
  ADD CONSTRAINT "user_sessions_revoked_reason_check" CHECK (
    "revoked_reason" IS NULL OR "revoked_reason" IN
      ('LOGOUT', 'LOGOUT_ALL', 'ROTATED', 'REUSE_DETECTED', 'PASSWORD_CHANGED', 'PASSWORD_RESET', 'ADMIN', 'USER_INACTIVE', 'SESSION_REVOKED')
  ),
  ADD CONSTRAINT "user_sessions_revoked_pair_check" CHECK (("revoked_at" IS NULL) = ("revoked_reason" IS NULL));

-- ---------------------------------------------------------------------------
-- auth_tokens: confirmação de e-mail e recuperação de senha (uso único)
-- ---------------------------------------------------------------------------
CREATE TABLE "auth_tokens" (
  "id"         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"    uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "type"       "auth_token_type" NOT NULL,
  -- Só o hash do token é guardado, nunca o token.
  "token_hash" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "expires_at" timestamptz NOT NULL,
  "used_at"    timestamptz,
  CONSTRAINT "auth_tokens_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "auth_tokens_expiry_check" CHECK ("expires_at" > "created_at")
);
CREATE INDEX "auth_tokens_user_id_type_created_at_idx" ON "auth_tokens"("user_id", "type", "created_at");
CREATE INDEX "auth_tokens_expires_at_idx" ON "auth_tokens"("expires_at");

-- ---------------------------------------------------------------------------
-- Funções atômicas
-- ---------------------------------------------------------------------------

-- Emite um token novo e invalida os anteriores ainda não usados do mesmo tipo (só o último vale).
CREATE FUNCTION "auth_issue_token"(p_user uuid, p_type "auth_token_type", p_hash text, p_expires_at timestamptz)
RETURNS uuid AS $$
DECLARE
  new_id uuid;
BEGIN
  UPDATE "auth_tokens" SET "used_at" = now()
   WHERE "user_id" = p_user AND "type" = p_type AND "used_at" IS NULL;
  INSERT INTO "auth_tokens" ("user_id", "type", "token_hash", "expires_at")
  VALUES (p_user, p_type, p_hash, p_expires_at)
  RETURNING "id" INTO new_id;
  RETURN new_id;
END;
$$ LANGUAGE plpgsql;

-- Consome um token de uso único. Devolve o usuário se (e somente se) o token existia, não foi usado
-- e não expirou; caso contrário, NULL. Duas chamadas simultâneas nunca conseguem consumir o mesmo token.
CREATE FUNCTION "auth_consume_token"(p_hash text, p_type "auth_token_type")
RETURNS uuid AS $$
DECLARE
  uid uuid;
BEGIN
  UPDATE "auth_tokens" SET "used_at" = now()
   WHERE "token_hash" = p_hash AND "type" = p_type AND "used_at" IS NULL AND "expires_at" > now()
  RETURNING "user_id" INTO uid;
  RETURN uid;
END;
$$ LANGUAGE plpgsql;

-- Rotação de refresh token com detecção de reuso.
--   rotated : o token era válido; foi revogado (ROTATED) e a nova sessão foi criada na mesma família.
--   reused  : um token JÁ ROTACIONADO foi apresentado de novo (possível roubo): TODA a família é revogada.
--   invalid : token desconhecido, expirado, revogado por outro motivo ou de usuário inativo.
-- A linha da sessão é bloqueada (FOR UPDATE): duas requisições simultâneas com o mesmo token não
-- conseguem ambas rotacionar; a segunda enxerga o token já rotacionado e cai em "reused".
CREATE FUNCTION "auth_rotate_session"(
  p_old_hash text, p_new_hash text, p_expires_at timestamptz, p_ip inet, p_user_agent text
) RETURNS TABLE ("outcome" text, "r_user_id" uuid, "r_session_id" uuid, "r_family_id" uuid) AS $$
DECLARE
  s "user_sessions"%ROWTYPE;
  u_status "user_status";
  new_id uuid;
BEGIN
  SELECT * INTO s FROM "user_sessions" WHERE "refresh_token_hash" = p_old_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  IF s."revoked_at" IS NOT NULL THEN
    IF s."revoked_reason" = 'ROTATED' THEN
      UPDATE "user_sessions" SET "revoked_at" = now(), "revoked_reason" = 'REUSE_DETECTED'
       WHERE "family_id" = s."family_id" AND "revoked_at" IS NULL;
      RETURN QUERY SELECT 'reused'::text, s."user_id", s."id", s."family_id";
    ELSE
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid;
    END IF;
    RETURN;
  END IF;

  IF s."expires_at" <= now() THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  SELECT "status" INTO u_status FROM "users" WHERE "id" = s."user_id";
  IF u_status IS DISTINCT FROM 'ACTIVE' THEN
    UPDATE "user_sessions" SET "revoked_at" = now(), "revoked_reason" = 'USER_INACTIVE'
     WHERE "family_id" = s."family_id" AND "revoked_at" IS NULL;
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO "user_sessions" ("user_id", "refresh_token_hash", "family_id", "user_agent", "ip_address", "expires_at")
  VALUES (s."user_id", p_new_hash, s."family_id", p_user_agent, p_ip, p_expires_at)
  RETURNING "id" INTO new_id;

  UPDATE "user_sessions"
     SET "revoked_at" = now(), "revoked_reason" = 'ROTATED', "last_used_at" = now(), "replaced_by_id" = new_id
   WHERE "id" = s."id";

  RETURN QUERY SELECT 'rotated'::text, s."user_id", new_id, s."family_id";
END;
$$ LANGUAGE plpgsql;

-- Revoga as sessões abertas de um usuário (opcionalmente poupando uma). Devolve quantas foram revogadas.
CREATE FUNCTION "auth_revoke_user_sessions"(p_user uuid, p_reason text, p_except uuid DEFAULT NULL)
RETURNS integer AS $$
DECLARE
  n integer;
BEGIN
  WITH r AS (
    UPDATE "user_sessions" SET "revoked_at" = now(), "revoked_reason" = p_reason
     WHERE "user_id" = p_user AND "revoked_at" IS NULL AND (p_except IS NULL OR "id" <> p_except)
    RETURNING 1
  )
  SELECT count(*)::integer INTO n FROM r;
  RETURN n;
END;
$$ LANGUAGE plpgsql;

-- Conta uma falha de login. Ao atingir p_max falhas, bloqueia a conta por p_lock_minutes e zera o contador.
-- Devolve o instante do bloqueio (se acabou de bloquear) ou NULL.
CREATE FUNCTION "auth_register_failed_login"(p_user uuid, p_max integer, p_lock_minutes integer)
RETURNS timestamptz AS $$
DECLARE
  c integer;
  lu timestamptz;
BEGIN
  UPDATE "users" SET "failed_login_count" = "failed_login_count" + 1
   WHERE "id" = p_user RETURNING "failed_login_count" INTO c;
  IF c IS NOT NULL AND c >= p_max THEN
    UPDATE "users" SET "failed_login_count" = 0, "locked_until" = now() + make_interval(mins => p_lock_minutes)
     WHERE "id" = p_user RETURNING "locked_until" INTO lu;
    RETURN lu;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
