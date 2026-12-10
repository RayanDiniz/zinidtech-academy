import type { AttachmentRecord, CourseRecord, LessonRecord, ModuleRecord } from '../../ports.ts';
import { effectivePrice } from './pricing.ts';

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

const instructor = (c: CourseRecord) => (c.instructor === null ? null : { name: c.instructor.name, bio: c.instructor.bio, photoUrl: c.instructor.photoUrl });

/** Vitrine: só o que o visitante pode ver. Traz o `id` (UUID, que o pedido de compra exige) mas não traz referências de vídeo/arquivo nem a situação. */
export function publicCourse(c: CourseRecord, now: Date) {
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    shortDescription: c.shortDescription,
    level: c.level,
    workloadHours: c.workloadHours,
    price: effectivePrice(c, now),
    access: { type: c.accessType, days: c.accessDays },
    thumbnailUrl: c.thumbnailUrl,
    category: { slug: c.category.slug, name: c.category.name },
    instructor: instructor(c),
    lessonCount: c.lessonCount,
    durationSeconds: c.durationSeconds,
    publishedAt: iso(c.publishedAt),
  };
}

/** Programa do curso para o visitante: títulos e metadados, sem conteúdo, vídeo ou anexos. */
export function publicOutline(modules: ModuleRecord[]) {
  return modules
    .map((m) => ({
      title: m.title,
      description: m.description,
      position: m.position,
      lessons: m.lessons
        .filter((l) => l.status === 'PUBLISHED')
        .map((l) => ({ title: l.title, type: l.type, durationSeconds: l.durationSeconds, isFreePreview: l.isFreePreview, isRequired: l.isRequired, position: l.position })),
    }))
    .filter((m) => m.lessons.length > 0);
}

export function publicCourseDetail(c: CourseRecord, modules: ModuleRecord[], now: Date) {
  return { ...publicCourse(c, now), description: c.description, modules: publicOutline(modules) };
}

export function adminCourse(c: CourseRecord, now: Date) {
  return {
    id: c.id,
    slug: c.slug,
    title: c.title,
    shortDescription: c.shortDescription,
    description: c.description,
    status: c.status,
    level: c.level,
    workloadHours: c.workloadHours,
    priceCents: c.priceCents,
    currency: c.currency,
    promo: c.promo === null ? null : { priceCents: c.promo.priceCents, startsAt: iso(c.promo.startsAt), endsAt: iso(c.promo.endsAt) },
    effectivePrice: effectivePrice(c, now),
    access: { type: c.accessType, days: c.accessDays },
    thumbnailUrl: c.thumbnailUrl,
    category: c.category,
    instructor: c.instructor,
    lessonCount: c.lessonCount,
    durationSeconds: c.durationSeconds,
    publishedAt: iso(c.publishedAt),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export const adminAttachment = (a: AttachmentRecord) => ({ id: a.id, name: a.name, storageKey: a.storageKey, mimeType: a.mimeType, sizeBytes: a.sizeBytes, createdAt: a.createdAt.toISOString() });

export const adminLesson = (l: LessonRecord) => ({
  id: l.id,
  moduleId: l.moduleId,
  title: l.title,
  description: l.description,
  type: l.type,
  videoRef: l.videoRef,
  content: l.content,
  durationSeconds: l.durationSeconds,
  isFreePreview: l.isFreePreview,
  isRequired: l.isRequired,
  position: l.position,
  status: l.status,
  attachments: l.attachments.map(adminAttachment),
});

export const adminModule = (m: ModuleRecord) => ({ id: m.id, title: m.title, description: m.description, position: m.position, lessons: m.lessons.map(adminLesson) });
