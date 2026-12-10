-- ZinidTech: pedidos, pagamentos e matrículas (Fase 8).
-- Escrita à mão e validada em PostgreSQL 16 real (apps/backend/test/db/orders.test.ts).
-- As tabelas existem desde a migração inicial. Aqui entram: o provedor INTER, validade do pedido, dados de pagamento
-- (instruções de PIX/boleto) e as funções atômicas. Todas recebem o instante atual como parâmetro (testável).
-- Nenhum gateway está implementado: estas funções são o núcleo que um adaptador de gateway usará.

-- O projeto usa uma conta PJ do Banco Inter; ASAAS e MERCADO_PAGO ficam por compatibilidade (valores de enum não se removem).
ALTER TYPE "payment_provider" ADD VALUE IF NOT EXISTS 'INTER';

ALTER TABLE "orders" ADD COLUMN "expires_at" timestamptz;
ALTER TABLE "payments"
  ADD COLUMN "payment_data" jsonb NOT NULL DEFAULT '{}',   -- instruções ao pagador (PIX copia e cola, linha digitável...). Nunca dados de cartão.
  ADD COLUMN "expires_at"   timestamptz;
-- Um pagamento pendente por pedido.
CREATE UNIQUE INDEX "payments_one_pending_per_order_idx" ON "payments"("order_id") WHERE "status" = 'PENDING';

-- ---------------------------------------------------------------------------
-- Abre uma matrícula (uso interno). Serializa por usuário. Devolve o id, ou NULL se o curso não existe
-- ou o usuário já tem matrícula em aberto (ativa e dentro da validade, ou suspensa).
-- Matrículas ATIVAS já vencidas pela data são marcadas EXPIRED antes (nenhuma rotina faz isso), liberando a recompra.
-- p_access/p_days sobrescrevem o padrão do curso (liberação administrativa).
-- ---------------------------------------------------------------------------
CREATE FUNCTION "enrollment_open"(
  p_user uuid, p_course uuid, p_item uuid, p_admin uuid, p_source text, p_access text, p_days integer, p_now timestamptz
) RETURNS uuid AS $$
DECLARE
  c "courses"%ROWTYPE;
  eff_type "access_type";
  eff_days integer;
  new_id uuid;
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = p_user FOR UPDATE;
  SELECT * INTO c FROM "courses" WHERE "id" = p_course;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE "enrollments" SET "status" = 'EXPIRED'
   WHERE "user_id" = p_user AND "course_id" = p_course AND "status" = 'ACTIVE'
     AND "expires_at" IS NOT NULL AND "expires_at" <= p_now;
  IF EXISTS (SELECT 1 FROM "enrollments" WHERE "user_id" = p_user AND "course_id" = p_course AND "status" IN ('ACTIVE', 'SUSPENDED')) THEN
    RETURN NULL;
  END IF;
  eff_type := COALESCE(p_access::"access_type", c."access_type");
  eff_days := CASE WHEN eff_type = 'TEMPORARY' THEN COALESCE(p_days, c."access_days") END;
  IF eff_type = 'TEMPORARY' AND eff_days IS NULL THEN
    RAISE EXCEPTION 'enrollment_missing_days' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO "enrollments" ("user_id", "course_id", "order_item_id", "granted_by_id", "source", "status", "access_type", "started_at", "expires_at")
  VALUES (p_user, p_course, p_item, p_admin, p_source::"enrollment_source", 'ACTIVE', eff_type, p_now,
          CASE WHEN eff_type = 'TEMPORARY' THEN p_now + eff_days * interval '1 day' END)
  RETURNING "id" INTO new_id;
  RETURN new_id;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Encerra pedidos pendentes vencidos de um usuário (e os pagamentos pendentes deles). Devolve quantos.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "orders_expire_stale"(p_user uuid, p_now timestamptz) RETURNS integer AS $$
DECLARE
  n integer;
BEGIN
  UPDATE "payments" SET "status" = 'CANCELLED'
   WHERE "status" = 'PENDING' AND "order_id" IN (
     SELECT "id" FROM "orders" WHERE "user_id" = p_user AND "status" = 'PENDING' AND "expires_at" IS NOT NULL AND "expires_at" <= p_now);
  UPDATE "orders" SET "status" = 'EXPIRED'
   WHERE "user_id" = p_user AND "status" = 'PENDING' AND "expires_at" IS NOT NULL AND "expires_at" <= p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Cria um pedido. Títulos e preços vêm da aplicação (que calcula o preço com a função única do catálogo);
-- aqui se confere o que o banco sabe: curso publicado, sem matrícula em aberto, sem outro pedido pendente do mesmo curso.
-- outcome: 'created' | 'paid_free' (total zero: já pago e matriculado) | 'no_user' | 'invalid'
--          | 'unavailable' | 'already_enrolled' | 'pending_exists' (course_id aponta o curso; order_id o pedido existente)
-- ---------------------------------------------------------------------------
CREATE FUNCTION "order_create"(p_user uuid, p_courses uuid[], p_titles text[], p_prices integer[], p_now timestamptz, p_expires timestamptz)
RETURNS TABLE ("outcome" text, "order_id" uuid, "course_id" uuid) AS $$
#variable_conflict use_column
DECLARE
  n integer := COALESCE(cardinality(p_courses), 0);
  i integer;
  oid uuid;
  total integer := 0;
  existing uuid;
  item_id uuid;
BEGIN
  IF n = 0 OR n <> COALESCE(cardinality(p_titles), -1) OR n <> COALESCE(cardinality(p_prices), -1)
     OR (SELECT count(DISTINCT x) FROM unnest(p_courses) AS x) <> n THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  PERFORM 1 FROM "users" WHERE "id" = p_user AND "status" = 'ACTIVE' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_user'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  PERFORM "orders_expire_stale"(p_user, p_now);
  UPDATE "enrollments" SET "status" = 'EXPIRED'
   WHERE "user_id" = p_user AND "course_id" = ANY (p_courses) AND "status" = 'ACTIVE' AND "expires_at" IS NOT NULL AND "expires_at" <= p_now;

  FOR i IN 1..n LOOP
    IF p_prices[i] IS NULL OR p_prices[i] < 0 THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid, p_courses[i];
      RETURN;
    END IF;
    PERFORM 1 FROM "courses" c WHERE c."id" = p_courses[i] AND c."status" = 'PUBLISHED';
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'unavailable'::text, NULL::uuid, p_courses[i];
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM "enrollments" e WHERE e."user_id" = p_user AND e."course_id" = p_courses[i] AND e."status" IN ('ACTIVE', 'SUSPENDED')) THEN
      RETURN QUERY SELECT 'already_enrolled'::text, NULL::uuid, p_courses[i];
      RETURN;
    END IF;
    SELECT o."id" INTO existing FROM "orders" o JOIN "order_items" it ON it."order_id" = o."id"
     WHERE o."user_id" = p_user AND o."status" = 'PENDING' AND it."course_id" = p_courses[i] LIMIT 1;
    IF existing IS NOT NULL THEN
      RETURN QUERY SELECT 'pending_exists'::text, existing, p_courses[i];
      RETURN;
    END IF;
    total := total + p_prices[i];
  END LOOP;

  INSERT INTO "orders" ("user_id", "status", "total_cents", "paid_at", "expires_at")
  VALUES (p_user, CASE WHEN total = 0 THEN 'PAID'::"order_status" ELSE 'PENDING'::"order_status" END, total,
          CASE WHEN total = 0 THEN p_now END, CASE WHEN total = 0 THEN NULL ELSE p_expires END)
  RETURNING "id" INTO oid;
  FOR i IN 1..n LOOP
    INSERT INTO "order_items" ("order_id", "course_id", "title_snapshot", "unit_price_cents")
    VALUES (oid, p_courses[i], p_titles[i], p_prices[i]) RETURNING "id" INTO item_id;
    IF total = 0 THEN
      PERFORM "enrollment_open"(p_user, p_courses[i], item_id, NULL, 'PAYMENT', NULL, NULL, p_now);
    END IF;
  END LOOP;
  RETURN QUERY SELECT (CASE WHEN total = 0 THEN 'paid_free' ELSE 'created' END)::text, oid, NULL::uuid;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Registra a cobrança criada no gateway. Só o dono do pedido, só pedido pendente e não vencido, valor igual ao total.
-- outcome: 'created' | 'no_order' | 'not_payable' | 'amount_mismatch' | 'pending_exists' (payment_id = o pendente existente)
-- ---------------------------------------------------------------------------
CREATE FUNCTION "payment_register"(
  p_order uuid, p_user uuid, p_provider text, p_provider_payment_id text, p_method text, p_amount integer,
  p_data jsonb, p_expires timestamptz, p_now timestamptz
) RETURNS TABLE ("outcome" text, "payment_id" uuid) AS $$
#variable_conflict use_column
DECLARE
  o "orders"%ROWTYPE;
  existing uuid;
  new_id uuid;
BEGIN
  SELECT * INTO o FROM "orders" WHERE "id" = p_order AND "user_id" = p_user FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_order'::text, NULL::uuid;
    RETURN;
  END IF;
  IF o."status" <> 'PENDING' OR (o."expires_at" IS NOT NULL AND o."expires_at" <= p_now) THEN
    RETURN QUERY SELECT 'not_payable'::text, NULL::uuid;
    RETURN;
  END IF;
  IF p_amount <> o."total_cents" THEN
    RETURN QUERY SELECT 'amount_mismatch'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT "id" INTO existing FROM "payments" WHERE "order_id" = p_order AND "status" = 'PENDING';
  IF existing IS NOT NULL THEN
    RETURN QUERY SELECT 'pending_exists'::text, existing;
    RETURN;
  END IF;
  INSERT INTO "payments" ("order_id", "provider", "provider_payment_id", "method", "status", "amount_cents", "payment_data", "expires_at")
  VALUES (p_order, p_provider::"payment_provider", p_provider_payment_id, p_method::"payment_method", 'PENDING', p_amount, p_data, p_expires)
  RETURNING "id" INTO new_id;
  RETURN QUERY SELECT 'created'::text, new_id;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Aplica ao banco o estado que o GATEWAY informou (consulta direta, nunca o corpo do webhook).
-- p_status: CONFIRMED | FAILED | CANCELLED | REFUNDED. Idempotente.
-- outcome: 'applied' | 'unchanged' | 'unknown_payment' | 'amount_mismatch' (nada muda)
--          | 'duplicate_payment' (pedido já pago por outro pagamento) | 'order_cancelled' (pago, mas o pedido estava cancelado/reembolsado)
--          Os dois últimos registram o pagamento como confirmado e pedem revisão/reembolso manual.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "payment_apply"(p_provider text, p_provider_payment_id text, p_status text, p_amount integer, p_paid_at timestamptz, p_now timestamptz)
RETURNS text AS $$
DECLARE
  pay "payments"%ROWTYPE;
  ord "orders"%ROWTYPE;
  it record;
BEGIN
  SELECT * INTO pay FROM "payments" WHERE "provider" = p_provider::"payment_provider" AND "provider_payment_id" = p_provider_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'unknown_payment';
  END IF;
  SELECT * INTO ord FROM "orders" WHERE "id" = pay."order_id" FOR UPDATE;

  IF p_status = 'CONFIRMED' THEN
    IF pay."status" IN ('CONFIRMED', 'REFUNDED') THEN
      RETURN 'unchanged';
    END IF;
    IF p_amount IS DISTINCT FROM pay."amount_cents" THEN
      RETURN 'amount_mismatch';
    END IF;
    UPDATE "payments" SET "status" = 'CONFIRMED', "paid_at" = COALESCE(p_paid_at, p_now) WHERE "id" = pay."id";
    IF ord."status" = 'PAID' THEN
      RETURN 'duplicate_payment';
    ELSIF ord."status" IN ('CANCELLED', 'REFUNDED') THEN
      RETURN 'order_cancelled';
    END IF;
    UPDATE "orders" SET "status" = 'PAID', "paid_at" = COALESCE(p_paid_at, p_now), "expires_at" = NULL WHERE "id" = ord."id";
    FOR it IN SELECT "id", "course_id" FROM "order_items" WHERE "order_id" = ord."id" ORDER BY "id" LOOP
      PERFORM "enrollment_open"(ord."user_id", it."course_id", it."id", NULL, 'PAYMENT', NULL, NULL, p_now);
    END LOOP;
    RETURN 'applied';

  ELSIF p_status IN ('FAILED', 'CANCELLED') THEN
    IF pay."status" <> 'PENDING' THEN
      RETURN 'unchanged';
    END IF;
    UPDATE "payments" SET "status" = p_status::"payment_status" WHERE "id" = pay."id";
    RETURN 'applied';

  ELSIF p_status = 'REFUNDED' THEN
    IF pay."status" <> 'CONFIRMED' THEN
      RETURN 'unchanged';
    END IF;
    UPDATE "payments" SET "status" = 'REFUNDED' WHERE "id" = pay."id";
    IF ord."status" = 'PAID' THEN
      UPDATE "orders" SET "status" = 'REFUNDED' WHERE "id" = ord."id";
      UPDATE "enrollments" SET "status" = 'CANCELLED', "cancelled_at" = p_now
       WHERE "order_item_id" IN (SELECT "id" FROM "order_items" WHERE "order_id" = ord."id") AND "status" IN ('ACTIVE', 'SUSPENDED');
    END IF;
    RETURN 'applied';
  END IF;
  RAISE EXCEPTION 'payment_invalid_status' USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;

-- Cancela um pedido pendente (e seus pagamentos pendentes). p_user nulo = administração.
-- 'ok' | 'not_found' | 'not_pending'
CREATE FUNCTION "order_cancel"(p_order uuid, p_user uuid, p_now timestamptz) RETURNS text AS $$
DECLARE
  o "orders"%ROWTYPE;
BEGIN
  SELECT * INTO o FROM "orders" WHERE "id" = p_order AND (p_user IS NULL OR "user_id" = p_user) FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF o."status" <> 'PENDING' THEN
    RETURN 'not_pending';
  END IF;
  UPDATE "payments" SET "status" = 'CANCELLED' WHERE "order_id" = p_order AND "status" = 'PENDING';
  UPDATE "orders" SET "status" = 'CANCELLED', "cancelled_at" = p_now, "expires_at" = NULL WHERE "id" = p_order;
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;

-- Reembolso de um pedido pago (depois que o gateway já devolveu o dinheiro): pagamentos viram REFUNDED e as matrículas
-- do pedido são canceladas. 'ok' | 'not_found' | 'not_paid'
CREATE FUNCTION "order_refund"(p_order uuid, p_now timestamptz) RETURNS text AS $$
DECLARE
  o "orders"%ROWTYPE;
BEGIN
  SELECT * INTO o FROM "orders" WHERE "id" = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF o."status" <> 'PAID' THEN
    RETURN 'not_paid';
  END IF;
  UPDATE "payments" SET "status" = 'REFUNDED' WHERE "order_id" = p_order AND "status" = 'CONFIRMED';
  UPDATE "orders" SET "status" = 'REFUNDED' WHERE "id" = p_order;
  UPDATE "enrollments" SET "status" = 'CANCELLED', "cancelled_at" = p_now
   WHERE "order_item_id" IN (SELECT "id" FROM "order_items" WHERE "order_id" = p_order) AND "status" IN ('ACTIVE', 'SUSPENDED');
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Eventos de webhook (idempotência por provedor + id do evento).
-- webhook_record: 'new' | 'done' (já processado ou ignorado) | 'retry' (recebido antes mas não concluído)
-- Só eventos com assinatura válida chegam aqui (os inválidos são recusados sem gravar).
-- ---------------------------------------------------------------------------
CREATE FUNCTION "webhook_record"(p_provider text, p_event_id text, p_type text, p_payload jsonb) RETURNS text AS $$
DECLARE
  s "webhook_status";
BEGIN
  INSERT INTO "payment_webhook_events" ("provider", "provider_event_id", "event_type", "payload", "signature_valid")
  VALUES (p_provider::"payment_provider", p_event_id, p_type, p_payload, true)
  ON CONFLICT ("provider", "provider_event_id") DO NOTHING;
  IF FOUND THEN
    RETURN 'new';
  END IF;
  SELECT "status" INTO s FROM "payment_webhook_events" WHERE "provider" = p_provider::"payment_provider" AND "provider_event_id" = p_event_id;
  RETURN CASE WHEN s IN ('PROCESSED', 'IGNORED') THEN 'done' ELSE 'retry' END;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "webhook_finish"(p_provider text, p_event_id text, p_status text, p_error text, p_provider_payment_id text, p_now timestamptz)
RETURNS void AS $$
BEGIN
  UPDATE "payment_webhook_events" e
     SET "status" = p_status::"webhook_status", "error_message" = p_error, "processed_at" = p_now,
         "payment_id" = (SELECT p."id" FROM "payments" p WHERE p."provider" = p_provider::"payment_provider" AND p."provider_payment_id" = p_provider_payment_id)
   WHERE e."provider" = p_provider::"payment_provider" AND e."provider_event_id" = p_event_id;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Liberação administrativa de matrícula (a auditoria é gravada pela aplicação).
-- outcome: 'created' | 'no_user' | 'no_course' | 'already_enrolled'
-- ---------------------------------------------------------------------------
CREATE FUNCTION "enrollment_admin_grant"(p_user uuid, p_course uuid, p_admin uuid, p_access text, p_days integer, p_now timestamptz)
RETURNS TABLE ("outcome" text, "enrollment_id" uuid) AS $$
#variable_conflict use_column
DECLARE
  new_id uuid;
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = p_user AND "status" <> 'DELETED' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_user'::text, NULL::uuid;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "courses" WHERE "id" = p_course) THEN
    RETURN QUERY SELECT 'no_course'::text, NULL::uuid;
    RETURN;
  END IF;
  new_id := "enrollment_open"(p_user, p_course, NULL, p_admin, 'ADMIN', p_access, p_days, p_now);
  IF new_id IS NULL THEN
    RETURN QUERY SELECT 'already_enrolled'::text, NULL::uuid;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'created'::text, new_id;
END;
$$ LANGUAGE plpgsql;

-- Suspende, reativa ou cancela uma matrícula. Cancelada e vencida são definitivas (para voltar, libera-se outra).
-- ACTIVE -> SUSPENDED | CANCELLED; SUSPENDED -> ACTIVE | CANCELLED.
-- 'ok' | 'not_found' | 'invalid_transition'
CREATE FUNCTION "enrollment_set_status"(p_enrollment uuid, p_status text, p_now timestamptz) RETURNS text AS $$
DECLARE
  e "enrollments"%ROWTYPE;
BEGIN
  SELECT * INTO e FROM "enrollments" WHERE "id" = p_enrollment FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF NOT ((e."status" = 'ACTIVE' AND p_status IN ('SUSPENDED', 'CANCELLED')) OR (e."status" = 'SUSPENDED' AND p_status IN ('ACTIVE', 'CANCELLED'))) THEN
    RETURN 'invalid_transition';
  END IF;
  UPDATE "enrollments" SET "status" = p_status::"enrollment_status", "cancelled_at" = CASE WHEN p_status = 'CANCELLED' THEN p_now ELSE "cancelled_at" END
   WHERE "id" = p_enrollment;
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;
