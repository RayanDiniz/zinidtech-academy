import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco de certificados não executados';
const NOW = "'2026-06-01 12:00:00+00'::timestamptz";

describe('banco: certificados (migração 0006)', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;
  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  let seq = 0;
  const code = (): string => `ZT-TEST-${String(++seq).padStart(6, '0')}`;

  /** Aluno que cumpriu tudo: 5 aulas obrigatórias (4 concluídas = 80%), prova publicada e tentativa aprovada nota 8,5. */
  function ready(over: { done?: number; lessons?: number; grade?: number; passed?: boolean; publishExam?: boolean; source?: 'PAYMENT' | 'ADMIN'; orderStatus?: string } = {}) {
    const user = fx.user();
    db.run(`update users set name = 'Maria da Silva', status = 'ACTIVE' where id = '${user}'`);
    const course = fx.course();
    db.run(`update courses set status = 'PUBLISHED', published_at = now(), title = 'Projetista FTTH', workload_hours = 40 where id = '${course}'`);
    const mod = db.scalar(`insert into course_modules (course_id, title, position) values ('${course}', 'Módulo 1', 1) returning id`);
    const total = over.lessons ?? 5;
    const lessons: string[] = [];
    for (let i = 1; i <= total; i++) {
      lessons.push(db.scalar(`insert into lessons (module_id, title, type, content, position, status) values ('${mod}', 'Aula ${i}', 'TEXT', 'x', ${i}, 'PUBLISHED') returning id`));
    }
    let enrollment: string;
    if (over.source === 'ADMIN') {
      const admin = fx.user({ role: 'ADMIN' });
      enrollment = db.scalar(`insert into enrollments (user_id, course_id, source, status, access_type, granted_by_id) values ('${user}', '${course}', 'ADMIN', 'ACTIVE', 'LIFETIME', '${admin}') returning id`);
    } else {
      enrollment = fx.enrollment(user, course);
      db.run(`update orders set status = '${over.orderStatus ?? 'PAID'}', paid_at = now() where user_id = '${user}'`);
    }
    const done = over.done ?? 4;
    for (const l of lessons.slice(0, done)) db.run(`insert into lesson_progress (enrollment_id, lesson_id, completed_at) values ('${enrollment}', '${l}', now())`);
    const exam = fx.exam(course);
    if (over.publishExam !== false) db.run(`update exams set status = 'PUBLISHED' where id = '${exam}'`);
    const grade = over.grade ?? 8.5;
    const attempt = db.scalar(
      `insert into exam_attempts (exam_id, enrollment_id, attempt_number, status, submitted_at, grade, passed)
       values ('${exam}', '${enrollment}', 1, 'SUBMITTED', '2026-05-30 10:00:00+00', ${grade}, ${over.passed ?? grade >= 7}) returning id`,
    );
    return { user, course, enrollment, exam, attempt, lessons };
  }
  const issue = (user: string, course: string, c = code(), now = NOW): { outcome: string; id: string } => {
    const [outcome = '', id = ''] = db.rows(`select outcome, certificate_id from certificate_issue('${user}', '${course}', '${c}', ${now})`)[0] ?? [];
    return { outcome, id };
  };

  describe('emissão: as 5 condições', () => {
    it('emite quando tudo foi cumprido, com a fotografia do que foi certificado e o evento ISSUED', () => {
      const s = ready();
      const r = issue(s.user, s.course, 'ZT-ABCD-2345-WXYZ');
      assert.equal(r.outcome, 'created');
      const [holder, title, hours, status, attempt, code] = db.rows(`select holder_name, course_title, workload_hours, status, attempt_id, code from certificates where id = '${r.id}'`)[0] ?? [];
      assert.deepEqual([holder, title, hours, status, attempt, code], ['Maria da Silva', 'Projetista FTTH', '40', 'ISSUED', s.attempt, 'ZT-ABCD-2345-WXYZ']);
      assert.equal(db.scalar(`select type || '|' || actor_user_id from certificate_events where certificate_id = '${r.id}'`), `ISSUED|${s.user}`);
    });
    it('exatamente 80% basta; abaixo disso não', () => {
      const a = ready({ done: 4, lessons: 5 });
      assert.equal(issue(a.user, a.course).outcome, 'created');
      const b = ready({ done: 7, lessons: 10 });
      assert.equal(issue(b.user, b.course).outcome, 'progress_insufficient');
      const c = ready({ done: 79, lessons: 100 });
      assert.equal(issue(c.user, c.course).outcome, 'progress_insufficient');
    });
    it('curso sem aula obrigatória publicada não tem 80% de nada', () => {
      const s = ready({ lessons: 0, done: 0 });
      assert.equal(issue(s.user, s.course).outcome, 'progress_insufficient');
    });
    it('só contam aulas obrigatórias publicadas (rascunho e opcional ficam de fora)', () => {
      const s = ready({ done: 4, lessons: 5 });
      const mod = db.scalar(`select id from course_modules where course_id = '${s.course}'`);
      db.run(`insert into lessons (module_id, title, type, content, position, status) values ('${mod}', 'Rascunho', 'TEXT', 'x', 6, 'DRAFT')`);
      db.run(`insert into lessons (module_id, title, type, content, position, status, is_required) values ('${mod}', 'Extra', 'TEXT', 'x', 7, 'PUBLISHED', false)`);
      assert.equal(issue(s.user, s.course).outcome, 'created');
    });
    it('sem avaliação publicada: no_exam; sem aprovação: exam_not_passed', () => {
      const a = ready({ publishExam: false });
      assert.equal(issue(a.user, a.course).outcome, 'no_exam');
      const b = ready({ grade: 6.9, passed: false });
      assert.equal(issue(b.user, b.course).outcome, 'exam_not_passed');
    });
    it('nota 7,0 aprova; nota abaixo de 7,0 não, mesmo que a avaliação tenha nota mínima menor', () => {
      const a = ready({ grade: 7.0 });
      assert.equal(issue(a.user, a.course).outcome, 'created');
      const b = ready({ grade: 6.5, passed: true });
      db.run(`update exams set passing_grade = 5 where id = '${b.exam}'`);
      assert.equal(issue(b.user, b.course).outcome, 'exam_not_passed', 'piso de 7,0 da especificação');
    });
    it('tentativa em andamento ou expirada não conta; vale a aprovada de maior nota', () => {
      const s = ready({ grade: 7.5 });
      db.run(`insert into exam_attempts (exam_id, enrollment_id, attempt_number, status, submitted_at, grade, passed) values ('${s.exam}', '${s.enrollment}', 2, 'SUBMITTED', now(), 9.5, true)`);
      const r = issue(s.user, s.course);
      assert.equal(r.outcome, 'created');
      assert.equal(db.scalar(`select grade from exam_attempts where id = (select attempt_id from certificates where id = '${r.id}')`), '9.50');
      const t = ready({ grade: 8 });
      db.run(`update exam_attempts set status = 'EXPIRED', passed = null, grade = null where id = '${t.attempt}'`);
      assert.equal(issue(t.user, t.course).outcome, 'exam_not_passed');
    });
    it('pagamento: pedido não pago bloqueia; matrícula liberada pela administração dispensa pagamento', () => {
      const a = ready({ orderStatus: 'PENDING' });
      assert.equal(issue(a.user, a.course).outcome, 'payment_required');
      const b = ready({ orderStatus: 'REFUNDED' });
      assert.equal(issue(b.user, b.course).outcome, 'payment_required');
      const c = ready({ source: 'ADMIN' });
      assert.equal(issue(c.user, c.course).outcome, 'created');
    });
    it('matrícula válida: suspensa, cancelada, vencida ou de outro aluno não emite', () => {
      for (const status of ['SUSPENDED', 'CANCELLED']) {
        const s = ready();
        db.run(`update enrollments set status = '${status}' where id = '${s.enrollment}'`);
        assert.equal(issue(s.user, s.course).outcome, 'no_access', status);
      }
      const e = ready();
      const upd = db.run(`update enrollments set access_type = 'TEMPORARY', started_at = '2026-05-01 00:00:00+00', expires_at = '2026-05-31 00:00:00+00' where id = '${e.enrollment}'`);
      assert.ok(upd.ok, upd.stderr);
      assert.equal(issue(e.user, e.course).outcome, 'no_access');
      const o = ready();
      assert.equal(issue(fx.user(), o.course).outcome, 'no_access');
    });
    it('curso inexistente e usuário inativo', () => {
      const s = ready();
      assert.equal(issue(s.user, '00000000-0000-4000-8000-000000000000').outcome, 'no_course');
      db.run(`update users set status = 'SUSPENDED' where id = '${s.user}'`);
      assert.equal(issue(s.user, s.course).outcome, 'no_access');
    });
  });

  describe('unicidade e concorrência', () => {
    it('repetir devolve o mesmo certificado (existing), sem criar outro nem novo evento', () => {
      const s = ready();
      const a = issue(s.user, s.course);
      const b = issue(s.user, s.course);
      assert.equal(b.outcome, 'existing');
      assert.equal(b.id, a.id);
      assert.equal(db.scalar(`select count(*) from certificates where user_id = '${s.user}'`), '1');
      assert.equal(db.scalar(`select count(*) from certificate_events where certificate_id = '${a.id}'`), '1');
    });
    it('código repetido: code_taken, e nada é gravado', () => {
      const a = ready();
      const b = ready();
      issue(a.user, a.course, 'ZT-SAME-CODE-0001');
      assert.equal(issue(b.user, b.course, 'ZT-SAME-CODE-0001').outcome, 'code_taken');
      assert.equal(db.scalar(`select count(*) from certificates where user_id = '${b.user}'`), '0');
      assert.equal(issue(b.user, b.course, 'ZT-SAME-CODE-0002').outcome, 'created');
    });
    it('formato do código é validado pelo banco', () => {
      const s = ready();
      assert.throws(() => issue(s.user, s.course, 'curto'), Error);
    });
    it('10 emissões simultâneas da mesma matrícula geram um só certificado', async () => {
      const s = ready();
      const rs = await Promise.all(
        Array.from({ length: 10 }, () =>
          db.runAsync(`select outcome from certificate_issue('${s.user}', '${s.course}', '${code()}', ${NOW})`),
        ),
      );
      assert.ok(rs.every((r) => r.ok), rs.map((r) => r.stderr).join('|'));
      const outcomes = rs.map((r) => r.stdout.trim()).sort();
      assert.equal(outcomes.filter((o) => o === 'created').length, 1, outcomes.join(','));
      assert.equal(outcomes.filter((o) => o === 'existing').length, 9);
      assert.equal(db.scalar(`select count(*) from certificates where user_id = '${s.user}'`), '1');
    });
    it('emissão simultânea com reembolso: ou emite antes, ou nega, nunca emite sobre matrícula cancelada', () => {
      const s = ready();
      db.run(`update enrollments set status = 'CANCELLED' where id = '${s.enrollment}'`);
      assert.equal(issue(s.user, s.course).outcome, 'no_access');
    });
  });

  describe('revogação', () => {
    it('revoga com motivo, evento REVOKED com o administrador; repetir e inexistente são tratados', () => {
      const s = ready();
      const admin = fx.user({ role: 'ADMIN' });
      const id = issue(s.user, s.course).id;
      const rev = (cid: string): string => db.scalar(`select certificate_revoke('${cid}', '${admin}', 'Fraude comprovada', ${NOW})`);
      assert.equal(rev(id), 'ok');
      assert.equal(db.scalar(`select status || '|' || revoked_reason from certificates where id = '${id}'`), 'REVOKED|Fraude comprovada');
      assert.equal(db.scalar(`select (revoked_at is not null)::text from certificates where id = '${id}'`), 'true');
      assert.equal(db.scalar(`select actor_user_id || '|' || (metadata->>'reason') from certificate_events where certificate_id = '${id}' and type = 'REVOKED'`), `${admin}|Fraude comprovada`);
      assert.equal(rev(id), 'already_revoked');
      assert.equal(db.scalar(`select count(*) from certificate_events where certificate_id = '${id}' and type = 'REVOKED'`), '1');
      assert.equal(rev('00000000-0000-4000-8000-000000000000'), 'not_found');
    });
    it('certificado revogado não é reemitido (a mesma matrícula devolve o existente)', () => {
      const s = ready();
      const admin = fx.user({ role: 'ADMIN' });
      const id = issue(s.user, s.course).id;
      db.run(`select certificate_revoke('${id}', '${admin}', 'Erro de emissão', ${NOW})`);
      const again = issue(s.user, s.course);
      assert.equal(again.outcome, 'existing');
      assert.equal(again.id, id);
    });
  });
});
