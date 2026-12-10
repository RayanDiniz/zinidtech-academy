import type { PrismaClient } from '@prisma/client';
import type {
  AttachmentRecord, CatalogRepository, CategoryRecord, CourseFilter, CourseRecord, CourseWrite, InstructorRecord, LearnerEnrollment, LearnerLesson,
  LearnerOutline, LearningRepository, LessonRecord, LessonWrite, ModuleRecord, ProgressOutcome,
} from '../../ports.ts';

/**
 * Repositórios do catálogo e do aprendizado.
 * Posição de módulos/aulas, reordenação e registro de progresso são funções PL/pgSQL da migração
 * `20260103000000_catalog` (testadas em PostgreSQL real); aqui só as chamamos.
 * Ainda não foram executados através do Prisma Client neste ambiente (ver docs/COURSES.md).
 */

const errCode = (e: unknown): string | undefined => (typeof e === 'object' && e !== null ? ((e as { code?: string }).code) : undefined);
const errText = (e: unknown): string => {
  if (typeof e !== 'object' || e === null) return '';
  const x = e as { message?: unknown; meta?: unknown };
  return `${String(x.message ?? '')} ${JSON.stringify(x.meta ?? {})}`;
};

const INSTRUCTOR = { id: true, name: true, bio: true, photoUrl: true } as const;
const COURSE_SELECT = {
  id: true, slug: true, title: true, shortDescription: true, description: true, level: true, workloadHours: true, priceCents: true, currency: true,
  promoPriceCents: true, promoStartsAt: true, promoEndsAt: true, accessType: true, accessDays: true, thumbnailUrl: true, status: true, publishedAt: true,
  createdAt: true, updatedAt: true,
  category: { select: { id: true, slug: true, name: true } },
  instructor: { select: INSTRUCTOR },
  modules: { select: { lessons: { where: { status: 'PUBLISHED' as const }, select: { durationSeconds: true } } } },
} as const;

interface CourseRow {
  id: string; slug: string; title: string; shortDescription: string; description: string | null; level: CourseRecord['level']; workloadHours: number;
  priceCents: number; currency: string; promoPriceCents: number | null; promoStartsAt: Date | null; promoEndsAt: Date | null; accessType: CourseRecord['accessType'];
  accessDays: number | null; thumbnailUrl: string | null; status: CourseRecord['status']; publishedAt: Date | null; createdAt: Date; updatedAt: Date;
  category: { id: string; slug: string; name: string }; instructor: InstructorRecord | null; modules: { lessons: { durationSeconds: number | null }[] }[];
}

const toCourse = (r: CourseRow): CourseRecord => {
  const lessons = r.modules.flatMap((m) => m.lessons);
  return {
    id: r.id, slug: r.slug, title: r.title, shortDescription: r.shortDescription, description: r.description, level: r.level, workloadHours: r.workloadHours,
    priceCents: r.priceCents, currency: r.currency.trim(),
    promo: r.promoPriceCents === null ? null : { priceCents: r.promoPriceCents, startsAt: r.promoStartsAt, endsAt: r.promoEndsAt },
    accessType: r.accessType, accessDays: r.accessDays, thumbnailUrl: r.thumbnailUrl, status: r.status, publishedAt: r.publishedAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
    category: r.category, instructor: r.instructor,
    lessonCount: lessons.length, durationSeconds: lessons.reduce((s, l) => s + (l.durationSeconds ?? 0), 0),
  };
};

interface AttachmentRow { id: string; lessonId: string; name: string; storageKey: string; mimeType: string; sizeBytes: bigint | number; createdAt: Date }
const toAttachment = (a: AttachmentRow): AttachmentRecord => ({ id: a.id, lessonId: a.lessonId, name: a.name, storageKey: a.storageKey, mimeType: a.mimeType, sizeBytes: Number(a.sizeBytes), createdAt: a.createdAt });

interface LessonRow {
  id: string; moduleId: string; title: string; description: string | null; type: LessonRecord['type']; videoRef: string | null; content: string | null;
  durationSeconds: number | null; isFreePreview: boolean; isRequired: boolean; position: number; status: LessonRecord['status']; attachments: AttachmentRow[];
}
const toLesson = (l: LessonRow): LessonRecord => ({
  id: l.id, moduleId: l.moduleId, title: l.title, description: l.description, type: l.type, videoRef: l.videoRef, content: l.content, durationSeconds: l.durationSeconds,
  isFreePreview: l.isFreePreview, isRequired: l.isRequired, position: l.position, status: l.status, attachments: l.attachments.map(toAttachment),
});

const LESSON_SELECT = {
  id: true, moduleId: true, title: true, description: true, type: true, videoRef: true, content: true, durationSeconds: true, isFreePreview: true, isRequired: true,
  position: true, status: true, attachments: { orderBy: { createdAt: 'asc' as const }, select: { id: true, lessonId: true, name: true, storageKey: true, mimeType: true, sizeBytes: true, createdAt: true } },
} as const;

function courseWhere(f: CourseFilter, publishedOnly: boolean) {
  return {
    ...(publishedOnly ? { status: 'PUBLISHED' as const } : f.status !== undefined ? { status: f.status } : {}),
    ...(f.level !== undefined ? { level: f.level } : {}),
    ...(f.categorySlug !== undefined ? { category: { slug: f.categorySlug } } : {}),
    ...(f.categoryId !== undefined ? { categoryId: f.categoryId } : {}),
    ...(f.q !== undefined ? { OR: [{ title: { contains: f.q, mode: 'insensitive' as const } }, { shortDescription: { contains: f.q, mode: 'insensitive' as const } }] } : {}),
  };
}
const SORT_FIELD = { title: 'title', price: 'priceCents', publishedAt: 'publishedAt', createdAt: 'createdAt' } as const;

const courseData = (d: CourseWrite) => ({
  title: d.title, shortDescription: d.shortDescription, description: d.description, categoryId: d.categoryId, instructorId: d.instructorId, level: d.level,
  workloadHours: d.workloadHours, priceCents: d.priceCents, promoPriceCents: d.promo?.priceCents ?? null, promoStartsAt: d.promo?.startsAt ?? null, promoEndsAt: d.promo?.endsAt ?? null,
  accessType: d.accessType, accessDays: d.accessDays, thumbnailUrl: d.thumbnailUrl,
});

export function createCatalogRepository(prisma: PrismaClient): CatalogRepository {
  const loadFull = async (where: { id?: string; slug?: string; status?: 'PUBLISHED' }, publishedLessonsOnly: boolean) => {
    const row = await prisma.course.findFirst({
      where,
      select: {
        ...COURSE_SELECT,
        modules: { orderBy: { position: 'asc' }, select: { id: true, courseId: true, title: true, description: true, position: true, lessons: { ...(publishedLessonsOnly ? { where: { status: 'PUBLISHED' as const } } : {}), orderBy: { position: 'asc' }, select: LESSON_SELECT } } },
      },
    });
    if (row === null) return null;
    const modules = (row.modules as unknown as (Omit<ModuleRecord, 'lessons'> & { lessons: LessonRow[] })[]).map((m) => ({ ...m, lessons: m.lessons.map(toLesson) }));
    const course = toCourse({ ...(row as unknown as CourseRow), modules: modules.map((m) => ({ lessons: m.lessons.filter((l) => l.status === 'PUBLISHED').map((l) => ({ durationSeconds: l.durationSeconds })) })) });
    return { course, modules };
  };
  const list = async (f: CourseFilter, p: { skip: number; take: number }, publishedOnly: boolean) => {
    const where = courseWhere(f, publishedOnly);
    const [rows, total] = await Promise.all([
      prisma.course.findMany({ where, orderBy: [{ [SORT_FIELD[f.sort.field]]: f.sort.direction }, { id: 'asc' }], skip: p.skip, take: p.take, select: COURSE_SELECT }),
      prisma.course.count({ where }),
    ]);
    return { items: (rows as unknown as CourseRow[]).map(toCourse), total };
  };
  const callBool = async (rows: Promise<{ r: boolean | null }[]>): Promise<'ok' | 'not_found' | 'mismatch'> => {
    try {
      return (await rows)[0]?.r === true ? 'ok' : 'not_found';
    } catch (e) {
      if (errText(e).includes('catalog_reorder_mismatch')) return 'mismatch';
      throw e;
    }
  };
  const removal = async (op: () => Promise<unknown>): Promise<'deleted' | 'not_found' | 'has_progress'> => {
    try {
      await op();
      return 'deleted';
    } catch (e) {
      if (errCode(e) === 'P2025') return 'not_found';
      if (errText(e).includes('lesson_has_progress')) return 'has_progress';
      throw e;
    }
  };

  return {
    async listCategories({ includeInactive }) {
      const rows = await prisma.category.findMany({ where: includeInactive ? {} : { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
      return rows as CategoryRecord[];
    },
    async createCategory(input) {
      try {
        const c = await prisma.category.create({ data: input, select: { id: true } });
        return { kind: 'ok', id: c.id };
      } catch (e) {
        if (errCode(e) === 'P2002') return { kind: 'duplicate' };
        throw e;
      }
    },
    async updateCategory(id, changes) {
      try {
        await prisma.category.update({ where: { id }, data: changes });
        return { kind: 'ok', id };
      } catch (e) {
        if (errCode(e) === 'P2025') return { kind: 'not_found' };
        throw e;
      }
    },
    async listInstructors() {
      return (await prisma.instructor.findMany({ orderBy: { name: 'asc' }, select: INSTRUCTOR })) as InstructorRecord[];
    },
    async createInstructor(input) {
      return prisma.instructor.create({ data: input, select: { id: true } });
    },
    async updateInstructor(id, changes) {
      try {
        await prisma.instructor.update({ where: { id }, data: changes });
        return { kind: 'ok', id };
      } catch (e) {
        if (errCode(e) === 'P2025') return { kind: 'not_found' };
        throw e;
      }
    },

    listPublishedCourses: (f, p) => list(f, p, true),
    listCourses: (f, p) => list(f, p, false),
    findPublishedCourseBySlug: (slug) => loadFull({ slug, status: 'PUBLISHED' }, true),
    findCourseById: (id) => loadFull({ id }, false),
    async createCourse(d) {
      try {
        const c = await prisma.course.create({ data: { slug: d.slug, ...courseData(d) }, select: { id: true } });
        return { kind: 'ok', id: c.id };
      } catch (e) {
        if (errCode(e) === 'P2002') return { kind: 'duplicate' };
        if (errCode(e) === 'P2003') return { kind: 'bad_reference' };
        throw e;
      }
    },
    async updateCourse(id, d) {
      try {
        await prisma.course.update({ where: { id }, data: courseData(d) });
        return { kind: 'ok', id };
      } catch (e) {
        if (errCode(e) === 'P2025') return { kind: 'not_found' };
        if (errCode(e) === 'P2003') return { kind: 'bad_reference' };
        throw e;
      }
    },
    async setCourseStatus(id, status, publishedAt) {
      await prisma.course.update({ where: { id }, data: { status, publishedAt } });
    },
    countPublishedLessons: (courseId) => prisma.lesson.count({ where: { status: 'PUBLISHED', module: { courseId } } }),

    async findModule(id) {
      return prisma.courseModule.findUnique({ where: { id }, select: { id: true, courseId: true } });
    },
    async addModule(courseId, input) {
      const rows = await prisma.$queryRaw<{ id: string | null }[]>`SELECT catalog_add_module(${courseId}::uuid, ${input.title}::text, ${input.description}::text) AS id`;
      return rows[0]?.id ?? null;
    },
    async updateModule(id, changes) {
      try {
        await prisma.courseModule.update({ where: { id }, data: changes });
        return true;
      } catch (e) {
        if (errCode(e) === 'P2025') return false;
        throw e;
      }
    },
    deleteModule: (id) => removal(() => prisma.courseModule.delete({ where: { id } })),
    reorderModules: (courseId, ids) => callBool(prisma.$queryRaw<{ r: boolean | null }[]>`SELECT catalog_reorder_modules(${courseId}::uuid, ${ids}::uuid[]) AS r`),

    async findLesson(id) {
      const r = await prisma.lesson.findUnique({ where: { id }, select: { ...LESSON_SELECT, module: { select: { courseId: true } } } });
      if (r === null) return null;
      return { lesson: toLesson(r as unknown as LessonRow), courseId: (r as unknown as { module: { courseId: string } }).module.courseId };
    },
    async addLesson(moduleId, i) {
      const rows = await prisma.$queryRaw<{ id: string | null }[]>`
        SELECT catalog_add_lesson(${moduleId}::uuid, ${i.title}::text, ${i.description}::text, ${i.type}::lesson_type, ${i.videoRef}::text, ${i.content}::text,
                                  ${i.durationSeconds}::int, ${i.isFreePreview}::boolean, ${i.isRequired}::boolean) AS id`;
      const id = rows[0]?.id ?? null;
      if (id !== null && i.status === 'PUBLISHED') await prisma.lesson.update({ where: { id }, data: { status: 'PUBLISHED' } });
      return id;
    },
    async updateLesson(id, i) {
      try {
        await prisma.lesson.update({ where: { id }, data: { title: i.title, description: i.description, type: i.type, videoRef: i.videoRef, content: i.content, durationSeconds: i.durationSeconds, isFreePreview: i.isFreePreview, isRequired: i.isRequired, status: i.status } });
        return true;
      } catch (e) {
        if (errCode(e) === 'P2025') return false;
        throw e;
      }
    },
    deleteLesson: (id) => removal(() => prisma.lesson.delete({ where: { id } })),
    reorderLessons: (moduleId, ids) => callBool(prisma.$queryRaw<{ r: boolean | null }[]>`SELECT catalog_reorder_lessons(${moduleId}::uuid, ${ids}::uuid[]) AS r`),
    async addAttachment(lessonId, i) {
      try {
        const a = await prisma.lessonAttachment.create({ data: { lessonId, name: i.name, storageKey: i.storageKey, mimeType: i.mimeType, sizeBytes: BigInt(i.sizeBytes) } });
        return toAttachment(a as AttachmentRow);
      } catch (e) {
        if (errCode(e) === 'P2003') return null;
        throw e;
      }
    },
    async findAttachment(id) {
      const a = await prisma.lessonAttachment.findUnique({ where: { id }, include: { lesson: { select: { module: { select: { courseId: true } } } } } });
      if (a === null) return null;
      return { attachment: toAttachment(a as unknown as AttachmentRow), courseId: (a as unknown as { lesson: { module: { courseId: string } } }).lesson.module.courseId };
    },
    async deleteAttachment(id) {
      return (await removal(() => prisma.lessonAttachment.delete({ where: { id } }))) === 'deleted';
    },
  };
}

interface EnrollmentRow {
  id: string; course_id: string; access_type: 'LIFETIME' | 'TEMPORARY'; started_at: Date; expires_at: Date | null; slug: string; title: string;
  thumbnail_url: string | null; workload_hours: number; req_total: number; req_done: number;
}

export function createLearningRepository(prisma: PrismaClient): LearningRepository {
  const activeWhere = (now: Date) => ({ status: 'ACTIVE' as const, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });
  return {
    async listActiveEnrollments(userId, now): Promise<LearnerEnrollment[]> {
      const rows = await prisma.$queryRaw<EnrollmentRow[]>`
        SELECT e.id, e.course_id, e.access_type::text AS access_type, e.started_at, e.expires_at, c.slug, c.title, c.thumbnail_url, c.workload_hours,
          (SELECT count(*)::int FROM lessons l JOIN course_modules m ON m.id = l.module_id
            WHERE m.course_id = e.course_id AND l.status = 'PUBLISHED' AND l.is_required) AS req_total,
          (SELECT count(*)::int FROM lesson_progress p JOIN lessons l ON l.id = p.lesson_id JOIN course_modules m ON m.id = l.module_id
            WHERE p.enrollment_id = e.id AND p.completed_at IS NOT NULL AND m.course_id = e.course_id AND l.status = 'PUBLISHED' AND l.is_required) AS req_done
        FROM enrollments e JOIN courses c ON c.id = e.course_id
        WHERE e.user_id = ${userId}::uuid AND e.status = 'ACTIVE' AND (e.expires_at IS NULL OR e.expires_at > ${now}::timestamptz)
        ORDER BY e.started_at DESC`;
      return rows.map((r: EnrollmentRow) => ({
        id: r.id, courseId: r.course_id, accessType: r.access_type, startedAt: r.started_at, expiresAt: r.expires_at,
        course: { slug: r.slug, title: r.title, thumbnailUrl: r.thumbnail_url, workloadHours: r.workload_hours },
        required: { total: r.req_total, completed: r.req_done },
      }));
    },
    async findActiveEnrollment(userId, courseId, now) {
      return prisma.enrollment.findFirst({ where: { userId, courseId, ...activeWhere(now) }, select: { id: true, expiresAt: true } });
    },
    async findActiveEnrollmentBySlug(userId, courseSlug, now) {
      const r = await prisma.enrollment.findFirst({ where: { userId, course: { slug: courseSlug }, ...activeWhere(now) }, select: { id: true, courseId: true, expiresAt: true, course: { select: { slug: true, title: true } } } });
      return r;
    },
    async loadOutline(courseId, enrollmentId): Promise<LearnerOutline> {
      const [modules, progress] = await Promise.all([
        prisma.courseModule.findMany({
          where: { courseId }, orderBy: { position: 'asc' },
          select: { id: true, title: true, description: true, position: true, lessons: { where: { status: 'PUBLISHED' }, orderBy: { position: 'asc' }, select: LESSON_SELECT } },
        }),
        prisma.lessonProgress.findMany({ where: { enrollmentId }, select: { lessonId: true, completedAt: true, lastPositionSeconds: true } }),
      ]);
      const byLesson = new Map((progress as { lessonId: string; completedAt: Date | null; lastPositionSeconds: number }[]).map((p) => [p.lessonId, p]));
      return {
        courseId,
        modules: (modules as unknown as { id: string; title: string; description: string | null; position: number; lessons: LessonRow[] }[])
          .filter((m) => m.lessons.length > 0)
          .map((m) => ({
            id: m.id, title: m.title, description: m.description, position: m.position,
            lessons: m.lessons.map((l): LearnerLesson => ({ lesson: toLesson(l), moduleId: m.id, moduleTitle: m.title, completedAt: byLesson.get(l.id)?.completedAt ?? null, lastPositionSeconds: byLesson.get(l.id)?.lastPositionSeconds ?? 0 })),
          })),
      };
    },
    async findPublishedLesson(lessonId) {
      const r = await prisma.lesson.findFirst({ where: { id: lessonId, status: 'PUBLISHED' }, select: { ...LESSON_SELECT, module: { select: { courseId: true } } } });
      if (r === null) return null;
      return { lesson: toLesson(r as unknown as LessonRow), courseId: (r as unknown as { module: { courseId: string } }).module.courseId };
    },
    async record({ enrollmentId, userId, lessonId, positionSeconds, complete }): Promise<ProgressOutcome> {
      const rows = await prisma.$queryRaw<{ r: string }[]>`
        SELECT progress_record(${enrollmentId}::uuid, ${userId}::uuid, ${lessonId}::uuid, ${positionSeconds}::int, ${complete}::boolean) AS r`;
      const r = rows[0]?.r;
      return r === 'ok' || r === 'no_access' || r === 'no_lesson' ? r : 'no_lesson';
    },
  };
}

export type { LessonWrite };
