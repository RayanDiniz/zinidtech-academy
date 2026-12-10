-- ZinidTech: avaliações (Fase 7).
-- Escrita à mão e validada em PostgreSQL 16 real (apps/backend/test/db/exams.test.ts).
-- As tabelas existem desde a migração inicial; aqui entram a trava de conteúdo, uma prova por curso
-- e as funções atômicas (salvar questão, publicar, iniciar tentativa, salvar resposta, corrigir).
-- Todas as funções recebem o instante atual como parâmetro, para que o prazo da prova seja testável.

-- Uma avaliação por curso.
CREATE UNIQUE INDEX "exams_course_id_key" ON "exams"("course_id");
DROP INDEX "exams_course_id_idx"; -- redundante com o índice único

-- ---------------------------------------------------------------------------
-- Trava: depois da primeira tentativa, questões e alternativas não mudam.
-- Mudar o gabarito ou o enunciado distorceria notas já dadas e o embaralhamento já servido.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_content_lock"() RETURNS trigger AS $$
DECLARE
  target_exam uuid;
BEGIN
  IF TG_TABLE_NAME = 'exam_questions' THEN
    target_exam := COALESCE(NEW."exam_id", OLD."exam_id");
  ELSE
    SELECT q."exam_id" INTO target_exam FROM "exam_questions" q WHERE q."id" = COALESCE(NEW."question_id", OLD."question_id");
  END IF;
  -- Sem pai (apagado em cascata junto com a prova, que só pode ser apagada sem tentativas): nada a travar.
  IF target_exam IS NOT NULL AND EXISTS (SELECT 1 FROM "exam_attempts" WHERE "exam_id" = target_exam) THEN
    RAISE EXCEPTION 'exam_locked' USING ERRCODE = 'P0001';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "exam_questions_lock" BEFORE INSERT OR UPDATE OR DELETE ON "exam_questions"
  FOR EACH ROW EXECUTE FUNCTION "exam_content_lock"();
CREATE TRIGGER "exam_options_lock" BEFORE INSERT OR UPDATE OR DELETE ON "exam_options"
  FOR EACH ROW EXECUTE FUNCTION "exam_content_lock"();

-- ---------------------------------------------------------------------------
-- Cria (p_question nulo) ou substitui uma questão com as suas alternativas.
-- p_options: jsonb [{"text": "...", "isCorrect": true|false}, ...] na ordem de exibição (2 a 6, exatamente uma correta).
-- Devolve o id da questão, ou NULL se a prova (ou a questão dentro da prova) não existe.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_save_question"(p_exam uuid, p_question uuid, p_statement text, p_weight numeric, p_options jsonb)
RETURNS uuid AS $$
DECLARE
  qid uuid;
  n integer;
  correct integer;
BEGIN
  PERFORM 1 FROM "exams" WHERE "id" = p_exam FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  n := jsonb_array_length(p_options);
  SELECT count(*) INTO correct FROM jsonb_array_elements(p_options) o WHERE (o ->> 'isCorrect')::boolean;
  IF n < 2 OR n > 6 OR correct <> 1 THEN
    RAISE EXCEPTION 'exam_invalid_options' USING ERRCODE = 'P0001';
  END IF;

  IF p_question IS NULL THEN
    INSERT INTO "exam_questions" ("exam_id", "statement", "weight", "position")
    VALUES (p_exam, p_statement, p_weight,
            COALESCE((SELECT max("position") FROM "exam_questions" WHERE "exam_id" = p_exam), 0) + 1)
    RETURNING "id" INTO qid;
  ELSE
    UPDATE "exam_questions" SET "statement" = p_statement, "weight" = p_weight
     WHERE "id" = p_question AND "exam_id" = p_exam
    RETURNING "id" INTO qid;
    IF qid IS NULL THEN
      RETURN NULL;
    END IF;
    DELETE FROM "exam_options" WHERE "question_id" = qid;
  END IF;

  INSERT INTO "exam_options" ("question_id", "text", "is_correct", "position")
  SELECT qid, o.value ->> 'text', (o.value ->> 'isCorrect')::boolean, o.ordinality::integer
    FROM jsonb_array_elements(p_options) WITH ORDINALITY AS o(value, ordinality);
  RETURN qid;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Publica ou volta a rascunho. Para publicar: ao menos 1 questão, e cada uma com 2 a 6 alternativas e exatamente 1 correta.
-- Devolve 'ok', 'not_found' ou 'incomplete'.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_set_status"(p_exam uuid, p_status "publish_status") RETURNS text AS $$
BEGIN
  PERFORM 1 FROM "exams" WHERE "id" = p_exam FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF p_status = 'PUBLISHED' THEN
    IF NOT EXISTS (SELECT 1 FROM "exam_questions" WHERE "exam_id" = p_exam)
       OR EXISTS (
         SELECT 1 FROM "exam_questions" q
          WHERE q."exam_id" = p_exam
            AND (SELECT count(*) FROM "exam_options" o WHERE o."question_id" = q."id") NOT BETWEEN 2 AND 6
       )
       OR EXISTS (
         SELECT 1 FROM "exam_questions" q
          WHERE q."exam_id" = p_exam
            AND (SELECT count(*) FROM "exam_options" o WHERE o."question_id" = q."id" AND o."is_correct") <> 1
       ) THEN
      RETURN 'incomplete';
    END IF;
  END IF;
  UPDATE "exams" SET "status" = p_status WHERE "id" = p_exam;
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Corrige uma tentativa em andamento (uso interno das funções abaixo).
-- Nota = 10 × (soma dos pesos das questões certas) ÷ (soma dos pesos de todas), arredondada a 2 casas.
-- Questão sem resposta conta como errada. Aprovado quando a nota arredondada >= nota mínima da prova.
-- Passou do prazo: fica EXPIRED (corrigida com o que foi salvo antes do prazo); senão SUBMITTED.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_finalize"(p_attempt uuid, p_now timestamptz) RETURNS void AS $$
DECLARE
  a "exam_attempts"%ROWTYPE;
  ex "exams"%ROWTYPE;
  deadline timestamptz;
  total numeric;
  earned numeric;
  g numeric;
  expired boolean;
BEGIN
  SELECT * INTO a FROM "exam_attempts" WHERE "id" = p_attempt;
  SELECT * INTO ex FROM "exams" WHERE "id" = a."exam_id";
  deadline := CASE WHEN ex."time_limit_minutes" IS NULL THEN NULL ELSE a."started_at" + ex."time_limit_minutes" * interval '1 minute' END;
  expired := deadline IS NOT NULL AND p_now > deadline;

  UPDATE "exam_answers" an
     SET "is_correct" = COALESCE((SELECT o."is_correct" FROM "exam_options" o WHERE o."id" = an."option_id"), false)
   WHERE an."attempt_id" = p_attempt;

  SELECT COALESCE(sum(q."weight"), 0) INTO total FROM "exam_questions" q WHERE q."exam_id" = a."exam_id";
  SELECT COALESCE(sum(q."weight"), 0) INTO earned
    FROM "exam_questions" q JOIN "exam_answers" an ON an."question_id" = q."id" AND an."attempt_id" = p_attempt
   WHERE an."is_correct";
  g := CASE WHEN total = 0 THEN 0 ELSE round(10 * earned / total, 2) END;

  UPDATE "exam_attempts"
     SET "status" = CASE WHEN expired THEN 'EXPIRED'::"attempt_status" ELSE 'SUBMITTED'::"attempt_status" END,
         "submitted_at" = CASE WHEN expired THEN deadline ELSE p_now END,
         "grade" = g,
         "passed" = g >= ex."passing_grade"
   WHERE "id" = p_attempt;
END;
$$ LANGUAGE plpgsql;

-- Encerra (e corrige) as tentativas em andamento cuja hora acabou.
CREATE FUNCTION "exam_close_expired"(p_enrollment uuid, p_exam uuid, p_now timestamptz) RETURNS integer AS $$
DECLARE
  r record;
  closed integer := 0;
BEGIN
  FOR r IN
    SELECT a."id" FROM "exam_attempts" a JOIN "exams" ex ON ex."id" = a."exam_id"
     WHERE a."enrollment_id" = p_enrollment AND a."exam_id" = p_exam AND a."status" = 'IN_PROGRESS'
       AND ex."time_limit_minutes" IS NOT NULL
       AND p_now > a."started_at" + ex."time_limit_minutes" * interval '1 minute'
     FOR UPDATE OF a
  LOOP
    PERFORM "exam_finalize"(r."id", p_now);
    closed := closed + 1;
  END LOOP;
  RETURN closed;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Inicia (ou retoma) uma tentativa. Serializa por matrícula (trava a linha da matrícula).
-- outcome: 'created' | 'resumed' | 'no_access' | 'unavailable' (prova inexistente, não publicada ou de outro curso)
--          | 'no_attempts_left'
-- A regra dos 80% é conferida pela aplicação (mesma função do progresso), não aqui.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_start_attempt"(p_enrollment uuid, p_user uuid, p_exam uuid, p_now timestamptz)
RETURNS TABLE ("outcome" text, "attempt_id" uuid) AS $$
DECLARE
  e "enrollments"%ROWTYPE;
  ex "exams"%ROWTYPE;
  existing uuid;
  used integer;
  new_id uuid;
BEGIN
  SELECT * INTO e FROM "enrollments" WHERE "id" = p_enrollment AND "user_id" = p_user FOR UPDATE;
  IF NOT FOUND OR e."status" <> 'ACTIVE' OR (e."expires_at" IS NOT NULL AND e."expires_at" <= p_now) THEN
    RETURN QUERY SELECT 'no_access'::text, NULL::uuid;
    RETURN;
  END IF;
  SELECT * INTO ex FROM "exams" WHERE "id" = p_exam AND "course_id" = e."course_id" AND "status" = 'PUBLISHED';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unavailable'::text, NULL::uuid;
    RETURN;
  END IF;

  PERFORM "exam_close_expired"(p_enrollment, p_exam, p_now);

  SELECT a."id" INTO existing FROM "exam_attempts" a
   WHERE a."enrollment_id" = p_enrollment AND a."exam_id" = p_exam AND a."status" = 'IN_PROGRESS';
  IF existing IS NOT NULL THEN
    RETURN QUERY SELECT 'resumed'::text, existing;
    RETURN;
  END IF;

  SELECT count(*)::integer INTO used FROM "exam_attempts" a WHERE a."enrollment_id" = p_enrollment AND a."exam_id" = p_exam;
  IF ex."max_attempts" IS NOT NULL AND used >= ex."max_attempts" THEN
    RETURN QUERY SELECT 'no_attempts_left'::text, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO "exam_attempts" ("exam_id", "enrollment_id", "attempt_number", "started_at")
  VALUES (p_exam, p_enrollment,
          COALESCE((SELECT max(a."attempt_number") FROM "exam_attempts" a WHERE a."enrollment_id" = p_enrollment AND a."exam_id" = p_exam), 0) + 1,
          p_now)
  RETURNING "id" INTO new_id;
  RETURN QUERY SELECT 'created'::text, new_id;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Salva (ou troca) a resposta de uma questão. Só o dono, só em andamento, só antes do prazo.
-- 'ok' | 'not_found' | 'no_access' | 'closed' (já enviada/encerrada) | 'expired' | 'invalid' (questão ou alternativa não pertence à prova)
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_save_answer"(p_attempt uuid, p_user uuid, p_question uuid, p_option uuid, p_now timestamptz)
RETURNS text AS $$
DECLARE
  a "exam_attempts"%ROWTYPE;
  e "enrollments"%ROWTYPE;
  ex "exams"%ROWTYPE;
BEGIN
  SELECT at.* INTO a FROM "exam_attempts" at JOIN "enrollments" en ON en."id" = at."enrollment_id"
   WHERE at."id" = p_attempt AND en."user_id" = p_user FOR UPDATE OF at;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF a."status" <> 'IN_PROGRESS' THEN
    RETURN 'closed';
  END IF;
  SELECT * INTO ex FROM "exams" WHERE "id" = a."exam_id";
  IF ex."time_limit_minutes" IS NOT NULL AND p_now > a."started_at" + ex."time_limit_minutes" * interval '1 minute' THEN
    RETURN 'expired';
  END IF;
  SELECT * INTO e FROM "enrollments" WHERE "id" = a."enrollment_id";
  IF e."status" <> 'ACTIVE' OR (e."expires_at" IS NOT NULL AND e."expires_at" <= p_now) THEN
    RETURN 'no_access';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "exam_questions" q WHERE q."id" = p_question AND q."exam_id" = a."exam_id")
     OR NOT EXISTS (SELECT 1 FROM "exam_options" o WHERE o."id" = p_option AND o."question_id" = p_question) THEN
    RETURN 'invalid';
  END IF;

  INSERT INTO "exam_answers" ("attempt_id", "question_id", "option_id", "answered_at")
  VALUES (p_attempt, p_question, p_option, p_now)
  ON CONFLICT ("attempt_id", "question_id") DO UPDATE
     SET "option_id" = EXCLUDED."option_id", "answered_at" = EXCLUDED."answered_at", "is_correct" = NULL;
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Envia e corrige. Idempotente: tentativa já encerrada devolve 'already' sem corrigir de novo.
-- 'ok' | 'already' | 'not_found' | 'no_access'
-- ---------------------------------------------------------------------------
CREATE FUNCTION "exam_submit"(p_attempt uuid, p_user uuid, p_now timestamptz) RETURNS text AS $$
DECLARE
  a "exam_attempts"%ROWTYPE;
  e "enrollments"%ROWTYPE;
BEGIN
  SELECT at.* INTO a FROM "exam_attempts" at JOIN "enrollments" en ON en."id" = at."enrollment_id"
   WHERE at."id" = p_attempt AND en."user_id" = p_user FOR UPDATE OF at;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF a."status" <> 'IN_PROGRESS' THEN
    RETURN 'already';
  END IF;
  SELECT * INTO e FROM "enrollments" WHERE "id" = a."enrollment_id";
  IF e."status" <> 'ACTIVE' OR (e."expires_at" IS NOT NULL AND e."expires_at" <= p_now) THEN
    RETURN 'no_access';
  END IF;
  PERFORM "exam_finalize"(p_attempt, p_now);
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;
