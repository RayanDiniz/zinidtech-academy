import type { Action, ActionCtx, ActionResult } from './actions.ts';
import { ApiError } from './api.ts';
import { csvRow, fromLocalInput, parseReais } from './format.ts';
import { enc } from './router.ts';
import { qs } from './ui.ts';

const clientError = (message: string, fields: Record<string, string> = {}): ApiError => new ApiError(0, 'CLIENT', message, { errors: fields });
const trim = (v: string | undefined): string => (v ?? '').trim();
const orNull = (v: string | undefined): string | null => (trim(v) === '' ? null : trim(v));

/** Inteiro de um campo. Vazio -> null; texto que não é inteiro -> erro no campo. */
function int(form: Record<string, string>, field: string, label: string): number | null {
  const s = trim(form[field]);
  if (s === '') return null;
  if (!/^\d{1,9}$/.test(s)) throw clientError('Confira os campos destacados.', { [field]: `${label}: informe um número inteiro.` });
  return Number(s);
}
/** Decimal com vírgula ou ponto (nota, peso). */
function decimal(form: Record<string, string>, field: string, label: string): number | null {
  const s = trim(form[field]).replace(',', '.');
  if (s === '') return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) throw clientError('Confira os campos destacados.', { [field]: `${label}: use um número, com até 2 casas.` });
  return Number(s);
}
function money(form: Record<string, string>, field: string, required: boolean): number | null {
  const c = parseReais(form[field]);
  if (c === null && (required || trim(form[field]) !== '')) throw clientError('Confira os campos destacados.', { [field]: 'Informe um valor em reais, como 196,99 (ou 0).' });
  return c;
}

/** Nomes de campo da API -> nomes dos campos do formulário, para o erro aparecer embaixo do campo certo. */
function remap(fn: Action, map: Record<string, string>): Action {
  return async (ctx) => {
    try {
      return await fn(ctx);
    } catch (e) {
      if (e instanceof ApiError && Object.keys(e.fields).length > 0) {
        const errors = Object.fromEntries(Object.entries(e.fields).map(([k, msg]) => [map[k] ?? k, msg]));
        throw new ApiError(e.status, e.code, e.message, { ...e.meta, errors });
      }
      throw e;
    }
  };
}
const COURSE_FIELDS = { priceCents: 'price', 'promo.priceCents': 'promoPrice', 'promo.startsAt': 'promoStart', 'promo.endsAt': 'promoEnd' };

export function courseBody(form: Record<string, string>, editing: boolean): Record<string, unknown> {
  const priceCents = money(form, 'price', true) as number;
  const promoCents = money(form, 'promoPrice', false);
  const accessType = trim(form.accessType) || 'LIFETIME';
  let promo: Record<string, unknown> | null = null;
  if (promoCents !== null) {
    const startsAt = fromLocalInput(form.promoStart);
    const endsAt = fromLocalInput(form.promoEnd);
    if (trim(form.promoStart) !== '' && startsAt === null) throw clientError('Confira os campos destacados.', { promoStart: 'Data inválida.' });
    if (trim(form.promoEnd) !== '' && endsAt === null) throw clientError('Confira os campos destacados.', { promoEnd: 'Data inválida.' });
    promo = { priceCents: promoCents, startsAt, endsAt };
  }
  const body: Record<string, unknown> = {
    title: trim(form.title),
    shortDescription: trim(form.shortDescription),
    description: orNull(form.description),
    categoryId: trim(form.categoryId),
    instructorId: orNull(form.instructorId),
    level: trim(form.level) || 'BEGINNER',
    workloadHours: int(form, 'workloadHours', 'Carga horária') ?? 0,
    priceCents,
    accessType,
    accessDays: accessType === 'TEMPORARY' ? int(form, 'accessDays', 'Dias de acesso') : null,
    thumbnailUrl: orNull(form.thumbnailUrl),
  };
  // Ao criar, promoção ausente = não enviar; ao editar, ausente = remover.
  if (promo !== null || editing) body.promo = promo;
  return body;
}

function lessonBody(form: Record<string, string>): Record<string, unknown> {
  return {
    title: trim(form.title),
    description: orNull(form.description),
    type: form.type,
    videoRef: orNull(form.videoRef),
    content: orNull(form.content),
    durationSeconds: int(form, 'durationSeconds', 'Duração'),
    isRequired: form.isRequired === 'on',
    isFreePreview: form.isFreePreview === 'on',
    status: form.status,
  };
}

function examBody(form: Record<string, string>): Record<string, unknown> {
  return {
    title: trim(form.title),
    description: orNull(form.description),
    passingGrade: decimal(form, 'passingGrade', 'Nota mínima') ?? 7,
    maxAttempts: int(form, 'maxAttempts', 'Tentativas'),
    timeLimitMinutes: int(form, 'timeLimitMinutes', 'Tempo limite'),
  };
}

function questionBody(form: Record<string, string>): Record<string, unknown> {
  const options: { text: string; isCorrect: boolean }[] = [];
  const correct = trim(form.correct);
  for (let i = 0; i < 12; i++) {
    const text = trim(form[`opt${i}`]);
    if (text !== '') options.push({ text, isCorrect: correct === String(i) });
  }
  if (options.length < 2) throw clientError('Confira os campos destacados.', { options: 'Preencha ao menos 2 alternativas.' });
  if (!options.some((o) => o.isCorrect)) throw clientError('Confira os campos destacados.', { options: 'Marque qual alternativa é a correta (e preencha o texto dela).' });
  return { statement: trim(form.statement), weight: decimal(form, 'weight', 'Peso') ?? 1, options };
}

/** Move um item para cima ou para baixo e devolve a lista completa de ids na nova ordem. */
export function reordered(idsCsv: string | undefined, id: string | undefined, dir: string | undefined): string[] {
  const list = (idsCsv ?? '').split(',').filter(Boolean);
  const i = list.indexOf(id ?? '');
  const j = i + (dir === '-1' ? -1 : 1);
  if (i < 0 || j < 0 || j >= list.length) throw clientError('Não foi possível mudar a ordem.');
  [list[i], list[j]] = [list[j] as string, list[i] as string];
  return list;
}

const reload = (): ActionResult => ({ reload: true });
const path = (...p: string[]): string => p.map(enc).join('/');


export function salesCsv(report: any): string {
  const rows = [csvRow(['Período', 'Vendas pagas', 'Faturamento (R$)', 'Reembolsos', 'Valor reembolsado (R$)'])];
  const r2 = (c: number): string => `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`;
  for (const x of report.rows) rows.push(csvRow([x.period, x.paidOrders, r2(x.revenueCents), x.refundedOrders, r2(x.refundedCents)]));
  const t = report.totals;
  rows.push(csvRow(['Total', t.paidOrders, r2(t.revenueCents), t.refundedOrders, r2(t.refundedCents)]));
  rows.push('', csvRow(['Curso', 'Vendas', 'Faturamento (R$)']));
  for (const c of report.topCourses) rows.push(csvRow([c.title, c.sales, r2(c.revenueCents)]));
  // BOM para o Excel reconhecer UTF-8; separador ";" e vírgula decimal, como no Brasil.
  return `﻿${rows.join('\r\n')}\r\n`;
}

const A = (name: string, fn: (c: ActionCtx) => Promise<ActionResult>): [string, Action] => [name, fn];

export const ADMIN_ACTIONS: Record<string, Action> = Object.fromEntries([
  A('admin-filter', async ({ form, data }) => {
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(form)) if (v.trim() !== '') q[k] = v.trim();
    return { redirect: `${data.base ?? '/admin'}${qs(q)}` };
  }),

  A('export-sales-csv', async ({ api, data }) => {
    const r = await api.get('/admin/reports/sales', { query: { from: data.from, to: data.to, groupBy: data.group } });
    return { download: { blob: new Blob([salesCsv(r.data)], { type: 'text/csv;charset=utf-8' }), filename: `vendas-${data.from}-a-${data.to}.csv` } };
  }),

  // Cursos
  A('admin-course-create', remap(async ({ api, form }) => ({ redirect: `/admin/cursos/${enc((await api.post('/admin/courses', courseBody(form, false))).data.id)}` }), COURSE_FIELDS)),
  A('admin-course-save', remap(async ({ api, form, data }) => {
    await api.patch(`/admin/courses/${path(data.id ?? '')}`, courseBody(form, true));
    return { message: 'Dados salvos.' };
  }, COURSE_FIELDS)),
  A('course-publish', async ({ api, data }) => (await api.post(`/admin/courses/${path(data.id ?? '')}/publish`), reload())),
  A('course-archive', async ({ api, data }) => (await api.post(`/admin/courses/${path(data.id ?? '')}/archive`), reload())),
  A('course-unarchive', async ({ api, data }) => (await api.post(`/admin/courses/${path(data.id ?? '')}/unarchive`), reload())),
  A('admin-module-add', async ({ api, form, data }) => (await api.post(`/admin/courses/${path(data.courseId ?? '')}/modules`, { title: trim(form.title) }), reload())),
  A('delete-module', async ({ api, data }) => (await api.delete(`/admin/modules/${path(data.id ?? '')}`), reload())),
  A('move-module', async ({ api, data }) => (await api.put(`/admin/courses/${path(data.courseId ?? '')}/modules/order`, { ids: reordered(data.ids, data.id, data.dir) }), reload())),
  A('move-lesson', async ({ api, data }) => (await api.put(`/admin/modules/${path(data.moduleId ?? '')}/lessons/order`, { ids: reordered(data.ids, data.id, data.dir) }), reload())),
  A('admin-lesson-add', async ({ api, form, data }) => {
    const r = await api.post(`/admin/modules/${path(data.moduleId ?? '')}/lessons`, { title: trim(form.title), type: form.type || 'TEXT', status: 'DRAFT' });
    return { redirect: `/admin/aulas/${enc(r.data.id)}?curso=${enc(data.courseId ?? '')}` };
  }),
  A('admin-lesson-save', async ({ api, form, data }) => (await api.patch(`/admin/lessons/${path(data.id ?? '')}`, lessonBody(form)), { message: 'Aula salva.' })),
  A('delete-lesson', async ({ api, data }) => (await api.delete(`/admin/lessons/${path(data.id ?? '')}`), { redirect: data.courseId ? `/admin/cursos/${enc(data.courseId)}` : '/admin/cursos' })),
  A('admin-attachment-add', async ({ api, form, data }) => {
    const sizeBytes = int(form, 'sizeBytes', 'Tamanho');
    if (sizeBytes === null) throw clientError('Confira os campos destacados.', { sizeBytes: 'Informe o tamanho em bytes.' });
    await api.post(`/admin/lessons/${path(data.id ?? '')}/attachments`, { name: trim(form.name), storageKey: trim(form.storageKey), mimeType: trim(form.mimeType), sizeBytes });
    return reload();
  }),
  A('delete-attachment', async ({ api, data }) => (await api.delete(`/admin/attachments/${path(data.id ?? '')}`), reload())),

  // Avaliação
  A('admin-exam-create', async ({ api, form, data }) => (await api.post(`/admin/courses/${path(data.courseId ?? '')}/exam`, examBody(form)), reload())),
  A('admin-exam-save', async ({ api, form, data }) => (await api.patch(`/admin/exams/${path(data.id ?? '')}`, examBody(form)), { message: 'Avaliação salva.' })),
  A('exam-publish', async ({ api, data }) => (await api.post(`/admin/exams/${path(data.id ?? '')}/publish`), reload())),
  A('exam-unpublish', async ({ api, data }) => (await api.post(`/admin/exams/${path(data.id ?? '')}/unpublish`), reload())),
  A('admin-question-save', async ({ api, form, data }) => {
    const body = questionBody(form);
    if (data.questionId) await api.put(`/admin/questions/${path(data.questionId)}`, body);
    else await api.post(`/admin/exams/${path(data.examId ?? '')}/questions`, body);
    return reload();
  }),
  A('delete-question', async ({ api, data }) => (await api.delete(`/admin/questions/${path(data.id ?? '')}`), reload())),

  // Categorias e instrutores
  A('admin-category-create', async ({ api, form }) => (await api.post('/admin/categories', { name: trim(form.name), description: orNull(form.description), sortOrder: int(form, 'sortOrder', 'Ordem') ?? 0 }), reload())),
  A('admin-category-save', async ({ api, form, data }) => (await api.patch(`/admin/categories/${path(data.id ?? '')}`, { name: trim(form.name), description: orNull(form.description), sortOrder: int(form, 'sortOrder', 'Ordem') ?? 0, isActive: form.isActive === 'on' }), { message: 'Categoria salva.' })),
  A('admin-instructor-create', async ({ api, form }) => (await api.post('/admin/instructors', { name: trim(form.name), bio: orNull(form.bio), photoUrl: orNull(form.photoUrl) }), reload())),
  A('admin-instructor-save', async ({ api, form, data }) => (await api.patch(`/admin/instructors/${path(data.id ?? '')}`, { name: trim(form.name), bio: orNull(form.bio), photoUrl: orNull(form.photoUrl) }), { message: 'Instrutor salvo.' })),

  // Pedidos, matrículas, certificados, usuários
  A('admin-order-cancel', async ({ api, data }) => (await api.post(`/admin/orders/${path(data.id ?? '')}/cancel`), reload())),
  A('admin-order-refund', async ({ api, form, data }) => (await api.post(`/admin/orders/${path(data.id ?? '')}/refund`, orNull(form.reason) === null ? {} : { reason: trim(form.reason) }), reload())),
  A('enrollment-status', async ({ api, data }) => (await api.patch(`/admin/enrollments/${path(data.id ?? '')}`, { status: data.status }), reload())),
  A('admin-enrollment-grant', async ({ api, form }) => {
    const body: Record<string, unknown> = { userId: trim(form.userId), courseId: trim(form.courseId) };
    if (trim(form.accessType) !== '') body.accessType = form.accessType;
    const days = int(form, 'accessDays', 'Dias');
    if (days !== null && body.accessType === 'TEMPORARY') body.accessDays = days;
    await api.post('/admin/enrollments', body);
    return { message: 'Matrícula liberada.', reload: true };
  }),
  A('admin-cert-pdf', async ({ api, data }) => {
    const name = /^[A-Z0-9-]{1,40}$/.test(data.code ?? '') ? `certificado-${data.code}.pdf` : undefined;
    return { download: await api.download(`/admin/certificates/${path(data.id ?? '')}/pdf`, name) };
  }),
  A('admin-cert-revoke', async ({ api, form, data }) => (await api.post(`/admin/certificates/${path(data.id ?? '')}/revoke`, { reason: trim(form.reason) }), reload())),
  A('user-status', async ({ api, data }) => (await api.patch(`/users/${path(data.id ?? '')}/status`, { status: data.status }), reload())),
  A('user-role', async ({ api, form, data }) => (await api.patch(`/users/${path(data.id ?? '')}/role`, { role: form.role }), reload())),

  // Suporte ao aluno
  A('admin-support-reply', async ({ api, form, data }) => {
    const message = trim(form.message);
    if (message === '') throw clientError('Escreva a resposta.', { message: 'Escreva a resposta.' });
    await api.post(`/admin/support/tickets/${path(data.id ?? '')}/messages`, { message });
    return reload();
  }),
  A('admin-support-status', async ({ api, data }) => (await api.patch(`/admin/support/tickets/${path(data.id ?? '')}`, { status: data.status }), reload())),
]);
