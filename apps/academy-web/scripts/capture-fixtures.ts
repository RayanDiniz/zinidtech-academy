/**
 * Gera test/fixtures/api.json a partir do núcleo REAL da API (repositórios em memória dos testes do backend).
 * Os testes da Academy usam essas respostas, então qualquer mudança de contrato na API aparece aqui.
 * Uso: node scripts/capture-fixtures.ts   (precisa das dependências do backend instaladas)
 * Os dados são fictícios.
 */
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { data, req, setup } from '../../backend/test/helpers/api.ts';

const out: Record<string, unknown> = {};
const s = await setup();
const { h, A, S, student } = s;
const body = async (r: Promise<{ status: number; body: unknown }>) => (await r).body;

const c = await s.course({ title: 'Projetista FTTH', shortDescription: 'Do cabo ao projeto de redes ópticas.', workloadHours: 40, priceCents: 19699, level: 'INTERMEDIATE' });
const m = await s.mod(c.id, 'Fundamentos');
const lessons: string[] = [];
for (let i = 1; i <= 5; i++) lessons.push(await s.lesson(m, { title: `Aula ${i}`, content: `Conteúdo da aula ${i}.\n\nSegundo parágrafo.` }));
await s.publish(c.id);
out.courses = await body(req(h, 'GET', '/courses'));
out.course = await body(req(h, 'GET', `/courses/${c.slug}`));
out.categories = await body(req(h, 'GET', '/categories'));
const login: any = await body(req(h, 'POST', '/auth/login', { email: 'aluno@exemplo.com.br', password: 'Cadeado-Azul-71' }));
// Tokens trocados por texto fixo: o arquivo versionado não carrega nada que se pareça com credencial.
login.data.accessToken = 'ACCESS-TOKEN-DE-TESTE';
login.data.refreshToken = 'REFRESH-TOKEN-DE-TESTE';
out.login = login;
out.me = await body(req(h, 'GET', '/users/me', undefined, S));
out.registerError = await body(req(h, 'POST', '/auth/register', { name: 'x' }));
out.loginError = await body(req(h, 'POST', '/auth/login', { email: 'a@b.com', password: 'xxxxxxxxxxxx' }));

const order = await req(h, 'POST', '/me/orders', { courseIds: [c.id] }, S);
out.orderCreated = order.body;
out.orderWithPix = await body(req(h, 'POST', `/me/orders/${data(order).id}/payments`, { method: 'PIX' }, S));
out.orders = await body(req(h, 'GET', '/me/orders', undefined, S));

h.store.enroll(student.id, c.id, { source: 'ADMIN' });
out.myCourses = await body(req(h, 'GET', '/me/courses', undefined, S));
out.outline = await body(req(h, 'GET', `/me/courses/${c.slug}`, undefined, S));
out.lesson = await body(req(h, 'GET', `/me/lessons/${lessons[0]}`, undefined, S));
for (const l of lessons.slice(0, 4)) await req(h, 'POST', `/me/lessons/${l}/complete`, undefined, S);
out.lessonDone = await body(req(h, 'GET', `/me/lessons/${lessons[0]}`, undefined, S));

const ex = data(await req(h, 'POST', `/admin/courses/${c.id}/exam`, { title: 'Avaliação final' }, A)).id;
for (let i = 0; i < 2; i++) await req(h, 'POST', `/admin/exams/${ex}/questions`, { statement: `Pergunta ${i + 1}?`, options: [{ text: 'Certa', isCorrect: true }, { text: 'Errada', isCorrect: false }] }, A);
await req(h, 'POST', `/admin/exams/${ex}/publish`, undefined, A);
out.examOverview = await body(req(h, 'GET', `/me/courses/${c.slug}/exam`, undefined, S));
const at = await req(h, 'POST', `/me/courses/${c.slug}/exam/attempts`, undefined, S);
out.attemptInProgress = at.body;
const key = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A)).questions as any[];
for (const q of key) {
  const mine = data(at).questions.find((x: any) => x.id === q.id);
  const right = q.options.find((o: any) => o.isCorrect);
  const opt = mine.options.find((o: any) => o.text === right.text);
  await req(h, 'PUT', `/me/exam-attempts/${data(at).id}/answers/${q.id}`, { optionId: opt.id }, S);
}
out.attemptPassed = await body(req(h, 'POST', `/me/exam-attempts/${data(at).id}/submit`, undefined, S));
out.examAfter = await body(req(h, 'GET', `/me/courses/${c.slug}/exam`, undefined, S));

const cert = await req(h, 'POST', '/me/certificates', { courseId: c.id }, S);
out.certificateIssued = cert.body;
out.certificates = await body(req(h, 'GET', '/me/certificates', undefined, S));
out.certificateNotReady = await body(req(h, 'POST', '/me/certificates', { courseId: '00000000-0000-4000-8000-000000000001' }, S));
const code = data(cert).code as string;
out.verifyValid = await body(req(h, 'GET', `/certificates/verify/${code}`));
await req(h, 'POST', `/admin/certificates/${data(cert).id}/revoke`, { reason: 'Motivo de teste' }, A);
out.verifyRevoked = await body(req(h, 'GET', `/certificates/verify/${code}`));
out.verifyMissing = await body(req(h, 'GET', '/certificates/verify/ZT-AAAA-BBBB-CCCC'));

const here = dirname(fileURLToPath(import.meta.url));
await writeFile(join(here, '..', 'test', 'fixtures', 'api.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(`test/fixtures/api.json gerado (${Object.keys(out).length} respostas)`);
