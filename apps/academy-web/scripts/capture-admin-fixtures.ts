/**
 * Gera test/fixtures/admin.json a partir do núcleo REAL da API (repositórios em memória dos testes do backend).
 * Mesma ideia de capture-fixtures.ts, para as telas /admin. Dados fictícios.
 * Uso: node scripts/capture-admin-fixtures.ts   (precisa das dependências do backend instaladas)
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { data, req, setup } from '../../backend/test/helpers/api.ts';

const out: Record<string, unknown> = {};
const s = await setup();
const { h, A, S, student, admin } = s;
const body = async (r: Promise<{ status: number; body: unknown }>) => (await r).body;

out.login = await body(req(h, 'POST', '/auth/login', { email: 'admin@exemplo.com.br', password: 'Cadeado-Azul-71' }));
(out.login as any).data.accessToken = 'ACCESS-TOKEN-DE-TESTE';
(out.login as any).data.refreshToken = 'REFRESH-TOKEN-DE-TESTE';

out.categoryCreated = await body(req(h, 'POST', '/admin/categories', { name: 'Redes Ópticas' }, A));
out.categories = await body(req(h, 'GET', '/admin/categories', undefined, A));
out.instructorCreated = await body(req(h, 'POST', '/admin/instructors', { name: 'Rayan Diniz', bio: 'Projetista de redes.' }, A));
out.instructors = await body(req(h, 'GET', '/admin/instructors', undefined, A));

const c = await s.course({ title: 'Projetista FTTH', workloadHours: 40, priceCents: 19699, level: 'INTERMEDIATE' });
const m = await s.mod(c.id, 'Fundamentos');
const lessonId = await s.lesson(m, { title: 'Aula 1', content: 'Texto da aula.' });
const draftLesson = await s.lesson(m, { title: 'Aula rascunho', status: 'DRAFT' });
out.courseCreated = await body(req(h, 'GET', `/admin/courses/${c.id}`, undefined, A));
out.courses = await body(req(h, 'GET', '/admin/courses', undefined, A));
out.lesson = await body(req(h, 'GET', `/admin/lessons/${lessonId}`, undefined, A));
out.lessonDraft = await body(req(h, 'GET', `/admin/lessons/${draftLesson}`, undefined, A));
await s.publish(c.id);
out.courseAfterPublish = await body(req(h, 'GET', `/admin/courses/${c.id}`, undefined, A));
const free = await s.course({ title: 'Curso gratuito', priceCents: 0 });
out.courseDraftOnly = await body(req(h, 'GET', `/admin/courses/${free.id}`, undefined, A));

out.examMissing = await body(req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A));
const ex = data(await req(h, 'POST', `/admin/courses/${c.id}/exam`, { title: 'Avaliação final' }, A)).id;
await req(h, 'POST', `/admin/exams/${ex}/questions`, { statement: 'Qual a unidade da atenuação?', options: [{ text: 'dB', isCorrect: true }, { text: 'Hz', isCorrect: false }] }, A);
out.exam = await body(req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A));

const order = await req(h, 'POST', '/me/orders', { courseIds: [c.id] }, S);
const pay = await req(h, 'POST', `/me/orders/${data(order).id}/payments`, { method: 'PIX' }, S);
out.ordersPending = await body(req(h, 'GET', '/admin/orders', undefined, A));
out.orderPending = await body(req(h, 'GET', `/admin/orders/${data(order).id}`, undefined, A));
h.gateway.lastId();
await req(h, 'POST', '/webhooks/payments/inter', undefined, undefined).catch(() => undefined);
h.store.enroll(student.id, c.id, { source: 'ADMIN' });
out.enrollments = await body(req(h, 'GET', '/admin/enrollments', undefined, A));
out.users = await body(req(h, 'GET', '/users', undefined, A));
out.user = await body(req(h, 'GET', `/users/${student.id}`, undefined, A));

const ticket = await req(h, 'POST', '/support/tickets', { category: 'PAYMENT_ACCESS', subject: 'Paguei e o curso não liberou', message: 'Paguei ontem e ainda não consigo acessar.' }, S);
out.supportCreated = ticket.body;
await req(h, 'POST', `/admin/support/tickets/${data(ticket).id}/messages`, { message: 'Já verificamos e liberamos o seu acesso.' }, A);
out.supportMineList = await body(req(h, 'GET', '/support/tickets', undefined, S));
out.supportMine = await body(req(h, 'GET', `/support/tickets/${data(ticket).id}`, undefined, S));
out.supportAdminList = await body(req(h, 'GET', '/admin/support/tickets', undefined, A));
out.supportAdmin = await body(req(h, 'GET', `/admin/support/tickets/${data(ticket).id}`, undefined, A));
const closed = await req(h, 'POST', '/support/tickets', { category: 'CERTIFICATE', subject: 'Dúvida sobre o certificado', message: 'Como emito o meu certificado?' }, S);
await req(h, 'PATCH', `/admin/support/tickets/${data(closed).id}`, { status: 'CLOSED' }, A);
out.supportAdminClosed = await body(req(h, 'GET', `/admin/support/tickets/${data(closed).id}`, undefined, A));

h.metrics.dashboardData = {
  generatedAt: '2026-01-01T12:00:00.000Z',
  students: { total: 12, active: 10, newLast30Days: 3 },
  courses: { total: 3, published: 2, draft: 1, archived: 0 },
  enrollments: { total: 9, active: 8, newLast30Days: 4 },
  sales: { paidOrders: 7, revenueCents: 137893, last30DaysOrders: 4, last30DaysCents: 78796, refundedOrders: 1, refundedCents: 19699 },
  pendingPayments: { orders: 2, cents: 39398 },
  certificates: { issued: 3, revoked: 1 },
  topCourses: [{ courseId: c.id, slug: c.slug, title: 'Projetista FTTH', sales: 5, revenueCents: 98495 }],
};
out.dashboard = await body(req(h, 'GET', '/admin/dashboard', undefined, A));
out.report = await body(req(h, 'GET', '/admin/reports/sales?from=2026-01-01&to=2026-01-31', undefined, A));
h.metrics.audit = [{ id: 'a1', actorUserId: admin.id, action: 'catalog.course_published', entityType: 'course', entityId: c.id, metadata: { slug: c.slug }, ip: '203.0.113.7', createdAt: new Date(h.clock.t) }];
out.audit = await body(req(h, 'GET', '/admin/audit-logs', undefined, A));
out.validation = await body(req(h, 'POST', '/support/tickets', { category: 'X', subject: 'a', message: '' }, S));
out.studentForbidden = await body(req(h, 'GET', '/admin/dashboard', undefined, S));

const here = dirname(fileURLToPath(import.meta.url));
await writeFile(join(here, '..', 'test', 'fixtures', 'admin.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(`test/fixtures/admin.json gerado (${Object.keys(out).length} respostas)`);
