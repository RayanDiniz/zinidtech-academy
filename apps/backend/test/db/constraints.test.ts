import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const available = postgresAvailable();
const HASH_A = 'a'.repeat(64);
const skip = available ? false : 'PostgreSQL indisponível (defina PGHOST/PGPORT/PGUSER); testes de banco não executados';

describe('banco: constraints e integridade', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;

  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  /** Afirma que o SQL é recusado pelo banco, citando (parte de) o nome da constraint violada. */
  function rejects(sql: string, constraint: RegExp | string): void {
    const r = db.run(sql);
    assert.equal(r.ok, false, `o banco aceitou SQL que deveria recusar:\n${sql}`);
    const re = typeof constraint === 'string' ? new RegExp(constraint) : constraint;
    assert.match(r.stderr, re);
  }
  function accepts(sql: string): void {
    const r = db.run(sql);
    assert.equal(r.ok, true, `o banco recusou SQL válido:\n${r.stderr}\n${sql}`);
  }

  describe('estrutura', () => {
    it('cria as 28 tabelas esperadas (as da Academy + suporte; nada do institucional)', () => {
      const names = db.rows(`select table_name from information_schema.tables where table_schema='public' order by 1`).map((r) => r[0]);
      assert.deepEqual(names, [
        'audit_logs', 'auth_tokens', 'categories', 'certificate_events', 'certificates',
        'course_modules', 'courses', 'enrollments', 'exam_answers', 'exam_attempts',
        'exam_options', 'exam_questions', 'exams', 'instructors', 'lesson_attachments', 'lesson_progress',
        'lessons', 'order_items', 'orders', 'payment_webhook_events', 'payments', 'permissions',
        'role_permissions', 'roles', 'support_messages', 'support_tickets', 'user_sessions', 'users',
      ]);
    });

    it('semeia exatamente os quatro papéis do plano e nenhuma permissão', () => {
      const roles = db.rows('select code from roles order by code').map((r) => r[0]);
      assert.deepEqual(roles, ['ADMIN', 'INSTRUCTOR', 'STUDENT', 'SUPER_ADMIN']);
      assert.equal(db.scalar('select count(*) from permissions'), '0');
      rejects(`insert into roles (code, name) values ('ROOT', 'x')`, 'roles_code_check');
    });

    it('guarda valores monetários só como inteiro (centavos), nunca float/numeric', () => {
      const cols = db.rows(
        `select table_name||'.'||column_name||':'||data_type from information_schema.columns
         where table_schema='public' and column_name like '%\\_cents' order by 1`,
      ).map((r) => r[0]);
      assert.ok(cols.length >= 4, 'esperava colunas *_cents');
      for (const c of cols) assert.match(c ?? '', /:integer$/, c ?? '');
    });

    it('todas as colunas e tabelas usam snake_case', () => {
      const bad = db.rows(
        `select table_name||'.'||column_name from information_schema.columns
         where table_schema='public' and (column_name !~ '^[a-z][a-z0-9_]*$' or table_name !~ '^[a-z][a-z0-9_]*$')`,
      );
      assert.deepEqual(bad, []);
    });

    it('toda chave estrangeira tem índice que começa pela sua primeira coluna', () => {
      const missing = db.rows(`
        select c.conrelid::regclass||'.'||c.conname
        from pg_constraint c
        where c.contype = 'f' and c.connamespace = 'public'::regnamespace
          and not exists (
            select 1 from pg_index i
            where i.indrelid = c.conrelid
              and i.indpred is null
              and i.indkey[0] = c.conkey[1]
          )`);
      assert.deepEqual(missing, [], 'FKs sem índice de apoio');
    });
  });

  describe('usuários e sessões', () => {
    it('e-mail é único e só aceito em minúsculas', () => {
      fx.user({ email: 'a@example.com' });
      rejects(`insert into users (role_id, name, email) values ('${fx.roleId()}', 'Fulano', 'a@example.com')`, 'users_email_key');
      rejects(`insert into users (role_id, name, email) values ('${fx.roleId()}', 'Fulano', 'B@Example.com')`, 'users_email_lower_check');
    });

    it('cpf (índice cego) é único, mas vários usuários podem ficar sem cpf', () => {
      fx.user({ cpf: HASH_A });
      fx.user();
      fx.user();
      rejects(`insert into users (role_id, name, email, cpf_hash, cpf_encrypted) values ('${fx.roleId()}', 'Fulano', 'c1@example.com', '${HASH_A}', 'v1.x')`, 'users_cpf_hash_key');
    });

    it('deleted_at e status DELETED andam juntos', () => {
      const id = fx.user();
      rejects(`update users set status='DELETED' where id='${id}'`, 'users_deleted_check');
      rejects(`update users set deleted_at=now() where id='${id}'`, 'users_deleted_check');
      accepts(`update users set status='DELETED', deleted_at=now() where id='${id}'`);
    });

    it('nome muito curto é recusado', () => {
      rejects(`insert into users (role_id, name, email) values ('${fx.roleId()}', ' a ', 'curto@example.com')`, 'users_name_check');
    });

    it('updated_at é atualizado automaticamente', () => {
      const id = fx.user();
      db.scalar(`update users set updated_at = now() - interval '1 day' where id='${id}' returning 1`);
      // o gatilho sobrescreve: a data volta a ser "agora"
      assert.equal(db.scalar(`select (updated_at > now() - interval '1 minute')::text from users where id='${id}'`), 'true');
    });

    it('refresh token: hash único e validade futura', () => {
      const u = fx.user();
      accepts(`insert into user_sessions (user_id, refresh_token_hash, expires_at) values ('${u}', 'h1', now() + interval '7 days')`);
      rejects(`insert into user_sessions (user_id, refresh_token_hash, expires_at) values ('${u}', 'h1', now() + interval '7 days')`, 'user_sessions_refresh_token_hash_key');
      rejects(`insert into user_sessions (user_id, refresh_token_hash, expires_at) values ('${u}', 'h2', now() - interval '1 day')`, 'user_sessions_expiry_check');
    });

    it('apagar o usuário apaga suas sessões, mas é bloqueado se há pedidos', () => {
      const u = fx.user();
      db.scalar(`insert into user_sessions (user_id, refresh_token_hash, expires_at) values ('${u}', 'del-${u}', now() + interval '1 day') returning 1`);
      accepts(`delete from users where id='${u}'`);
      assert.equal(db.scalar(`select count(*) from user_sessions where refresh_token_hash='del-${u}'`), '0');

      const u2 = fx.user();
      fx.order(u2, fx.course());
      rejects(`delete from users where id='${u2}'`, 'orders_user_id_fkey');
    });
  });

  describe('cursos', () => {
    it('preço não negativo, carga horária positiva, slug válido e único', () => {
      const cat = fx.category();
      const ins = (cols: string): string => `insert into courses (category_id, slug, title, short_description, workload_hours, price_cents ${cols.split('|')[0]}) values ('${cat}', 'c-${Math.random().toString(36).slice(2)}', 'T', 'S', ${cols.split('|')[1]})`;
      accepts(ins('|10, 0'));
      rejects(ins('|10, -1'), 'courses_price_check');
      rejects(ins('|0, 100'), 'courses_workload_check');
      rejects(`insert into courses (category_id, slug, title, short_description, workload_hours, price_cents) values ('${cat}', 'Slug Ruim', 'T', 'S', 1, 1)`, 'courses_slug_check');
    });

    it('acesso temporário exige dias; vitalício não pode ter dias', () => {
      const cat = fx.category();
      const ins = (type: string, days: string, slug: string): string =>
        `insert into courses (category_id, slug, title, short_description, workload_hours, price_cents, access_type, access_days) values ('${cat}', '${slug}', 'T', 'S', 1, 1, '${type}', ${days})`;
      accepts(ins('TEMPORARY', '90', 'temp-ok'));
      accepts(ins('LIFETIME', 'null', 'vit-ok'));
      rejects(ins('TEMPORARY', 'null', 'temp-ruim'), 'courses_access_check');
      rejects(ins('TEMPORARY', '0', 'temp-zero'), 'courses_access_check');
      rejects(ins('LIFETIME', '30', 'vit-ruim'), 'courses_access_check');
    });

    it('curso publicado precisa de data de publicação', () => {
      const id = fx.course();
      rejects(`update courses set status='PUBLISHED' where id='${id}'`, 'courses_published_check');
      accepts(`update courses set status='PUBLISHED', published_at=now() where id='${id}'`);
    });

    it('categoria com cursos não pode ser apagada', () => {
      const id = fx.course();
      const cat = db.scalar(`select category_id from courses where id='${id}'`);
      rejects(`delete from categories where id='${cat}'`, 'courses_category_id_fkey');
    });

    it('posição de módulo é única por curso, mas pode ser trocada numa transação', () => {
      const c = fx.course();
      const m1 = db.scalar(`insert into course_modules (course_id, title, position) values ('${c}', 'A', 1) returning id`);
      const m2 = db.scalar(`insert into course_modules (course_id, title, position) values ('${c}', 'B', 2) returning id`);
      rejects(`insert into course_modules (course_id, title, position) values ('${c}', 'C', 2)`, 'course_modules_course_id_position_key');
      rejects(`insert into course_modules (course_id, title, position) values ('${c}', 'D', 0)`, 'course_modules_position_check');
      accepts(`begin; update course_modules set position = 2 where id='${m1}'; update course_modules set position = 1 where id='${m2}'; commit;`);
      assert.equal(db.scalar(`select position from course_modules where id='${m1}'`), '2');
    });

    it('apagar um curso apaga módulos, aulas e anexos', () => {
      const c = fx.course();
      const m = db.scalar(`insert into course_modules (course_id, title, position) values ('${c}', 'A', 1) returning id`);
      const l = db.scalar(`insert into lessons (module_id, title, position) values ('${m}', 'Aula', 1) returning id`);
      db.scalar(`insert into lesson_attachments (lesson_id, name, storage_key, mime_type, size_bytes) values ('${l}', 'a.pdf', 'k/a.pdf', 'application/pdf', 1024) returning 1`);
      accepts(`delete from courses where id='${c}'`);
      assert.equal(db.scalar(`select count(*) from lessons where id='${l}'`), '0');
      assert.equal(db.scalar(`select count(*) from lesson_attachments where lesson_id='${l}'`), '0');
    });

    it('anexo não pode ter tamanho negativo', () => {
      const c = fx.course();
      const m = db.scalar(`insert into course_modules (course_id, title, position) values ('${c}', 'A', 1) returning id`);
      const l = db.scalar(`insert into lessons (module_id, title, position) values ('${m}', 'Aula', 1) returning id`);
      rejects(`insert into lesson_attachments (lesson_id, name, storage_key, mime_type, size_bytes) values ('${l}', 'a', 'k', 'x/y', -1)`, 'lesson_attachments_size_check');
    });
  });

  describe('matrículas', () => {
    it('uma matrícula em aberto (ATIVA ou SUSPENSA) por usuário e curso', () => {
      const u = fx.user();
      const c = fx.course();
      fx.enrollment(u, c);
      const { itemId } = fx.order(u, c);
      const dup = (status: string): string =>
        `insert into enrollments (user_id, course_id, order_item_id, source, status, access_type) values ('${u}', '${c}', '${itemId}', 'PAYMENT', '${status}', 'LIFETIME')`;
      rejects(dup('ACTIVE'), 'enrollments_one_open_per_user_course_idx');
      rejects(dup('SUSPENDED'), 'enrollments_one_open_per_user_course_idx');
      accepts(dup('EXPIRED'));
      accepts(dup('CANCELLED'));
    });

    it('depois de cancelar, o aluno pode se matricular de novo', () => {
      const u = fx.user();
      const c = fx.course();
      const e = fx.enrollment(u, c);
      accepts(`update enrollments set status='CANCELLED', cancelled_at=now() where id='${e}'`);
      fx.enrollment(u, c);
    });

    it('usuários diferentes e cursos diferentes não conflitam', () => {
      const c = fx.course();
      fx.enrollment(fx.user(), c);
      fx.enrollment(fx.user(), c);
      const u = fx.user();
      fx.enrollment(u, fx.course());
      fx.enrollment(u, fx.course());
    });

    it('origem PAGAMENTO exige item de pedido; origem ADMIN exige quem liberou', () => {
      const u = fx.user();
      const admin = fx.user({ role: 'ADMIN' });
      const c = fx.course();
      rejects(`insert into enrollments (user_id, course_id, source, access_type) values ('${u}', '${c}', 'PAYMENT', 'LIFETIME')`, 'enrollments_source_check');
      rejects(`insert into enrollments (user_id, course_id, source, access_type) values ('${u}', '${c}', 'ADMIN', 'LIFETIME')`, 'enrollments_source_check');
      accepts(`insert into enrollments (user_id, course_id, source, granted_by_id, access_type) values ('${u}', '${c}', 'ADMIN', '${admin}', 'LIFETIME')`);
    });

    it('matrícula temporária exige expiração posterior ao início; vitalícia não pode expirar', () => {
      const admin = fx.user({ role: 'ADMIN' });
      const base = (type: string, exp: string): string =>
        `insert into enrollments (user_id, course_id, source, granted_by_id, access_type, started_at, expires_at) values ('${fx.user()}', '${fx.course()}', 'ADMIN', '${admin}', '${type}', now(), ${exp})`;
      accepts(base('TEMPORARY', `now() + interval '30 days'`));
      rejects(base('TEMPORARY', 'null'), 'enrollments_access_check');
      rejects(base('TEMPORARY', `now() - interval '1 day'`), 'enrollments_access_check');
      rejects(base('LIFETIME', `now() + interval '30 days'`), 'enrollments_access_check');
    });

    it('progresso: um registro por matrícula e aula; conclusão não pode ser anterior ao início', () => {
      const u = fx.user();
      const c = fx.course();
      const e = fx.enrollment(u, c);
      const m = db.scalar(`insert into course_modules (course_id, title, position) values ('${c}', 'A', 1) returning id`);
      const l = db.scalar(`insert into lessons (module_id, title, position) values ('${m}', 'Aula', 1) returning id`);
      accepts(`insert into lesson_progress (enrollment_id, lesson_id) values ('${e}', '${l}')`);
      rejects(`insert into lesson_progress (enrollment_id, lesson_id) values ('${e}', '${l}')`, 'lesson_progress_enrollment_id_lesson_id_key');
      rejects(`update lesson_progress set completed_at = now() - interval '1 day' where enrollment_id='${e}'`, 'lesson_progress_completed_check');
      rejects(`update lesson_progress set last_position_seconds = -5 where enrollment_id='${e}'`, 'lesson_progress_position_check');
    });
  });

  describe('pagamentos', () => {
    it('pedido: total não negativo; PAGO exige data de pagamento', () => {
      const u = fx.user();
      rejects(`insert into orders (user_id, total_cents) values ('${u}', -1)`, 'orders_total_check');
      rejects(`insert into orders (user_id, total_cents, status) values ('${u}', 100, 'PAID')`, 'orders_paid_check');
      accepts(`insert into orders (user_id, total_cents, status, paid_at) values ('${u}', 100, 'PAID', now())`);
    });

    it('o mesmo curso não entra duas vezes no mesmo pedido', () => {
      const u = fx.user();
      const c = fx.course();
      const { orderId } = fx.order(u, c);
      rejects(`insert into order_items (order_id, course_id, title_snapshot, unit_price_cents) values ('${orderId}', '${c}', 'x', 1)`, 'order_items_order_id_course_id_key');
    });

    it('pagamento: id do provedor único por provedor; confirmado exige data', () => {
      const { orderId } = fx.order(fx.user(), fx.course());
      const ins = (provider: string, pid: string, status = 'PENDING', paid = 'null'): string =>
        `insert into payments (order_id, provider, provider_payment_id, method, status, amount_cents, paid_at) values ('${orderId}', '${provider}', '${pid}', 'PIX', '${status}', 100, ${paid})`;
      accepts(ins('ASAAS', 'pay_1'));
      rejects(ins('ASAAS', 'pay_1'), 'payments_provider_provider_payment_id_key');
      accepts(ins('MERCADO_PAGO', 'pay_1', 'FAILED'));
      rejects(ins('MERCADO_PAGO', 'pay_9'), 'payments_one_pending_per_order_idx'); // um pagamento pendente por pedido (migração 0005)
      rejects(ins('ASAAS', 'pay_2', 'CONFIRMED'), 'payments_confirmed_check');
      accepts(ins('ASAAS', 'pay_2', 'CONFIRMED', 'now()'));
      rejects(`insert into payments (order_id, provider, provider_payment_id, method, amount_cents) values ('${orderId}', 'ASAAS', 'neg', 'PIX', -1)`, 'payments_amount_check');
    });

    it('webhook é idempotente: o mesmo evento do mesmo provedor não entra duas vezes', () => {
      const ins = (provider: string, id: string, extra = ''): string =>
        `insert into payment_webhook_events (provider, provider_event_id, event_type, payload, signature_valid) values ('${provider}', '${id}', 'PAYMENT_CONFIRMED', '{"a":1}', true) ${extra}`;
      accepts(ins('ASAAS', 'evt_1'));
      rejects(ins('ASAAS', 'evt_1'), 'payment_webhook_events_provider_event_key');
      // tratamento esperado pelo backend: ON CONFLICT DO NOTHING indica "já processado"
      assert.equal(db.scalar(`with r as (${ins('ASAAS', 'evt_1', 'on conflict do nothing returning id')}) select count(*) from r`), '0');
      assert.equal(db.scalar(`with r as (${ins('ASAAS', 'evt_2', 'on conflict do nothing returning id')}) select count(*) from r`), '1');
      accepts(ins('MERCADO_PAGO', 'evt_1'));
    });

    it('pedido com pagamento não pode ser apagado', () => {
      const { orderId } = fx.order(fx.user(), fx.course());
      db.scalar(`insert into payments (order_id, provider, provider_payment_id, method, amount_cents) values ('${orderId}', 'ASAAS', 'p-del', 'PIX', 1) returning 1`);
      rejects(`delete from orders where id='${orderId}'`, 'payments_order_id_fkey');
    });

    it('apagar o pagamento preserva o evento de webhook (histórico)', () => {
      const { orderId } = fx.order(fx.user(), fx.course());
      const p = db.scalar(`insert into payments (order_id, provider, provider_payment_id, method, amount_cents) values ('${orderId}', 'ASAAS', 'p-keep', 'PIX', 1) returning id`);
      db.scalar(`insert into payment_webhook_events (provider, provider_event_id, event_type, payment_id, payload, signature_valid) values ('ASAAS', 'evt-keep', 't', '${p}', '{}', true) returning 1`);
      accepts(`delete from payments where id='${p}'`);
      assert.equal(db.scalar(`select count(*) from payment_webhook_events where provider_event_id='evt-keep' and payment_id is null`), '1');
    });
  });

  describe('avaliações', () => {
    it('nota mínima de aprovação e notas ficam entre 0 e 10', () => {
      const c = fx.course();
      rejects(`insert into exams (course_id, title, passing_grade) values ('${c}', 'x', 10.01)`, /exams_passing_grade_check|numeric field overflow/);
      rejects(`insert into exams (course_id, title, passing_grade) values ('${c}', 'x', -0.5)`, 'exams_passing_grade_check');
      accepts(`insert into exams (course_id, title, passing_grade) values ('${c}', 'x', 10)`);
      const c2 = fx.course(); // uma avaliação por curso (migração 0004)
      accepts(`insert into exams (course_id, title, passing_grade) values ('${c2}', 'x', 0)`);
      assert.equal(db.scalar(`select passing_grade::text from exams where course_id='${c}'`), '10.00');
      assert.equal(db.scalar(`select passing_grade::text from exams where course_id='${c2}'`), '0.00');
    });

    it('limite de tentativas e tempo precisam ser positivos (ou nulos)', () => {
      const c = fx.course();
      rejects(`insert into exams (course_id, title, max_attempts) values ('${c}', 'x', 0)`, 'exams_max_attempts_check');
      rejects(`insert into exams (course_id, title, time_limit_minutes) values ('${c}', 'x', 0)`, 'exams_time_limit_check');
      accepts(`insert into exams (course_id, title) values ('${c}', 'ilimitada')`);
    });

    it('questão: peso positivo e posição única na prova', () => {
      const e = fx.exam(fx.course());
      fx.question(e, 1);
      rejects(`insert into exam_questions (exam_id, statement, position) values ('${e}', 'x', 1)`, 'exam_questions_exam_id_position_key');
      rejects(`insert into exam_questions (exam_id, statement, position, weight) values ('${e}', 'x', 2, 0)`, 'exam_questions_weight_check');
    });

    it('cada questão tem no máximo uma alternativa correta', () => {
      const q = fx.question(fx.exam(fx.course()));
      fx.option(q, 1, true);
      fx.option(q, 2, false);
      fx.option(q, 3, false);
      rejects(`insert into exam_options (question_id, text, position, is_correct) values ('${q}', 'x', 4, true)`, 'exam_options_one_correct_per_question_idx');
    });

    it('tentativa: número único, só uma em andamento, nota entre 0 e 10, enviada exige nota', () => {
      const c = fx.course();
      const e = fx.enrollment(fx.user(), c);
      const ex = fx.exam(c);
      fx.attempt(ex, e, 1, 'IN_PROGRESS');
      rejects(`insert into exam_attempts (exam_id, enrollment_id, attempt_number) values ('${ex}', '${e}', 2)`, 'exam_attempts_one_in_progress_idx');
      rejects(`insert into exam_attempts (exam_id, enrollment_id, attempt_number, status, submitted_at, grade, passed) values ('${ex}', '${e}', 1, 'SUBMITTED', now(), 5, false)`, 'exam_attempts_enrollment_exam_number_key');
      rejects(`insert into exam_attempts (exam_id, enrollment_id, attempt_number, status) values ('${ex}', '${e}', 2, 'SUBMITTED')`, 'exam_attempts_submitted_check');
      rejects(`insert into exam_attempts (exam_id, enrollment_id, attempt_number, status, submitted_at, grade, passed) values ('${ex}', '${e}', 2, 'SUBMITTED', now(), 10.5, true)`, /exam_attempts_grade_check|numeric field overflow/);
      rejects(`insert into exam_attempts (exam_id, enrollment_id, attempt_number, status, submitted_at, grade, passed) values ('${ex}', '${e}', 2, 'SUBMITTED', now(), -1, false)`, 'exam_attempts_grade_check');
      rejects(`insert into exam_attempts (exam_id, enrollment_id, attempt_number) values ('${ex}', '${e}', 0)`, 'exam_attempts_number_check');
      accepts(`update exam_attempts set status='EXPIRED' where enrollment_id='${e}' and attempt_number=1`);
      accepts(`insert into exam_attempts (exam_id, enrollment_id, attempt_number) values ('${ex}', '${e}', 2)`);
    });

    it('resposta: a alternativa precisa pertencer à questão; uma resposta por questão', () => {
      const c = fx.course();
      const enr = fx.enrollment(fx.user(), c);
      const ex = fx.exam(c);
      const q1 = fx.question(ex, 1);
      const q2 = fx.question(ex, 2);
      const o1 = fx.option(q1, 1, true);
      const o2 = fx.option(q2, 1, true);
      const at = fx.attempt(ex, enr);
      accepts(`insert into exam_answers (attempt_id, question_id, option_id, is_correct) values ('${at}', '${q1}', '${o1}', true)`);
      rejects(`insert into exam_answers (attempt_id, question_id, option_id) values ('${at}', '${q1}', '${o1}')`, 'exam_answers_attempt_id_question_id_key');
      rejects(`insert into exam_answers (attempt_id, question_id, option_id) values ('${at}', '${q2}', '${o1}')`, 'exam_answers_option_fkey');
      accepts(`insert into exam_answers (attempt_id, question_id, option_id) values ('${at}', '${q2}', '${o2}')`);
    });

    it('resposta em branco (sem alternativa) é permitida', () => {
      const c = fx.course();
      const enr = fx.enrollment(fx.user(), c);
      const ex = fx.exam(c);
      const q = fx.question(ex, 1);
      const at = fx.attempt(ex, enr);
      accepts(`insert into exam_answers (attempt_id, question_id) values ('${at}', '${q}')`);
    });
  });

  describe('certificados', () => {
    function base() {
      const u = fx.user();
      const c = fx.course();
      const e = fx.enrollment(u, c);
      const ex = fx.exam(c);
      const at = fx.attempt(ex, e, 1, 'SUBMITTED');
      return { u, c, e, ex, at };
    }
    const ins = (b: { u: string; c: string; e: string; at: string | null }, code: string): string =>
      `insert into certificates (code, enrollment_id, attempt_id, user_id, course_id, holder_name, course_title, workload_hours)
       values ('${code}', '${b.e}', ${b.at === null ? 'null' : `'${b.at}'`}, '${b.u}', '${b.c}', 'Maria', 'Curso', 10)`;

    it('emite certificado coerente e impede segundo certificado para a mesma matrícula', () => {
      const b = base();
      accepts(ins(b, 'ZT-AAAA-0001'));
      rejects(ins(b, 'ZT-AAAA-0002'), 'certificates_enrollment_id_key');
    });

    it('código é único e tem formato restrito', () => {
      accepts(ins(base(), 'ZT-UNICO-0001'));
      rejects(ins(base(), 'ZT-UNICO-0001'), 'certificates_code_key');
      rejects(ins(base(), 'minusculo-com-espaco'), 'certificates_code_check');
      rejects(ins(base(), 'CURTO'), 'certificates_code_check');
    });

    it('recusa certificado cujo curso, usuário ou tentativa não bate com a matrícula', () => {
      const b = base();
      rejects(ins({ ...b, c: fx.course() }, 'ZT-CURSO-0001'), 'certificates_enrollment_course_fkey');
      rejects(ins({ ...b, u: fx.user() }, 'ZT-USER-00001'), 'certificates_enrollment_user_fkey');
      const other = base();
      rejects(ins({ ...b, at: other.at }, 'ZT-TENT-00001'), 'certificates_attempt_enrollment_fkey');
    });

    it('revogação é coerente: status REVOKED e revoked_at andam juntos', () => {
      const b = base();
      const id = db.scalar(`${ins(b, 'ZT-REVOG-0001')} returning id`);
      rejects(`update certificates set status='REVOKED' where id='${id}'`, 'certificates_revoked_check');
      accepts(`update certificates set status='REVOKED', revoked_at=now(), revoked_reason='teste' where id='${id}'`);
    });

    it('matrícula com histórico não pode ser apagada; eventos acompanham o certificado', () => {
      const b = base();
      const id = db.scalar(`${ins(b, 'ZT-EVENT-0001')} returning id`);
      db.scalar(`insert into certificate_events (certificate_id, type) values ('${id}', 'ISSUED') returning 1`);
      rejects(`delete from enrollments where id='${b.e}'`, /violates foreign key constraint/);
      accepts(`delete from certificates where id='${id}'`);
      assert.equal(db.scalar(`select count(*) from certificate_events where certificate_id='${id}'`), '0');
    });
  });

  describe('auditoria', () => {
    it('audit_logs aceita inserção, mas nunca alteração nem exclusão', () => {
      const id = db.scalar(`insert into audit_logs (action, entity_type, entity_id, metadata) values ('enrollment.grant', 'enrollment', 'x', '{}') returning id`);
      rejects(`update audit_logs set action='outra' where id='${id}'`, 'somente de inserção');
      rejects(`delete from audit_logs where id='${id}'`, 'somente de inserção');
      assert.equal(db.scalar(`select count(*) from audit_logs where id='${id}'`), '1');
    });

    it('remover o usuário autor não altera nem apaga o registro (o id do autor permanece)', () => {
      const u = fx.user();
      const id = db.scalar(`insert into audit_logs (actor_user_id, action, entity_type) values ('${u}', 'a', 'b') returning id`);
      accepts(`delete from users where id='${u}'`);
      assert.equal(db.scalar(`select actor_user_id::text from audit_logs where id='${id}'`), u);
    });
  });
});
