import { ApiError, type Api, type StorageLike } from './api.ts';
import type { Html } from './html.ts';
import { enc, safeNext } from './router.ts';
import { normalizeCode } from './format.ts';
import { alert } from './ui.ts';
import { registered } from './views-public.ts';
import { ADMIN_ACTIONS } from './admin-actions.ts';

export interface ActionCtx {
  api: Api;
  /** Valores do formulário (campo -> texto; checkbox marcado = "on"). */
  form: Record<string, string>;
  /** data-* do elemento que disparou a ação. */
  data: Record<string, string>;
}

export interface ActionResult {
  redirect?: string;
  reload?: boolean;
  /** Mensagem de sucesso para mostrar no lugar do erro do formulário. */
  message?: string;
  /** Troca o conteúdo da página. */
  html?: Html;
  download?: { blob: Blob; filename: string };
  /** Pede um segundo clique para confirmar. */
  confirm?: string;
}

export type Action = (ctx: ActionCtx) => Promise<ActionResult>;

const clientError = (message: string, fields: Record<string, string> = {}): ApiError => new ApiError(0, 'CLIENT', message, { errors: fields });

const need = (v: string | undefined, field: string, msg: string): string => {
  if (v === undefined || v.trim() === '') throw clientError('Confira os campos destacados.', { [field]: msg });
  return v;
};

const BASE_ACTIONS: Record<string, Action> = {
  async login({ api, form }) {
    const email = need(form.email, 'email', 'Informe seu e-mail.').trim();
    const password = need(form.password, 'password', 'Informe sua senha.');
    await api.login(email, password);
    return { redirect: safeNext(form.next) };
  },

  async register({ api, form }) {
    const body = { name: form.name ?? '', email: (form.email ?? '').trim(), cpf: form.cpf ?? '', password: form.password ?? '', consent: form.consent === 'on' };
    await api.post('/auth/register', body, { auth: 'none' });
    return { html: registered(body.email) };
  },

  async 'resend-verification'({ api, form, data }) {
    const email = (data.email ?? form.email ?? '').trim();
    if (email === '') throw clientError('Informe seu e-mail no campo acima.', { email: 'Informe seu e-mail.' });
    await api.post('/auth/resend-verification', { email }, { auth: 'none' });
    return { message: 'Se existir uma conta pendente com esse e-mail, enviamos um novo link.' };
  },

  async forgot({ api, form }) {
    const email = need(form.email, 'email', 'Informe seu e-mail.').trim();
    await api.post('/auth/forgot-password', { email }, { auth: 'none' });
    return { html: alert('success', 'Se o e-mail estiver cadastrado, enviamos o link de redefinição. Ele vale por 30 minutos.') };
  },

  async reset({ api, form }) {
    await api.post('/auth/reset-password', { token: form.token ?? '', password: form.password ?? '' }, { auth: 'none' });
    return { redirect: '/entrar?redefinida=1' };
  },

  async profile({ api, form }) {
    const name = need(form.name, 'name', 'Informe seu nome.');
    const r = await api.patch('/users/me', { name, phone: (form.phone ?? '').trim() === '' ? null : form.phone });
    api.setUserName(r.data?.name ?? name);
    return { message: 'Dados salvos.' };
  },

  async 'support-open'({ api, form }) {
    const category = need(form.category, 'category', 'Escolha o assunto.');
    const subject = need(form.subject, 'subject', 'Informe o resumo do pedido.').trim();
    const message = need(form.message, 'message', 'Escreva a mensagem.').trim();
    const r = await api.post('/support/tickets', { category, subject, message });
    return { redirect: `/painel/suporte/${enc(r.data.id)}` };
  },

  async 'support-reply'({ api, form, data }) {
    const message = need(form.message, 'message', 'Escreva a mensagem.').trim();
    await api.post(`/support/tickets/${enc(data.id ?? '')}/messages`, { message });
    return { reload: true };
  },

  async 'change-password'({ api, form }) {
    await api.post('/auth/change-password', { currentPassword: form.currentPassword ?? '', newPassword: form.newPassword ?? '' });
    return { message: 'Senha alterada. Os outros dispositivos foram desconectados.', reload: true };
  },

  async logout({ api }) {
    await api.logout();
    return { redirect: '/' };
  },

  async 'logout-all'({ api }) {
    await api.post('/auth/logout-all');
    await api.logout();
    return { redirect: '/entrar' };
  },

  async 'catalog-filter'({ form }) {
    const p = new URLSearchParams();
    for (const k of ['q', 'category', 'level', 'sort']) if ((form[k] ?? '').trim() !== '') p.set(k, (form[k] as string).trim());
    const s = p.toString();
    return { redirect: `/cursos${s ? `?${s}` : ''}` };
  },

  async validate({ form }) {
    const code = normalizeCode(form.code ?? '');
    if (code === '') throw clientError('Informe o código do certificado.', { code: 'Informe o código.' });
    return { redirect: `/validar/${enc(code)}` };
  },

  async buy({ api, data }) {
    if (api.user() === null) return { redirect: `/entrar?next=${enc(`/cursos/${data.courseSlug}`)}` };
    const r = await api.post('/me/orders', { courseIds: [data.courseId] });
    return { redirect: r.data.status === 'PAID' ? `/painel/cursos/${enc(data.courseSlug ?? '')}` : `/painel/pedidos/${enc(r.data.id)}` };
  },

  async 'pay-pix'({ api, data }) {
    await api.post(`/me/orders/${enc(data.orderId ?? '')}/payments`, { method: 'PIX' });
    return { reload: true };
  },

  async 'cancel-order'({ api, data }) {
    await api.post(`/me/orders/${enc(data.orderId ?? '')}/cancel`);
    return { redirect: '/painel/pedidos' };
  },

  async 'complete-lesson'({ api, data }) {
    await api.post(`/me/lessons/${enc(data.id ?? '')}/complete`);
    return { reload: true };
  },

  async 'reopen-lesson'({ api, data }) {
    await api.delete(`/me/lessons/${enc(data.id ?? '')}/complete`);
    return { reload: true };
  },

  async 'start-exam'({ api, data }) {
    await api.post(`/me/courses/${enc(data.courseSlug ?? '')}/exam/attempts`);
    return { reload: true };
  },

  async answer({ api, data }) {
    await api.put(`/me/exam-attempts/${enc(data.attemptId ?? '')}/answers/${enc(data.questionId ?? '')}`, { optionId: data.optionId });
    return {};
  },

  async 'exam-submit'({ api, form, data }) {
    const total = Number(data.total ?? 0);
    const answered = Object.keys(form).filter((k) => k.startsWith('q-')).length;
    if (answered < total && form.confirm !== '1') {
      return { confirm: `Você deixou ${total - answered} ${total - answered === 1 ? 'questão' : 'questões'} sem resposta. Clique em "Enviar avaliação" de novo para confirmar o envio.` };
    }
    const r = await api.post(`/me/exam-attempts/${enc(data.attemptId ?? '')}/submit`);
    return { redirect: `/painel/cursos/${enc(data.courseSlug ?? '')}/avaliacao?tentativa=${enc(r.data.id)}` };
  },

  async 'issue-cert'({ api, data }) {
    await api.post('/me/certificates', { courseId: data.courseId });
    return { reload: true };
  },

  async 'download-cert'({ api, data }) {
    const name = /^[A-Z0-9-]{1,40}$/.test(data.code ?? '') ? `certificado-${data.code}.pdf` : undefined;
    return { download: await api.download(`/me/certificates/${enc(data.id ?? '')}/pdf`, name) };
  },
};

export const ACTIONS: Record<string, Action> = { ...BASE_ACTIONS, ...ADMIN_ACTIONS };

export type { StorageLike };
