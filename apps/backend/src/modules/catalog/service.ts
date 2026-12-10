import { conflict, notFound, validationError } from '../../http/errors.ts';
import { paginationMeta, parsePagination, type Pagination } from '../../http/pagination.ts';
import { validate } from '../../http/validate.ts';
import type { Logger } from '../../logger.ts';
import type { AuditLog, CatalogRepository, CourseFilter, CourseLevel, CourseStatus } from '../../ports.ts';
import { adminCourse, adminLesson, adminModule, adminAttachment, publicCourse, publicCourseDetail } from './dto.ts';
import {
  attachmentSchema, categoryPatchSchema, categorySchema, courseRuleErrors, createCourseSchema, createLessonSchema, instructorPatchSchema,
  instructorSchema, lessonPublishErrors, mergeCourse, mergeLesson, modulePatchSchema, moduleSchema, nz, reorderSchema, slugify,
  toCourseWrite, toLessonWrite, updateCourseSchema, updateLessonSchema,
} from './schema.ts';

export interface CatalogDeps {
  catalog: CatalogRepository;
  audit: AuditLog;
  log: Logger;
  now: () => Date;
}
export interface Actor {
  userId: string;
  ip?: string | null;
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const requireUuid = (id: string, what: string): string => {
  if (!UUID.test(id)) throw notFound(`${what} não encontrado(a).`);
  return id;
};

async function audit(deps: CatalogDeps, actor: Actor, action: string, entityType: string, entityId: string, metadata?: Record<string, string | number | boolean | null>): Promise<void> {
  try {
    await deps.audit.record({ actorUserId: actor.userId, action, entityType, entityId, ...(metadata ? { metadata } : {}), ip: actor.ip ?? null });
  } catch (err) {
    deps.log.error('audit.failed', { action, error: err instanceof Error ? err.name : 'desconhecido' });
  }
}

// --- Vitrine pública ---------------------------------------------------------

const SORTS: Record<string, CourseFilter['sort']> = {
  title: { field: 'title', direction: 'asc' },
  '-title': { field: 'title', direction: 'desc' },
  price: { field: 'price', direction: 'asc' },
  '-price': { field: 'price', direction: 'desc' },
  publishedAt: { field: 'publishedAt', direction: 'asc' },
  '-publishedAt': { field: 'publishedAt', direction: 'desc' },
  createdAt: { field: 'createdAt', direction: 'asc' },
  '-createdAt': { field: 'createdAt', direction: 'desc' },
};

export function parseCourseFilter(query: Record<string, string | string[] | undefined>, admin: boolean): CourseFilter {
  const errors: Record<string, string> = {};
  const f: CourseFilter = { sort: { field: admin ? 'createdAt' : 'publishedAt', direction: 'desc' } };
  const q = one(query.q)?.trim();
  if (q) (q.length > 100 ? (errors.q = 'Busca longa demais.') : (f.q = q));
  const level = one(query.level);
  if (level) (['BEGINNER', 'INTERMEDIATE', 'ADVANCED'].includes(level) ? (f.level = level as CourseLevel) : (errors.level = 'Nível inválido.'));
  const category = one(query.category);
  if (category) (/^[a-z0-9-]{1,80}$/.test(category) ? (f.categorySlug = category) : (errors.category = 'Categoria inválida.'));
  const sort = one(query.sort);
  if (sort) (SORTS[sort] !== undefined ? (f.sort = SORTS[sort] as CourseFilter['sort']) : (errors.sort = 'Ordenação inválida.'));
  if (admin) {
    const status = one(query.status);
    if (status) (['DRAFT', 'PUBLISHED', 'ARCHIVED'].includes(status) ? (f.status = status as CourseStatus) : (errors.status = 'Situação inválida.'));
  }
  if (Object.keys(errors).length > 0) throw validationError(errors);
  return f;
}

export async function listPublicCourses(deps: CatalogDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query, { pageSize: 12, maxPageSize: 50 });
  const r = await deps.catalog.listPublishedCourses(parseCourseFilter(query, false), p);
  const now = deps.now();
  return { items: r.items.map((c) => publicCourse(c, now)), meta: paginationMeta(p, r.total) };
}

export async function getPublicCourse(deps: CatalogDeps, slug: string) {
  const r = /^[a-z0-9-]{1,80}$/.test(slug) ? await deps.catalog.findPublishedCourseBySlug(slug) : null;
  if (r === null) throw notFound('Curso não encontrado.');
  return publicCourseDetail(r.course, r.modules, deps.now());
}

export async function listPublicCategories(deps: CatalogDeps) {
  return (await deps.catalog.listCategories({ includeInactive: false })).map((c) => ({ slug: c.slug, name: c.name, description: c.description }));
}

// --- Administração: categorias e instrutores ----------------------------------

export async function listAdminCategories(deps: CatalogDeps) {
  return deps.catalog.listCategories({ includeInactive: true });
}

export async function createCategory(deps: CatalogDeps, actor: Actor, body: unknown) {
  const b = validate(categorySchema, body);
  const slug = b.slug ?? slugify(b.name);
  if (slug === '') throw validationError({ name: 'Não foi possível gerar o endereço a partir do nome; informe `slug`.' });
  const r = await deps.catalog.createCategory({ slug, name: b.name, description: nz(b.description), sortOrder: b.sortOrder ?? 0 });
  if (r.kind === 'duplicate') throw conflict('Já existe uma categoria com este endereço (slug).');
  if (r.kind !== 'ok') throw notFound('Categoria não encontrada.');
  await audit(deps, actor, 'catalog.category_created', 'category', r.id);
  return { id: r.id, slug };
}

export async function updateCategory(deps: CatalogDeps, actor: Actor, id: string, body: unknown) {
  requireUuid(id, 'Categoria');
  const b = validate(categoryPatchSchema, body);
  if (Object.keys(b).length === 0) throw validationError({ body: 'Informe ao menos um campo para alterar.' });
  const changes = { ...b, ...(b.description !== undefined ? { description: nz(b.description) } : {}) };
  const r = await deps.catalog.updateCategory(id, changes as never);
  if (r.kind === 'not_found') throw notFound('Categoria não encontrada.');
  await audit(deps, actor, 'catalog.category_updated', 'category', id);
}

export const listInstructors = (deps: CatalogDeps) => deps.catalog.listInstructors();

export async function createInstructor(deps: CatalogDeps, actor: Actor, body: unknown) {
  const b = validate(instructorSchema, body);
  const r = await deps.catalog.createInstructor({ name: b.name, bio: nz(b.bio), photoUrl: nz(b.photoUrl) });
  await audit(deps, actor, 'catalog.instructor_created', 'instructor', r.id);
  return { id: r.id };
}

export async function updateInstructor(deps: CatalogDeps, actor: Actor, id: string, body: unknown) {
  requireUuid(id, 'Instrutor');
  const b = validate(instructorPatchSchema, body);
  if (Object.keys(b).length === 0) throw validationError({ body: 'Informe ao menos um campo para alterar.' });
  const changes = { ...(b.name !== undefined ? { name: b.name } : {}), ...(b.bio !== undefined ? { bio: nz(b.bio) } : {}), ...(b.photoUrl !== undefined ? { photoUrl: nz(b.photoUrl) } : {}) };
  const r = await deps.catalog.updateInstructor(id, changes);
  if (r.kind === 'not_found') throw notFound('Instrutor não encontrado.');
  await audit(deps, actor, 'catalog.instructor_updated', 'instructor', id);
}

// --- Administração: cursos -----------------------------------------------------

export async function listAdminCourses(deps: CatalogDeps, query: Record<string, string | string[] | undefined>) {
  const p = parsePagination(query);
  const f = parseCourseFilter(query, true);
  const cat = one(query.categoryId);
  if (cat) (UUID.test(cat) ? (f.categoryId = cat) : (() => { throw validationError({ categoryId: 'Identificador inválido.' }); })());
  const r = await deps.catalog.listCourses(f, p);
  const now = deps.now();
  return { items: r.items.map((c) => adminCourse(c, now)), meta: paginationMeta(p, r.total) };
}

export async function getAdminCourse(deps: CatalogDeps, id: string) {
  const r = await deps.catalog.findCourseById(requireUuid(id, 'Curso'));
  if (r === null) throw notFound('Curso não encontrado.');
  return { ...adminCourse(r.course, deps.now()), modules: r.modules.map(adminModule) };
}

function referenceErrors(): never {
  throw validationError({ categoryId: 'Categoria ou instrutor inexistente.' });
}

export async function createCourse(deps: CatalogDeps, actor: Actor, body: unknown) {
  const b = validate(createCourseSchema, body);
  const slug = b.slug ?? slugify(b.title);
  if (slug === '') throw validationError({ title: 'Não foi possível gerar o endereço a partir do título; informe `slug`.' });
  const w = toCourseWrite(b, slug);
  const rules = courseRuleErrors(w);
  if (Object.keys(rules).length > 0) throw validationError(rules);
  const r = await deps.catalog.createCourse(w);
  if (r.kind === 'duplicate') throw conflict('Já existe um curso com este endereço (slug). Informe outro em `slug`.');
  if (r.kind === 'bad_reference') return referenceErrors();
  if (r.kind !== 'ok') throw notFound('Curso não encontrado.');
  await audit(deps, actor, 'catalog.course_created', 'course', r.id);
  return { id: r.id, slug };
}

export async function updateCourse(deps: CatalogDeps, actor: Actor, id: string, body: unknown) {
  requireUuid(id, 'Curso');
  const patch = validate(updateCourseSchema, body);
  if (Object.keys(patch).length === 0) throw validationError({ body: 'Informe ao menos um campo para alterar.' });
  const cur = await deps.catalog.findCourseById(id);
  if (cur === null) throw notFound('Curso não encontrado.');
  const w = mergeCourse(cur.course, patch);
  const rules = courseRuleErrors(w);
  if (Object.keys(rules).length > 0) throw validationError(rules);
  const r = await deps.catalog.updateCourse(id, w);
  if (r.kind === 'bad_reference') return referenceErrors();
  if (r.kind === 'not_found') throw notFound('Curso não encontrado.');
  await audit(deps, actor, 'catalog.course_updated', 'course', id, { fields: Object.keys(patch).join(',') });
}

/** DRAFT/ARCHIVED → PUBLISHED exige ao menos uma aula publicada. Arquivar não retira o acesso de quem já está matriculado. */
export async function changeCourseStatus(deps: CatalogDeps, actor: Actor, id: string, target: 'PUBLISHED' | 'ARCHIVED' | 'DRAFT') {
  requireUuid(id, 'Curso');
  const cur = await deps.catalog.findCourseById(id);
  if (cur === null) throw notFound('Curso não encontrado.');
  const c = cur.course;
  if (c.status === target) throw conflict(`O curso já está ${target === 'PUBLISHED' ? 'publicado' : target === 'ARCHIVED' ? 'arquivado' : 'em rascunho'}.`);
  if (target === 'DRAFT' && c.status !== 'ARCHIVED') throw conflict('Só um curso arquivado volta para rascunho. Para tirar do ar, arquive.');
  if (target === 'PUBLISHED' && (await deps.catalog.countPublishedLessons(id)) === 0) {
    throw conflict('Publique ao menos uma aula antes de publicar o curso.');
  }
  const publishedAt = target === 'PUBLISHED' ? (c.publishedAt ?? deps.now()) : c.publishedAt;
  await deps.catalog.setCourseStatus(id, target, publishedAt);
  await audit(deps, actor, `catalog.course_${target.toLowerCase()}`, 'course', id, { from: c.status });
}

// --- Administração: módulos e aulas --------------------------------------------

async function courseOfModule(deps: CatalogDeps, moduleId: string) {
  const m = await deps.catalog.findModule(requireUuid(moduleId, 'Módulo'));
  if (m === null) throw notFound('Módulo não encontrado.');
  return m;
}

/** Um curso publicado nunca pode ficar sem aula publicada. */
async function assertKeepsPublishedLesson(deps: CatalogDeps, courseId: string, removing: { lessonIds: string[] }): Promise<void> {
  const full = await deps.catalog.findCourseById(courseId);
  if (full === null || full.course.status !== 'PUBLISHED') return;
  const remaining = full.modules.flatMap((m) => m.lessons).filter((l) => l.status === 'PUBLISHED' && !removing.lessonIds.includes(l.id)).length;
  if (remaining === 0) throw conflict('O curso está publicado e precisa ter ao menos uma aula publicada. Arquive o curso antes.');
}

export async function addModule(deps: CatalogDeps, actor: Actor, courseId: string, body: unknown) {
  const b = validate(moduleSchema, body);
  const id = await deps.catalog.addModule(requireUuid(courseId, 'Curso'), { title: b.title, description: nz(b.description) });
  if (id === null) throw notFound('Curso não encontrado.');
  await audit(deps, actor, 'catalog.module_created', 'module', id);
  return { id };
}

export async function updateModule(deps: CatalogDeps, actor: Actor, id: string, body: unknown) {
  const b = validate(modulePatchSchema, body);
  if (Object.keys(b).length === 0) throw validationError({ body: 'Informe ao menos um campo para alterar.' });
  const changes = { ...(b.title !== undefined ? { title: b.title } : {}), ...(b.description !== undefined ? { description: nz(b.description) } : {}) };
  if (!(await deps.catalog.updateModule(requireUuid(id, 'Módulo'), changes))) throw notFound('Módulo não encontrado.');
  await audit(deps, actor, 'catalog.module_updated', 'module', id);
}

export async function deleteModule(deps: CatalogDeps, actor: Actor, id: string) {
  const m = await courseOfModule(deps, id);
  const full = await deps.catalog.findCourseById(m.courseId);
  const lessonIds = full?.modules.find((x) => x.id === id)?.lessons.map((l) => l.id) ?? [];
  await assertKeepsPublishedLesson(deps, m.courseId, { lessonIds });
  const r = await deps.catalog.deleteModule(id);
  if (r === 'not_found') throw notFound('Módulo não encontrado.');
  if (r === 'has_progress') throw conflict('Este módulo tem aulas com progresso de alunos e não pode ser apagado. Despublique as aulas.');
  await audit(deps, actor, 'catalog.module_deleted', 'module', id);
}

export async function reorderModules(deps: CatalogDeps, actor: Actor, courseId: string, body: unknown) {
  const b = validate(reorderSchema, body);
  const r = await deps.catalog.reorderModules(requireUuid(courseId, 'Curso'), b.ids);
  if (r === 'not_found') throw notFound('Curso não encontrado.');
  if (r === 'mismatch') throw validationError({ ids: 'A lista deve conter exatamente todos os módulos do curso, sem repetir.' });
  await audit(deps, actor, 'catalog.modules_reordered', 'course', courseId);
}

export async function addLesson(deps: CatalogDeps, actor: Actor, moduleId: string, body: unknown) {
  const b = validate(createLessonSchema, body);
  const w = toLessonWrite(b);
  const rules = lessonPublishErrors(w, 0);
  if (Object.keys(rules).length > 0) throw validationError(rules);
  const id = await deps.catalog.addLesson(requireUuid(moduleId, 'Módulo'), w);
  if (id === null) throw notFound('Módulo não encontrado.');
  await audit(deps, actor, 'catalog.lesson_created', 'lesson', id);
  return { id };
}

export async function getAdminLesson(deps: CatalogDeps, id: string) {
  const r = await deps.catalog.findLesson(requireUuid(id, 'Aula'));
  if (r === null) throw notFound('Aula não encontrada.');
  return adminLesson(r.lesson);
}

export async function updateLesson(deps: CatalogDeps, actor: Actor, id: string, body: unknown) {
  requireUuid(id, 'Aula');
  const patch = validate(updateLessonSchema, body);
  if (Object.keys(patch).length === 0) throw validationError({ body: 'Informe ao menos um campo para alterar.' });
  const cur = await deps.catalog.findLesson(id);
  if (cur === null) throw notFound('Aula não encontrada.');
  const w = mergeLesson(cur.lesson, patch);
  const rules = lessonPublishErrors(w, cur.lesson.attachments.length);
  if (Object.keys(rules).length > 0) throw validationError(rules);
  if (cur.lesson.status === 'PUBLISHED' && w.status === 'DRAFT') await assertKeepsPublishedLesson(deps, cur.courseId, { lessonIds: [id] });
  if (!(await deps.catalog.updateLesson(id, w))) throw notFound('Aula não encontrada.');
  await audit(deps, actor, 'catalog.lesson_updated', 'lesson', id, { fields: Object.keys(patch).join(',') });
}

export async function deleteLesson(deps: CatalogDeps, actor: Actor, id: string) {
  const cur = await deps.catalog.findLesson(requireUuid(id, 'Aula'));
  if (cur === null) throw notFound('Aula não encontrada.');
  if (cur.lesson.status === 'PUBLISHED') await assertKeepsPublishedLesson(deps, cur.courseId, { lessonIds: [id] });
  const r = await deps.catalog.deleteLesson(id);
  if (r === 'not_found') throw notFound('Aula não encontrada.');
  if (r === 'has_progress') throw conflict('Esta aula tem progresso de alunos e não pode ser apagada. Despublique-a.');
  await audit(deps, actor, 'catalog.lesson_deleted', 'lesson', id);
}

export async function reorderLessons(deps: CatalogDeps, actor: Actor, moduleId: string, body: unknown) {
  const b = validate(reorderSchema, body);
  const r = await deps.catalog.reorderLessons(requireUuid(moduleId, 'Módulo'), b.ids);
  if (r === 'not_found') throw notFound('Módulo não encontrado.');
  if (r === 'mismatch') throw validationError({ ids: 'A lista deve conter exatamente todas as aulas do módulo, sem repetir.' });
  await audit(deps, actor, 'catalog.lessons_reordered', 'module', moduleId);
}

/** Só registra os metadados: não há envio de arquivo nem provedor de armazenamento nesta fase. */
export async function addAttachment(deps: CatalogDeps, actor: Actor, lessonId: string, body: unknown) {
  const b = validate(attachmentSchema, body);
  const a = await deps.catalog.addAttachment(requireUuid(lessonId, 'Aula'), b);
  if (a === null) throw notFound('Aula não encontrada.');
  await audit(deps, actor, 'catalog.attachment_added', 'lesson', lessonId, { attachmentId: a.id });
  return adminAttachment(a);
}

export async function deleteAttachment(deps: CatalogDeps, actor: Actor, id: string) {
  const found = await deps.catalog.findAttachment(requireUuid(id, 'Anexo'));
  if (found === null) throw notFound('Anexo não encontrado.');
  const lesson = await deps.catalog.findLesson(found.attachment.lessonId);
  if (lesson !== null && lesson.lesson.type === 'FILE' && lesson.lesson.status === 'PUBLISHED' && lesson.lesson.attachments.length <= 1) {
    throw conflict('Aula de arquivo publicada precisa de ao menos um anexo. Despublique a aula antes.');
  }
  if (!(await deps.catalog.deleteAttachment(id))) throw notFound('Anexo não encontrado.');
  await audit(deps, actor, 'catalog.attachment_removed', 'lesson', found.attachment.lessonId, { attachmentId: id });
}

export type { Pagination };
