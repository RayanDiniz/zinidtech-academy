-- ZinidTech: cursos, módulos, aulas e progresso (Fase 6).
-- Escrita à mão e validada em PostgreSQL 16 real (apps/backend/test/db/catalog.test.ts).
-- A lógica que precisa ser atômica (posição de módulos/aulas, reordenação, registro de progresso)
-- vive em funções SQL, para ser testada no banco de verdade, inclusive com conexões concorrentes.

-- ---------------------------------------------------------------------------
-- Categorias iniciais (lista da especificação). Nomes e ordem vêm do briefing; slugs derivados dos nomes.
-- ---------------------------------------------------------------------------
INSERT INTO "categories" ("slug", "name", "sort_order") VALUES
  ('redes-de-computadores',   'Redes de computadores',   1),
  ('programacao',             'Programação',             2),
  ('desenvolvimento-web',     'Desenvolvimento web',     3),
  ('seguranca-da-informacao', 'Segurança da informação', 4),
  ('telecomunicacoes',        'Telecomunicações',        5),
  ('infraestrutura-de-ti',    'Infraestrutura de TI',    6),
  ('sistemas-operacionais',   'Sistemas operacionais',   7);

-- ---------------------------------------------------------------------------
-- courses: promoção com janela de validade (preço promocional sempre menor que o preço cheio)
-- ---------------------------------------------------------------------------
ALTER TABLE "courses"
  ADD COLUMN "promo_price_cents" integer,
  ADD COLUMN "promo_starts_at"   timestamptz,
  ADD COLUMN "promo_ends_at"     timestamptz,
  ADD CONSTRAINT "courses_promo_check" CHECK (
    ("promo_price_cents" IS NULL AND "promo_starts_at" IS NULL AND "promo_ends_at" IS NULL)
    OR (
      "promo_price_cents" IS NOT NULL
      AND "promo_price_cents" >= 0
      AND "promo_price_cents" < "price_cents"
      AND ("promo_starts_at" IS NULL OR "promo_ends_at" IS NULL OR "promo_ends_at" > "promo_starts_at")
    )
  );

-- ---------------------------------------------------------------------------
-- lessons: conteúdo obrigatório (regra dos 80%) e conteúdo mínimo para publicar
-- ---------------------------------------------------------------------------
ALTER TABLE "lessons"
  ADD COLUMN "is_required" boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT "lessons_published_content_check" CHECK (
    "status" <> 'PUBLISHED'
    OR ("type" = 'VIDEO' AND "video_ref" IS NOT NULL AND length(btrim("video_ref")) > 0)
    OR ("type" = 'TEXT'  AND "content"   IS NOT NULL AND length(btrim("content"))   > 0)
    OR "type" = 'FILE'
  );

-- Aula com progresso de alunos não pode ser apagada (o CASCADE destruiria o histórico).
-- Despublicar é o caminho. Vale também para a exclusão em cascata de módulos.
CREATE FUNCTION "lessons_block_delete_with_progress"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "lesson_progress" WHERE "lesson_id" = OLD."id") THEN
    RAISE EXCEPTION 'lesson_has_progress' USING ERRCODE = 'P0001';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "lessons_block_delete_with_progress"
  BEFORE DELETE ON "lessons"
  FOR EACH ROW EXECUTE FUNCTION "lessons_block_delete_with_progress"();

-- ---------------------------------------------------------------------------
-- Criação com posição atômica: bloqueia o pai, calcula max+1, insere.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "catalog_add_module"(p_course uuid, p_title text, p_description text) RETURNS uuid AS $$
DECLARE
  new_id uuid;
BEGIN
  PERFORM 1 FROM "courses" WHERE "id" = p_course FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO "course_modules" ("course_id", "title", "description", "position")
  VALUES (p_course, p_title, p_description,
          COALESCE((SELECT max("position") FROM "course_modules" WHERE "course_id" = p_course), 0) + 1)
  RETURNING "id" INTO new_id;
  RETURN new_id;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "catalog_add_lesson"(
  p_module uuid, p_title text, p_description text, p_type "lesson_type", p_video_ref text, p_content text,
  p_duration integer, p_free_preview boolean, p_required boolean
) RETURNS uuid AS $$
DECLARE
  new_id uuid;
BEGIN
  PERFORM 1 FROM "course_modules" WHERE "id" = p_module FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  INSERT INTO "lessons" ("module_id", "title", "description", "type", "video_ref", "content", "duration_seconds",
                         "is_free_preview", "is_required", "position")
  VALUES (p_module, p_title, p_description, p_type, p_video_ref, p_content, p_duration, p_free_preview, p_required,
          COALESCE((SELECT max("position") FROM "lessons" WHERE "module_id" = p_module), 0) + 1)
  RETURNING "id" INTO new_id;
  RETURN new_id;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Reordenação: a lista deve conter exatamente os itens existentes, sem repetir nem faltar.
-- A restrição de posição única é adiada (DEFERRABLE), então trocar posições numa só instrução é seguro.
-- Devolve false se o pai não existe; erro 'catalog_reorder_mismatch' se a lista não confere.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "catalog_reorder_modules"(p_course uuid, p_ids uuid[]) RETURNS boolean AS $$
BEGIN
  PERFORM 1 FROM "courses" WHERE "id" = p_course FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF (SELECT COALESCE(array_agg("id" ORDER BY "id"), '{}') FROM "course_modules" WHERE "course_id" = p_course)
     IS DISTINCT FROM (SELECT COALESCE(array_agg(x ORDER BY x), '{}') FROM unnest(p_ids) AS x) THEN
    RAISE EXCEPTION 'catalog_reorder_mismatch' USING ERRCODE = 'P0001';
  END IF;
  UPDATE "course_modules" m SET "position" = o.ord, "updated_at" = now()
    FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
   WHERE m."id" = o.id AND m."course_id" = p_course;
  RETURN true;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "catalog_reorder_lessons"(p_module uuid, p_ids uuid[]) RETURNS boolean AS $$
BEGIN
  PERFORM 1 FROM "course_modules" WHERE "id" = p_module FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF (SELECT COALESCE(array_agg("id" ORDER BY "id"), '{}') FROM "lessons" WHERE "module_id" = p_module)
     IS DISTINCT FROM (SELECT COALESCE(array_agg(x ORDER BY x), '{}') FROM unnest(p_ids) AS x) THEN
    RAISE EXCEPTION 'catalog_reorder_mismatch' USING ERRCODE = 'P0001';
  END IF;
  UPDATE "lessons" l SET "position" = o.ord, "updated_at" = now()
    FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
   WHERE l."id" = o.id AND l."module_id" = p_module;
  RETURN true;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Progresso: um único comando atômico que confere acesso e grava.
--   p_position: posição do vídeo em segundos (NULL = não altera)
--   p_complete: true = conclui (mantém a data da primeira conclusão); false = reabre; NULL = não altera
-- Resultado: ok | no_access | no_lesson
--   no_access: matrícula inexistente, de outro usuário, não ACTIVE ou expirada
--   no_lesson: aula inexistente, não publicada ou de outro curso
-- ---------------------------------------------------------------------------
CREATE FUNCTION "progress_record"(p_enrollment uuid, p_user uuid, p_lesson uuid, p_position integer, p_complete boolean)
RETURNS text AS $$
DECLARE
  e "enrollments"%ROWTYPE;
  ok_lesson boolean;
BEGIN
  SELECT * INTO e FROM "enrollments" WHERE "id" = p_enrollment AND "user_id" = p_user;
  IF NOT FOUND OR e."status" <> 'ACTIVE' OR (e."expires_at" IS NOT NULL AND e."expires_at" <= now()) THEN
    RETURN 'no_access';
  END IF;
  SELECT true INTO ok_lesson
    FROM "lessons" l JOIN "course_modules" m ON m."id" = l."module_id"
   WHERE l."id" = p_lesson AND m."course_id" = e."course_id" AND l."status" = 'PUBLISHED';
  IF ok_lesson IS NOT TRUE THEN
    RETURN 'no_lesson';
  END IF;

  INSERT INTO "lesson_progress" ("enrollment_id", "lesson_id", "last_position_seconds", "completed_at")
  VALUES (p_enrollment, p_lesson, COALESCE(p_position, 0), CASE WHEN p_complete IS TRUE THEN now() END)
  ON CONFLICT ("enrollment_id", "lesson_id") DO UPDATE
     SET "last_position_seconds" = COALESCE(p_position, "lesson_progress"."last_position_seconds"),
         "completed_at" = CASE
                            WHEN p_complete IS TRUE  THEN COALESCE("lesson_progress"."completed_at", now())
                            WHEN p_complete IS FALSE THEN NULL
                            ELSE "lesson_progress"."completed_at"
                          END,
         "updated_at" = now();
  RETURN 'ok';
END;
$$ LANGUAGE plpgsql;
