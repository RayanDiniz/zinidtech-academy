import { z } from 'zod';
import type { CourseRecord, CourseWrite, LessonRecord, LessonWrite } from '../../ports.ts';

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** "Programação Web" → "programacao-web" (sem acentos, só letras minúsculas, números e hífens). */
export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

const slug = z.string().max(80).regex(SLUG_RE, 'Use letras minúsculas, números e hífens (ex.: redes-basico).');
const name = (min: number, max: number) => z.string().trim().min(min).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const httpsUrl = z.string().trim().max(500).url().refine((u) => u.startsWith('https://'), 'Use uma URL https.');
const when = z.string().datetime({ offset: true }).nullable().optional();

const promo = z
  .object({ priceCents: z.number().int().min(0).max(10_000_000), startsAt: when, endsAt: when })
  .strict();

const courseShape = {
  title: name(3, 150),
  shortDescription: name(10, 300),
  description: optText(20000),
  categoryId: z.string().uuid(),
  instructorId: z.string().uuid().nullable().optional(),
  level: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED']).optional(),
  workloadHours: z.number().int().min(1).max(2000),
  priceCents: z.number().int().min(0).max(10_000_000),
  promo: promo.nullable().optional(),
  accessType: z.enum(['LIFETIME', 'TEMPORARY']).optional(),
  accessDays: z.number().int().min(1).max(3650).nullable().optional(),
  thumbnailUrl: httpsUrl.nullable().optional(),
};

export const createCourseSchema = z.object({ ...courseShape, slug: slug.optional() }).strict();
/** O endereço (slug) não muda depois de criado: links e matrículas dependem dele. */
export const updateCourseSchema = z.object(courseShape).partial().strict();
export type CourseBody = z.infer<typeof createCourseSchema>;
export type CoursePatch = z.infer<typeof updateCourseSchema>;

const nz = (v: string | null | undefined): string | null => (v === undefined || v === null || v.trim() === '' ? null : v.trim());
const date = (v: string | null | undefined): Date | null => (v === undefined || v === null ? null : new Date(v));

export function toCourseWrite(b: CourseBody, slugValue: string): CourseWrite {
  const accessType = b.accessType ?? 'LIFETIME';
  return {
    slug: slugValue,
    title: b.title,
    shortDescription: b.shortDescription,
    description: nz(b.description),
    categoryId: b.categoryId,
    instructorId: b.instructorId ?? null,
    level: b.level ?? 'BEGINNER',
    workloadHours: b.workloadHours,
    priceCents: b.priceCents,
    promo: b.promo ? { priceCents: b.promo.priceCents, startsAt: date(b.promo.startsAt), endsAt: date(b.promo.endsAt) } : null,
    accessType,
    accessDays: b.accessDays ?? null,
    thumbnailUrl: nz(b.thumbnailUrl),
  };
}

export function mergeCourse(cur: CourseRecord, p: CoursePatch): CourseWrite {
  const accessType = p.accessType ?? cur.accessType;
  let accessDays = p.accessDays !== undefined ? p.accessDays : cur.accessDays;
  // Passar para vitalício sem informar prazo limpa o prazo antigo.
  if (accessType === 'LIFETIME' && p.accessDays === undefined) accessDays = null;
  return {
    slug: cur.slug,
    title: p.title ?? cur.title,
    shortDescription: p.shortDescription ?? cur.shortDescription,
    description: p.description !== undefined ? nz(p.description) : cur.description,
    categoryId: p.categoryId ?? cur.category.id,
    instructorId: p.instructorId !== undefined ? p.instructorId : (cur.instructor?.id ?? null),
    level: p.level ?? cur.level,
    workloadHours: p.workloadHours ?? cur.workloadHours,
    priceCents: p.priceCents ?? cur.priceCents,
    promo:
      p.promo === undefined
        ? cur.promo
        : p.promo === null
          ? null
          : { priceCents: p.promo.priceCents, startsAt: date(p.promo.startsAt), endsAt: date(p.promo.endsAt) },
    accessType,
    accessDays,
    thumbnailUrl: p.thumbnailUrl !== undefined ? nz(p.thumbnailUrl) : cur.thumbnailUrl,
  };
}

/** Regras que envolvem mais de um campo (o banco também as garante; aqui a mensagem é por campo). */
export function courseRuleErrors(w: CourseWrite): Record<string, string> {
  const e: Record<string, string> = {};
  if (w.accessType === 'LIFETIME' && w.accessDays !== null) e.accessDays = 'Acesso vitalício não tem prazo.';
  if (w.accessType === 'TEMPORARY' && w.accessDays === null) e.accessDays = 'Informe o prazo em dias (ex.: 30, 90, 180, 365 ou personalizado).';
  if (w.promo !== null) {
    if (w.promo.priceCents >= w.priceCents) e['promo.priceCents'] = 'O preço promocional deve ser menor que o preço do curso.';
    if (w.promo.startsAt !== null && w.promo.endsAt !== null && w.promo.endsAt.getTime() <= w.promo.startsAt.getTime()) e['promo.endsAt'] = 'O fim da promoção deve ser depois do início.';
  }
  return e;
}

const videoRef = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((v) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(v), 'Informe a referência privada do vídeo no provedor, não uma URL pública.');

const lessonShape = {
  title: name(2, 150),
  description: optText(5000),
  type: z.enum(['VIDEO', 'TEXT', 'FILE']).optional(),
  videoRef: videoRef.nullable().optional(),
  content: optText(100_000),
  durationSeconds: z.number().int().min(0).max(43_200).nullable().optional(),
  isFreePreview: z.boolean().optional(),
  isRequired: z.boolean().optional(),
  status: z.enum(['DRAFT', 'PUBLISHED']).optional(),
};
export const createLessonSchema = z.object(lessonShape).strict();
export const updateLessonSchema = z.object(lessonShape).partial().strict();
export type LessonBody = z.infer<typeof createLessonSchema>;
export type LessonPatch = z.infer<typeof updateLessonSchema>;

export function toLessonWrite(b: LessonBody): LessonWrite {
  return {
    title: b.title,
    description: nz(b.description),
    type: b.type ?? 'VIDEO',
    videoRef: nz(b.videoRef),
    content: nz(b.content),
    durationSeconds: b.durationSeconds ?? null,
    isFreePreview: b.isFreePreview ?? false,
    isRequired: b.isRequired ?? true,
    status: b.status ?? 'DRAFT',
  };
}

export function mergeLesson(cur: LessonRecord, p: LessonPatch): LessonWrite {
  return {
    title: p.title ?? cur.title,
    description: p.description !== undefined ? nz(p.description) : cur.description,
    type: p.type ?? cur.type,
    videoRef: p.videoRef !== undefined ? nz(p.videoRef) : cur.videoRef,
    content: p.content !== undefined ? nz(p.content) : cur.content,
    durationSeconds: p.durationSeconds !== undefined ? p.durationSeconds : cur.durationSeconds,
    isFreePreview: p.isFreePreview ?? cur.isFreePreview,
    isRequired: p.isRequired ?? cur.isRequired,
    status: p.status ?? cur.status,
  };
}

/** Para PUBLICAR, a aula precisa ter o conteúdo do seu tipo. */
export function lessonPublishErrors(w: LessonWrite, attachmentCount: number): Record<string, string> {
  const e: Record<string, string> = {};
  if (w.status !== 'PUBLISHED') return e;
  if (w.type === 'VIDEO' && w.videoRef === null) e.videoRef = 'Aula de vídeo precisa da referência do vídeo para ser publicada.';
  if (w.type === 'TEXT' && w.content === null) e.content = 'Aula de texto precisa de conteúdo para ser publicada.';
  if (w.type === 'FILE' && attachmentCount === 0) e.status = 'Aula de arquivo precisa de ao menos um anexo para ser publicada.';
  return e;
}

export const attachmentSchema = z
  .object({
    name: name(1, 150),
    storageKey: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .refine((k) => !k.startsWith('/') && !k.split('/').includes('..'), 'Chave de armazenamento inválida.'),
    mimeType: z.string().trim().max(100).regex(/^[a-z]+\/[a-z0-9.+-]+$/i, 'Tipo de arquivo inválido (ex.: application/pdf).'),
    sizeBytes: z.number().int().min(0).max(524_288_000),
  })
  .strict();

export const reorderSchema = z.object({ ids: z.array(z.string().uuid()).max(500) }).strict();
export const moduleSchema = z.object({ title: name(2, 150), description: optText(2000) }).strict();
export const modulePatchSchema = moduleSchema.partial().strict();

export const categorySchema = z.object({ slug: slug.optional(), name: name(2, 80), description: optText(500), sortOrder: z.number().int().min(0).max(1000).optional() }).strict();
export const categoryPatchSchema = z.object({ name: name(2, 80), description: optText(500), sortOrder: z.number().int().min(0).max(1000), isActive: z.boolean() }).partial().strict();
export const instructorSchema = z.object({ name: name(2, 120), bio: optText(2000), photoUrl: httpsUrl.nullable().optional() }).strict();
export const instructorPatchSchema = instructorSchema.partial().strict();

export { nz };
