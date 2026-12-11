import { ApiError, type Api } from './api.ts';
import { normalizeCode } from './format.ts';
import type { Html } from './html.ts';
import { safeNext, type Matched } from './router.ts';
import { ADMIN_PAGES } from './admin-pages.ts';
import * as pub from './views-public.ts';
import * as stu from './views-student.ts';
import type { ViewCtx } from './views-public.ts';

export interface Page {
  name: string;
  pattern: string;
  /** Exige login. */
  auth: boolean;
  /** Se definido, só estes papéis veem a página (o servidor confere de novo em cada chamada). */
  roles?: readonly string[];
  /** Só para quem não está logado (login, cadastro). */
  guestOnly?: boolean;
  title: (data: any, m: Matched) => string;
  load: (api: Api, m: Matched) => Promise<any>;
  render: (data: any, ctx: ViewCtx, m: Matched) => Html;
  /** Páginas sem conteúdo útil para buscadores. */
  noindex?: boolean;
}

const none = async (): Promise<null> => null;
const PAGE_SIZE = 12;

const PUBLIC_AND_STUDENT_PAGES: readonly Page[] = [
  {
    name: 'home', pattern: '/', auth: false, title: () => 'Cursos livres de capacitação profissional',
    load: async (api) => ({ courses: (await api.get('/courses', { auth: 'none', query: { pageSize: 6 } })).data }),
    render: (d) => pub.home(d),
  },
  { name: 'privacy', pattern: '/privacidade', auth: false, title: () => 'Política de privacidade', load: none, render: () => pub.privacyPolicy() },
  {
    name: 'catalog', pattern: '/cursos', auth: false, title: () => 'Cursos',
    load: async (api, m) => {
      const q = m.query;
      const [list, cats] = await Promise.all([
        api.get('/courses', { auth: 'none', query: { q: q.q, category: q.category, level: q.level, sort: q.sort, page: q.page, pageSize: PAGE_SIZE } }),
        api.get('/categories', { auth: 'none' }),
      ]);
      return { items: list.data, meta: list.meta, categories: cats.data };
    },
    render: (d, _c, m) => pub.catalog(d, m.query),
  },
  {
    name: 'course', pattern: '/cursos/:slug', auth: false, title: (d) => d?.course?.title ?? 'Curso',
    load: async (api, m) => {
      const course = (await api.get(`/courses/${encodeURIComponent(m.params.slug as string)}`, { auth: 'none' })).data;
      let enrolled = false;
      if (api.user() !== null) {
        try {
          enrolled = ((await api.get('/me/courses')).data as any[]).some((e) => e.course.slug === course.slug);
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
        }
      }
      return { course, enrolled };
    },
    render: (d, c) => pub.courseDetail(d, c),
  },
  {
    name: 'login', pattern: '/entrar', auth: false, guestOnly: true, noindex: true, title: () => 'Entrar', load: none,
    render: (_d, _c, m) => pub.login({ next: safeNext(m.query.next), verified: m.query.confirmado === '1', reset: m.query.redefinida === '1' }),
  },
  { name: 'register', pattern: '/cadastrar', auth: false, guestOnly: true, noindex: true, title: () => 'Criar conta', load: none, render: (_d, _c, m) => pub.register({ next: safeNext(m.query.next) }) },
  {
    name: 'verify-email', pattern: '/confirmar-email', auth: false, noindex: true, title: () => 'Confirmação de e-mail',
    load: async (api, m) => {
      const token = m.query.token ?? '';
      if (token === '') return { ok: false, message: 'Link inválido. Peça um novo e-mail de confirmação na tela de login.' };
      try {
        const r = await api.post('/auth/verify-email', { token }, { auth: 'none' });
        return { ok: true, message: r.message || 'E-mail confirmado.' };
      } catch (e) {
        if (e instanceof ApiError && e.status !== 0 && e.status < 500) return { ok: false, message: e.message };
        throw e;
      }
    },
    render: (d) => pub.verifyEmail(d),
  },
  { name: 'forgot', pattern: '/esqueci-senha', auth: false, guestOnly: true, noindex: true, title: () => 'Recuperar senha', load: none, render: () => pub.forgot() },
  { name: 'reset', pattern: '/redefinir-senha', auth: false, noindex: true, title: () => 'Redefinir senha', load: none, render: (_d, _c, m) => pub.reset({ token: m.query.token ?? '' }) },
  {
    name: 'validate', pattern: '/validar', auth: false, title: () => 'Validar certificado', load: none,
    render: () => pub.validate({ code: null, result: null, notFound: false }),
  },
  {
    name: 'validate-code', pattern: '/validar/:code', auth: false, title: (d) => (d?.result ? 'Certificado válido' : 'Validar certificado'),
    load: async (api, m) => {
      const code = normalizeCode(m.params.code as string);
      try {
        return { code, result: (await api.get(`/certificates/verify/${encodeURIComponent(code)}`, { auth: 'none' })).data, notFound: false };
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return { code, result: null, notFound: true };
        throw e;
      }
    },
    render: (d) => pub.validate(d),
  },
  {
    name: 'dashboard', pattern: '/painel', auth: true, noindex: true, title: () => 'Meus cursos',
    load: async (api) => ({ courses: (await api.get('/me/courses')).data }),
    render: (d) => stu.dashboard(d),
  },
  {
    name: 'outline', pattern: '/painel/cursos/:slug', auth: true, noindex: true, title: (d) => d?.course?.title ?? 'Curso',
    load: async (api, m) => (await api.get(`/me/courses/${encodeURIComponent(m.params.slug as string)}`)).data,
    render: (d) => stu.courseOutline(d),
  },
  {
    name: 'lesson', pattern: '/painel/cursos/:slug/aulas/:id', auth: true, noindex: true, title: (d) => d?.lesson?.title ?? 'Aula',
    load: async (api, m) => ({ lesson: (await api.get(`/me/lessons/${encodeURIComponent(m.params.id as string)}`)).data, slug: m.params.slug }),
    render: (d) => stu.lesson(d),
  },
  {
    name: 'exam', pattern: '/painel/cursos/:slug/avaliacao', auth: true, noindex: true, title: () => 'Avaliação final',
    load: async (api, m) => {
      const slug = encodeURIComponent(m.params.slug as string);
      const overview = (await api.get(`/me/courses/${slug}/exam`)).data;
      const id = overview.inProgressAttemptId ?? m.query.tentativa ?? null;
      let attempt = null;
      if (typeof id === 'string' && id !== '') {
        try {
          attempt = (await api.get(`/me/exam-attempts/${encodeURIComponent(id)}`)).data;
        } catch (e) {
          if (!(e instanceof ApiError && (e.status === 404 || e.status === 403))) throw e;
        }
      }
      return { slug: m.params.slug, overview, attempt };
    },
    render: (d) => stu.exam(d),
  },
  {
    name: 'certificates', pattern: '/painel/certificados', auth: true, noindex: true, title: () => 'Certificados',
    load: async (api) => {
      const [c, courses] = await Promise.all([api.get('/me/certificates'), api.get('/me/courses')]);
      return { certificates: c.data, courses: courses.data };
    },
    render: (d) => stu.certificates(d),
  },
  { name: 'orders', pattern: '/painel/pedidos', auth: true, noindex: true, title: () => 'Minhas compras', load: async (api) => ({ orders: (await api.get('/me/orders', { query: { pageSize: 50 } })).data }), render: (d) => stu.orders(d) },
  {
    name: 'order', pattern: '/painel/pedidos/:id', auth: true, noindex: true, title: () => 'Pedido',
    load: async (api, m) => ({ order: (await api.get(`/me/orders/${encodeURIComponent(m.params.id as string)}`)).data }),
    render: (d) => stu.order(d),
  },
  {
    name: 'support', pattern: '/painel/suporte', auth: true, noindex: true, title: () => 'Suporte',
    load: async (api) => {
      const r = await api.get('/support/tickets', { query: { pageSize: 50 } });
      return { items: r.data, meta: r.meta };
    },
    render: (d) => stu.supportList(d),
  },
  {
    name: 'support-ticket', pattern: '/painel/suporte/:id', auth: true, noindex: true, title: (d) => d?.ticket?.subject ?? 'Pedido de suporte',
    load: async (api, m) => ({ ticket: (await api.get(`/support/tickets/${encodeURIComponent(m.params.id as string)}`)).data }),
    render: (d) => stu.supportTicket(d),
  },
  { name: 'profile', pattern: '/painel/perfil', auth: true, noindex: true, title: () => 'Meu perfil', load: async (api) => ({ me: (await api.get('/users/me')).data }), render: (d) => stu.profile(d) },
];

export const PAGES: readonly Page[] = [...PUBLIC_AND_STUDENT_PAGES, ...ADMIN_PAGES];

export const ROUTES = PAGES.map((p) => ({ name: p.name, pattern: p.pattern }));
export const pageByName = (name: string): Page | undefined => PAGES.find((p) => p.name === name);
