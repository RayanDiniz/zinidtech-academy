import { ApiError, type Api } from './api.ts';
import { ADMIN_ROLES } from './admin-ui.ts';
import * as v from './admin-views.ts';
import type { Page } from './pages.ts';

const PAGE_SIZE = 20;
const one = async <T>(p: Promise<{ data: T }>): Promise<T> => (await p).data;
/** Só repassa filtros preenchidos. */
const pick = (q: Record<string, string>, keys: string[]): Record<string, string> => Object.fromEntries(keys.filter((k) => (q[k] ?? '') !== '').map((k) => [k, q[k] as string]));
const list = async (api: Api, path: string, q: Record<string, string>, keys: string[]) => {
  const r = await api.get(path, { query: { ...pick(q, [...keys, 'page']), pageSize: PAGE_SIZE } });
  return { items: r.data as any[], meta: r.meta as any, query: q };
};
/** 404 da avaliação = o curso ainda não tem uma. */
const examOrNull = async (api: Api, courseId: string): Promise<any | null> => {
  try {
    return (await api.get(`/admin/courses/${encodeURIComponent(courseId)}/exam`)).data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
};
const allCourses = async (api: Api): Promise<any[]> => (await api.get('/admin/courses', { query: { pageSize: 100 } })).data;
const admin = (name: string, pattern: string, title: string, load: Page['load'], render: Page['render']): Page => ({
  name, pattern, auth: true, noindex: true, roles: ADMIN_ROLES, title: () => title, load, render,
});

export const ADMIN_PAGES: readonly Page[] = [
  admin('admin-dashboard', '/admin', 'Painel administrativo', async (api) => ({ dashboard: await one(api.get('/admin/dashboard')) }), (d) => v.dashboard(d)),
  admin('admin-reports', '/admin/relatorios', 'Relatório de vendas', async (api, m) => {
    try {
      return { report: await one(api.get('/admin/reports/sales', { query: pick(m.query, ['from', 'to', 'groupBy']) })), query: m.query, error: null };
    } catch (e) {
      // Período inválido (datas trocadas, grande demais): mostra o aviso junto do filtro, para a pessoa corrigir.
      if (e instanceof ApiError && e.status === 422) return { report: null, query: m.query, error: [...Object.values(e.fields), e.message][0] };
      throw e;
    }
  }, (d) => v.report(d)),
  admin('admin-audit', '/admin/auditoria', 'Auditoria', async (api, m) => list(api, '/admin/audit-logs', m.query, ['action', 'entityType', 'entityId', 'actorUserId']), (d) => v.audit(d)),

  admin('admin-courses', '/admin/cursos', 'Cursos (administração)', async (api, m) => ({ ...(await list(api, '/admin/courses', m.query, ['q', 'status', 'categoryId'])), categories: await one(api.get('/admin/categories')) }), (d) => v.courses(d)),
  admin('admin-course-new', '/admin/cursos/novo', 'Novo curso', async (api) => ({ categories: await one(api.get('/admin/categories')), instructors: await one(api.get('/admin/instructors')) }), (d) => v.courseNew(d)),
  admin('admin-course', '/admin/cursos/:id', 'Curso (administração)', async (api, m) => {
    const id = encodeURIComponent(m.params.id as string);
    const [course, categories, instructors, exam] = await Promise.all([one(api.get(`/admin/courses/${id}`)), one(api.get('/admin/categories')), one(api.get('/admin/instructors')), examOrNull(api, m.params.id as string)]);
    return { course, categories, instructors, exam };
  }, (d) => v.courseEdit(d)),
  admin('admin-exam', '/admin/cursos/:id/avaliacao', 'Avaliação (administração)', async (api, m) => ({ course: await one(api.get(`/admin/courses/${encodeURIComponent(m.params.id as string)}`)), exam: await examOrNull(api, m.params.id as string) }), (d) => v.examEdit(d)),
  admin('admin-lesson', '/admin/aulas/:id', 'Aula (administração)', async (api, m) => ({ lesson: await one(api.get(`/admin/lessons/${encodeURIComponent(m.params.id as string)}`)), courseId: m.query.curso ?? null }), (d) => v.lessonEdit(d)),
  admin('admin-categories', '/admin/categorias', 'Categorias', async (api) => ({ items: await one(api.get('/admin/categories')) }), (d) => v.categories(d)),
  admin('admin-instructors', '/admin/instrutores', 'Instrutores', async (api) => ({ items: await one(api.get('/admin/instructors')) }), (d) => v.instructors(d)),
  admin('admin-orders', '/admin/pedidos', 'Pedidos (administração)', async (api, m) => list(api, '/admin/orders', m.query, ['status', 'userId']), (d) => v.orders(d)),
  admin('admin-order', '/admin/pedidos/:id', 'Pedido (administração)', async (api, m) => ({ order: await one(api.get(`/admin/orders/${encodeURIComponent(m.params.id as string)}`)) }), (d) => v.orderDetail(d)),
  admin('admin-enrollments', '/admin/matriculas', 'Matrículas (administração)', async (api, m) => ({ ...(await list(api, '/admin/enrollments', m.query, ['status', 'source', 'courseId', 'userId'])), courses: await allCourses(api) }), (d) => v.enrollments(d)),
  admin('admin-certificates', '/admin/certificados', 'Certificados (administração)', async (api, m) => list(api, '/admin/certificates', m.query, ['status', 'code']), (d) => v.certificates(d)),
  admin('admin-users', '/admin/alunos', 'Alunos e usuários', async (api, m) => ({ ...(await list(api, '/users', m.query, ['q', 'role', 'status'])), me: api.user() }), (d) => v.users(d)),

  admin('admin-support', '/admin/suporte', 'Suporte ao aluno', async (api, m) => list(api, '/admin/support/tickets', m.query, ['status', 'category']), (d) => v.supportList(d)),
  admin('admin-support-ticket', '/admin/suporte/:id', 'Pedido de suporte', async (api, m) => ({ ticket: await one(api.get(`/admin/support/tickets/${encodeURIComponent(m.params.id as string)}`)) }), (d) => v.supportTicket(d)),
];
