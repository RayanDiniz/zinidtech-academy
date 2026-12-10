import type { TestDb } from './helpers.ts';

let counter = 0;
const n = (): number => ++counter;

/** Fábricas mínimas para montar dados válidos nos testes (cada uma devolve o id criado). */
export function fixtures(db: TestDb) {
  const roleId = (code = 'STUDENT'): string => db.scalar(`select id from roles where code = '${code}'`);

  const user = (over: { email?: string; cpf?: string | null; role?: string } = {}): string => {
    const email = over.email ?? `user${n()}@example.com`;
    const hasCpf = over.cpf !== undefined && over.cpf !== null;
    const cpf = hasCpf ? `'${over.cpf}'` : 'null';
    const enc = hasCpf ? `'v1.teste'` : 'null';
    return db.scalar(
      `insert into users (role_id, name, email, cpf_hash, cpf_encrypted, status) values ('${roleId(over.role)}', 'Pessoa Teste', '${email}', ${cpf}, ${enc}, 'ACTIVE') returning id`,
    );
  };

  const category = (): string =>
    db.scalar(`insert into categories (slug, name) values ('cat-${n()}', 'Categoria') returning id`);

  const course = (over: { access?: 'LIFETIME' | 'TEMPORARY'; days?: number } = {}): string => {
    const access = over.access ?? 'LIFETIME';
    const days = over.days === undefined ? 'null' : String(over.days);
    return db.scalar(
      `insert into courses (category_id, slug, title, short_description, workload_hours, price_cents, access_type, access_days)
       values ('${category()}', 'curso-${n()}', 'Curso', 'Resumo', 10, 19900, '${access}', ${days}) returning id`,
    );
  };

  const order = (userId: string, courseId: string, total = 19900): { orderId: string; itemId: string } => {
    const orderId = db.scalar(
      `insert into orders (user_id, total_cents) values ('${userId}', ${total}) returning id`,
    );
    const itemId = db.scalar(
      `insert into order_items (order_id, course_id, title_snapshot, unit_price_cents) values ('${orderId}', '${courseId}', 'Curso', ${total}) returning id`,
    );
    return { orderId, itemId };
  };

  /** Matrícula vitalícia por pagamento. */
  const enrollment = (userId: string, courseId: string, status = 'ACTIVE'): string => {
    const { itemId } = order(userId, courseId);
    return db.scalar(
      `insert into enrollments (user_id, course_id, order_item_id, source, status, access_type)
       values ('${userId}', '${courseId}', '${itemId}', 'PAYMENT', '${status}', 'LIFETIME') returning id`,
    );
  };

  const exam = (courseId: string): string =>
    db.scalar(`insert into exams (course_id, title) values ('${courseId}', 'Prova final') returning id`);

  const question = (examId: string, position = 1): string =>
    db.scalar(
      `insert into exam_questions (exam_id, statement, position) values ('${examId}', 'Pergunta?', ${position}) returning id`,
    );

  const option = (questionId: string, position: number, correct = false): string =>
    db.scalar(
      `insert into exam_options (question_id, text, position, is_correct) values ('${questionId}', 'Opção', ${position}, ${correct}) returning id`,
    );

  const attempt = (examId: string, enrollmentId: string, number = 1, status = 'IN_PROGRESS'): string => {
    const submitted = status === 'SUBMITTED' ? ", now(), 8.5, true" : ', null, null, null';
    return db.scalar(
      `insert into exam_attempts (exam_id, enrollment_id, attempt_number, status, submitted_at, grade, passed)
       values ('${examId}', '${enrollmentId}', ${number}, '${status}'${submitted}) returning id`,
    );
  };

  return { roleId, user, category, course, order, enrollment, exam, question, option, attempt };
}
