-- Suporte ao aluno (separação do repositório da Academy).
-- Canal próprio da Academy: o aluno logado abre um chamado (assunto + mensagem) e a equipe responde pelo painel.
-- Não tem relação com o formulário de contato do site institucional, que fica em outro sistema, com outro banco.

CREATE TYPE "support_category" AS ENUM ('PRE_SALE', 'PAYMENT_ACCESS', 'CERTIFICATE', 'PRIVACY', 'OTHER');
CREATE TYPE "support_status" AS ENUM ('OPEN', 'ANSWERED', 'CLOSED');

CREATE TABLE "support_tickets" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id"         uuid NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "category"        "support_category" NOT NULL,
  "subject"         text NOT NULL,
  -- OPEN: aguardando a equipe. ANSWERED: a equipe respondeu. CLOSED: encerrado.
  "status"          "support_status" NOT NULL DEFAULT 'OPEN',
  "created_at"      timestamptz NOT NULL DEFAULT now(),
  "updated_at"      timestamptz NOT NULL DEFAULT now(),
  "last_message_at" timestamptz NOT NULL DEFAULT now(),
  "closed_at"       timestamptz,
  CONSTRAINT "support_tickets_subject_check" CHECK (char_length("subject") BETWEEN 3 AND 120),
  CONSTRAINT "support_tickets_closed_check" CHECK (("status" = 'CLOSED') = ("closed_at" IS NOT NULL))
);
CREATE INDEX "support_tickets_user_id_last_message_at_idx" ON "support_tickets"("user_id", "last_message_at" DESC);
CREATE INDEX "support_tickets_status_last_message_at_idx" ON "support_tickets"("status", "last_message_at" DESC);

CREATE TABLE "support_messages" (
  "id"             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "ticket_id"      uuid NOT NULL REFERENCES "support_tickets"("id") ON DELETE CASCADE,
  -- Quem escreveu. Fica nulo se a conta de quem respondeu for removida; "from_staff" continua dizendo de que lado veio.
  "author_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "from_staff"     boolean NOT NULL,
  "body"           text NOT NULL,
  "created_at"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "support_messages_body_check" CHECK (char_length("body") BETWEEN 2 AND 4000)
);
CREATE INDEX "support_messages_ticket_id_created_at_idx" ON "support_messages"("ticket_id", "created_at");
CREATE INDEX "support_messages_author_user_id_idx" ON "support_messages"("author_user_id");

CREATE TRIGGER "support_tickets_set_updated_at" BEFORE UPDATE ON "support_tickets" FOR EACH ROW EXECUTE FUNCTION "set_updated_at"();

-- Abre um chamado com a primeira mensagem, atomicamente.
-- O aluno é bloqueado durante a conta de chamados em aberto, para que dois envios simultâneos não passem do limite.
-- outcome: created | no_user | too_many_open
CREATE FUNCTION "support_open_ticket"(p_user uuid, p_category "support_category", p_subject text, p_body text, p_max_open integer, p_now timestamptz)
RETURNS TABLE ("outcome" text, "ticket_id" uuid) AS $$
#variable_conflict use_column
DECLARE
  new_id uuid;
  open_count integer;
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = p_user AND "status" = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_user'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT count(*) INTO open_count FROM "support_tickets" t WHERE t."user_id" = p_user AND t."status" <> 'CLOSED';
  IF open_count >= p_max_open THEN
    RETURN QUERY SELECT 'too_many_open'::text, NULL::uuid;
    RETURN;
  END IF;
  INSERT INTO "support_tickets" ("user_id", "category", "subject", "status", "created_at", "updated_at", "last_message_at")
  VALUES (p_user, p_category, p_subject, 'OPEN', p_now, p_now, p_now) RETURNING "id" INTO new_id;
  INSERT INTO "support_messages" ("ticket_id", "author_user_id", "from_staff", "body", "created_at")
  VALUES (new_id, p_user, false, p_body, p_now);
  RETURN QUERY SELECT 'created'::text, new_id;
END;
$$ LANGUAGE plpgsql;

-- Acrescenta uma mensagem e ajusta o status na mesma transação.
--   Resposta da equipe: OPEN/ANSWERED -> ANSWERED. Mensagem do aluno: ANSWERED/OPEN -> OPEN.
--   Chamado encerrado não recebe mensagem (a equipe reabre antes). O aluno só escreve no próprio chamado.
-- outcome: ok | not_found | closed
CREATE FUNCTION "support_add_message"(p_ticket uuid, p_author uuid, p_staff boolean, p_body text, p_now timestamptz)
RETURNS text AS $$
DECLARE
  t "support_tickets"%ROWTYPE;
BEGIN
  SELECT * INTO t FROM "support_tickets" WHERE "id" = p_ticket FOR UPDATE;
  IF NOT FOUND OR (NOT p_staff AND t."user_id" <> p_author) THEN
    RETURN 'not_found';
  END IF;
  IF t."status" = 'CLOSED' THEN
    RETURN 'closed';
  END IF;
  INSERT INTO "support_messages" ("ticket_id", "author_user_id", "from_staff", "body", "created_at")
  VALUES (p_ticket, p_author, p_staff, p_body, p_now);
  UPDATE "support_tickets"
     SET "status" = CASE WHEN p_staff THEN 'ANSWERED'::"support_status" ELSE 'OPEN'::"support_status" END,
         "last_message_at" = p_now
   WHERE "id" = p_ticket;
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;
