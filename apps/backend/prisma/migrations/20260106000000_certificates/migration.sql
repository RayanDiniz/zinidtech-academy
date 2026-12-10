-- Fase 9 — Certificados.
-- A emissão e a revogação são atômicas e acontecem aqui: as 5 condições da especificação são conferidas DENTRO da transação,
-- com a matrícula bloqueada, para que ninguém emita um certificado sem cumpri-las (nem emita dois para a mesma matrícula).
-- As funções recebem a hora (p_now) por parâmetro para serem testáveis.

-- Emite o certificado de uma matrícula do aluno no curso.
--   Condições: (1) pagamento confirmado, quando aplicável; (2) matrícula válida; (3) ao menos 80% das aulas obrigatórias
--   publicadas concluídas; (4) avaliação realizada; (5) nota igual ou superior a 7,0 (e à nota mínima da avaliação).
-- outcome: created | existing | no_course | no_access | payment_required | progress_insufficient | no_exam | exam_not_passed | code_taken
CREATE FUNCTION "certificate_issue"(p_user uuid, p_course uuid, p_code text, p_now timestamptz)
RETURNS TABLE ("outcome" text, "certificate_id" uuid) AS $$
#variable_conflict use_column
DECLARE
  c "courses"%ROWTYPE;
  e "enrollments"%ROWTYPE;
  u "users"%ROWTYPE;
  ex "exams"%ROWTYPE;
  att "exam_attempts"%ROWTYPE;
  found_id uuid;
  req_total integer;
  req_done integer;
  new_id uuid;
BEGIN
  SELECT * INTO c FROM "courses" WHERE "id" = p_course;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_course'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO u FROM "users" WHERE "id" = p_user AND "status" = 'ACTIVE';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_access'::text, NULL::uuid;
    RETURN;
  END IF;

  -- Já existe certificado do aluno neste curso (de qualquer matrícula)? Devolve o mesmo, inclusive se revogado.
  SELECT ce."id" INTO found_id FROM "certificates" ce WHERE ce."user_id" = p_user AND ce."course_id" = p_course ORDER BY ce."issued_at" DESC LIMIT 1;
  IF found_id IS NOT NULL THEN
    RETURN QUERY SELECT 'existing'::text, found_id;
    RETURN;
  END IF;

  -- Matrícula válida: ativa e dentro da validade. Bloqueada até o fim, para serializar emissões concorrentes.
  SELECT en.* INTO e FROM "enrollments" en
   WHERE en."user_id" = p_user AND en."course_id" = p_course AND en."status" = 'ACTIVE'
     AND (en."expires_at" IS NULL OR en."expires_at" > p_now)
   ORDER BY en."started_at" DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_access'::text, NULL::uuid;
    RETURN;
  END IF;

  -- Outra emissão pode ter terminado enquanto esperávamos o bloqueio.
  SELECT ce."id" INTO found_id FROM "certificates" ce WHERE ce."enrollment_id" = e."id";
  IF found_id IS NOT NULL THEN
    RETURN QUERY SELECT 'existing'::text, found_id;
    RETURN;
  END IF;

  -- (1) Pagamento confirmado, quando aplicável: matrícula que veio de pedido exige pedido PAGO.
  --     Matrícula liberada pela administração não tem pagamento.
  IF e."source" = 'PAYMENT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "order_items" oi JOIN "orders" o ON o."id" = oi."order_id"
       WHERE oi."id" = e."order_item_id" AND o."status" = 'PAID'
    ) THEN
      RETURN QUERY SELECT 'payment_required'::text, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  -- (3) Ao menos 80% das aulas obrigatórias publicadas (aritmética inteira, sem ponto flutuante).
  SELECT count(*)::integer,
         count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM "lesson_progress" p WHERE p."enrollment_id" = e."id" AND p."lesson_id" = l."id" AND p."completed_at" IS NOT NULL
         ))::integer
    INTO req_total, req_done
    FROM "lessons" l JOIN "course_modules" m ON m."id" = l."module_id"
   WHERE m."course_id" = p_course AND l."status" = 'PUBLISHED' AND l."is_required";
  IF req_total = 0 OR req_done * 100 < req_total * 80 THEN
    RETURN QUERY SELECT 'progress_insufficient'::text, NULL::uuid;
    RETURN;
  END IF;

  -- (4) e (5): avaliação realizada e aprovada. Vale a tentativa aprovada de maior nota (a mais antiga em caso de empate).
  SELECT * INTO ex FROM "exams" WHERE "course_id" = p_course AND "status" = 'PUBLISHED';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_exam'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT a.* INTO att FROM "exam_attempts" a
   WHERE a."enrollment_id" = e."id" AND a."exam_id" = ex."id" AND a."status" = 'SUBMITTED'
     AND a."passed" IS TRUE AND a."grade" >= 7.00 AND a."grade" >= ex."passing_grade"
   ORDER BY a."grade" DESC, a."submitted_at" ASC LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'exam_not_passed'::text, NULL::uuid;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO "certificates" ("code", "enrollment_id", "attempt_id", "user_id", "course_id", "holder_name", "course_title", "workload_hours", "issued_at")
    VALUES (p_code, e."id", att."id", p_user, p_course, u."name", c."title", c."workload_hours", p_now)
    RETURNING "id" INTO new_id;
  EXCEPTION WHEN unique_violation THEN
    -- Só o código pode colidir aqui (matrícula já foi conferida sob bloqueio): o chamador tenta outro código.
    RETURN QUERY SELECT 'code_taken'::text, NULL::uuid;
    RETURN;
  END;
  INSERT INTO "certificate_events" ("certificate_id", "type", "actor_user_id", "metadata", "created_at")
  VALUES (new_id, 'ISSUED', p_user, jsonb_build_object('attemptId', att."id", 'grade', att."grade"), p_now);
  RETURN QUERY SELECT 'created'::text, new_id;
END;
$$ LANGUAGE plpgsql;

-- Revoga um certificado (só por ação administrativa). Registra o evento; a trilha de auditoria é gravada pelo serviço.
-- Devolve: ok | not_found | already_revoked
CREATE FUNCTION "certificate_revoke"(p_certificate uuid, p_admin uuid, p_reason text, p_now timestamptz)
RETURNS text AS $$
DECLARE
  ce "certificates"%ROWTYPE;
BEGIN
  SELECT * INTO ce FROM "certificates" WHERE "id" = p_certificate FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF ce."status" = 'REVOKED' THEN
    RETURN 'already_revoked';
  END IF;
  UPDATE "certificates" SET "status" = 'REVOKED', "revoked_at" = p_now, "revoked_reason" = p_reason WHERE "id" = p_certificate;
  INSERT INTO "certificate_events" ("certificate_id", "type", "actor_user_id", "metadata", "created_at")
  VALUES (p_certificate, 'REVOKED', p_admin, jsonb_build_object('reason', p_reason), p_now);
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;
