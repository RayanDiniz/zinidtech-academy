import { randomUUID } from 'node:crypto';
import type {
  AttachmentRecord, CatalogRepository, CategoryRecord, CourseFilter, CourseRecord, CourseStatus, CourseWrite, InstructorRecord, LearnerEnrollment, LearnerLesson,
  LearnerOutline, LearningRepository, LessonRecord, LessonWrite, ModuleRecord, WriteOutcome,
} from '../../src/ports.ts';

export interface CourseRow extends CourseWrite {
  id: string;
  status: CourseStatus;
  publishedAt: Date | null;
  createdAt: Date;
}
interface ModRow { id: string; courseId: string; title: string; description: string | null; position: number }
interface LessonRow extends LessonWrite { id: string; moduleId: string; position: number }
export interface EnrollRow {
  id: string; userId: string; courseId: string; status: 'ACTIVE' | 'SUSPENDED' | 'EXPIRED' | 'CANCELLED'; accessType: 'LIFETIME' | 'TEMPORARY'; startedAt: Date; expiresAt: Date | null;
  source?: 'PAYMENT' | 'ADMIN'; grantedById?: string | null; orderItemId?: string | null; cancelledAt?: Date | null;
}
interface ProgRow { enrollmentId: string; lessonId: string; completedAt: Date | null; pos: number }

/** Armazenamento em memória que imita as regras do banco (testadas à parte no PostgreSQL real). */
export class FakeCatalogStore implements CatalogRepository, LearningRepository {
  clock: { t: number };
  categories: CategoryRecord[] = [];
  instructors: InstructorRecord[] = [];
  courses = new Map<string, CourseRow>();
  modules: ModRow[] = [];
  lessons: LessonRow[] = [];
  attachments: AttachmentRecord[] = [];
  enrollments: EnrollRow[] = [];
  progress: ProgRow[] = [];
  constructor(clock: { t: number }) {
    this.clock = clock;
  }
  private now = (): Date => new Date(this.clock.t);

  // --- apoio de teste
  seedCategory(name = 'Redes de computadores', slug = 'redes-de-computadores'): CategoryRecord {
    const c = { id: randomUUID(), slug, name, description: null, sortOrder: this.categories.length + 1, isActive: true };
    this.categories.push(c);
    return c;
  }
  enroll(userId: string, courseId: string, over: Partial<EnrollRow> = {}): EnrollRow {
    const e: EnrollRow = { id: randomUUID(), userId, courseId, status: 'ACTIVE', accessType: 'LIFETIME', startedAt: this.now(), expiresAt: null, ...over };
    this.enrollments.push(e);
    return e;
  }

  // --- CatalogRepository
  async listCategories({ includeInactive }: { includeInactive: boolean }) {
    return this.categories.filter((c) => includeInactive || c.isActive);
  }
  async createCategory(i: { slug: string; name: string; description: string | null; sortOrder: number }): Promise<WriteOutcome> {
    if (this.categories.some((c) => c.slug === i.slug)) return { kind: 'duplicate' };
    const c = { id: randomUUID(), isActive: true, ...i };
    this.categories.push(c);
    return { kind: 'ok', id: c.id };
  }
  async updateCategory(id: string, changes: Partial<CategoryRecord>): Promise<WriteOutcome> {
    const c = this.categories.find((x) => x.id === id);
    if (!c) return { kind: 'not_found' };
    Object.assign(c, changes);
    return { kind: 'ok', id };
  }
  async listInstructors() {
    return this.instructors;
  }
  async createInstructor(i: { name: string; bio: string | null; photoUrl: string | null }) {
    const x = { id: randomUUID(), ...i };
    this.instructors.push(x);
    return { id: x.id };
  }
  async updateInstructor(id: string, changes: Partial<InstructorRecord>): Promise<WriteOutcome> {
    const x = this.instructors.find((i) => i.id === id);
    if (!x) return { kind: 'not_found' };
    Object.assign(x, changes);
    return { kind: 'ok', id };
  }

  private toCourse(r: CourseRow): CourseRecord {
    const ls = this.lessons.filter((l) => l.status === 'PUBLISHED' && this.modules.find((m) => m.id === l.moduleId)?.courseId === r.id);
    const cat = this.categories.find((c) => c.id === r.categoryId) as CategoryRecord;
    return {
      id: r.id, slug: r.slug, title: r.title, shortDescription: r.shortDescription, description: r.description, level: r.level, workloadHours: r.workloadHours,
      priceCents: r.priceCents, currency: 'BRL', promo: r.promo, accessType: r.accessType, accessDays: r.accessDays, thumbnailUrl: r.thumbnailUrl, status: r.status,
      publishedAt: r.publishedAt, createdAt: r.createdAt, updatedAt: this.now(), category: { id: cat.id, slug: cat.slug, name: cat.name },
      instructor: this.instructors.find((i) => i.id === r.instructorId) ?? null, lessonCount: ls.length, durationSeconds: ls.reduce((s, l) => s + (l.durationSeconds ?? 0), 0),
    };
  }
  private lessonRecord(l: LessonRow): LessonRecord {
    return { ...l, attachments: this.attachments.filter((a) => a.lessonId === l.id) };
  }
  private moduleRecords(courseId: string, publishedOnly: boolean): ModuleRecord[] {
    return this.modules.filter((m) => m.courseId === courseId).sort((a, b) => a.position - b.position).map((m) => ({
      ...m,
      lessons: this.lessons.filter((l) => l.moduleId === m.id && (!publishedOnly || l.status === 'PUBLISHED')).sort((a, b) => a.position - b.position).map((l) => this.lessonRecord(l)),
    }));
  }
  private filtered(f: CourseFilter, publishedOnly: boolean): CourseRecord[] {
    let rows = [...this.courses.values()].filter((c) => (publishedOnly ? c.status === 'PUBLISHED' : f.status === undefined || c.status === f.status));
    if (f.level) rows = rows.filter((c) => c.level === f.level);
    if (f.categorySlug) rows = rows.filter((c) => this.categories.find((x) => x.id === c.categoryId)?.slug === f.categorySlug);
    if (f.categoryId) rows = rows.filter((c) => c.categoryId === f.categoryId);
    if (f.q) rows = rows.filter((c) => `${c.title} ${c.shortDescription}`.toLowerCase().includes((f.q as string).toLowerCase()));
    const key = { title: 'title', price: 'priceCents', publishedAt: 'publishedAt', createdAt: 'createdAt' }[f.sort.field] as keyof CourseRow;
    rows.sort((a, b) => {
      const av = a[key] as unknown, bv = b[key] as unknown;
      const cmp = av instanceof Date || bv instanceof Date ? ((av as Date | null)?.getTime() ?? 0) - ((bv as Date | null)?.getTime() ?? 0) : typeof av === 'number' ? (av as number) - (bv as number) : String(av).localeCompare(String(bv));
      return cmp * (f.sort.direction === 'asc' ? 1 : -1);
    });
    return rows.map((r) => this.toCourse(r));
  }
  async listPublishedCourses(f: CourseFilter, p: { skip: number; take: number }) {
    const all = this.filtered(f, true);
    return { items: all.slice(p.skip, p.skip + p.take), total: all.length };
  }
  async listCourses(f: CourseFilter, p: { skip: number; take: number }) {
    const all = this.filtered(f, false);
    return { items: all.slice(p.skip, p.skip + p.take), total: all.length };
  }
  async findPublishedCourseBySlug(slug: string) {
    const r = [...this.courses.values()].find((c) => c.slug === slug && c.status === 'PUBLISHED');
    return r ? { course: this.toCourse(r), modules: this.moduleRecords(r.id, true) } : null;
  }
  async findCourseById(id: string) {
    const r = this.courses.get(id);
    return r ? { course: this.toCourse(r), modules: this.moduleRecords(id, false) } : null;
  }
  private validRefs(d: CourseWrite): boolean {
    return this.categories.some((c) => c.id === d.categoryId) && (d.instructorId === null || this.instructors.some((i) => i.id === d.instructorId));
  }
  async createCourse(d: CourseWrite): Promise<WriteOutcome> {
    if ([...this.courses.values()].some((c) => c.slug === d.slug)) return { kind: 'duplicate' };
    if (!this.validRefs(d)) return { kind: 'bad_reference' };
    const id = randomUUID();
    this.courses.set(id, { ...d, id, status: 'DRAFT', publishedAt: null, createdAt: this.now() });
    return { kind: 'ok', id };
  }
  async updateCourse(id: string, d: CourseWrite): Promise<WriteOutcome> {
    const r = this.courses.get(id);
    if (!r) return { kind: 'not_found' };
    if (!this.validRefs(d)) return { kind: 'bad_reference' };
    Object.assign(r, d);
    return { kind: 'ok', id };
  }
  async setCourseStatus(id: string, status: CourseStatus, publishedAt: Date | null) {
    Object.assign(this.courses.get(id) ?? {}, { status, publishedAt });
  }
  async countPublishedLessons(courseId: string) {
    return this.lessons.filter((l) => l.status === 'PUBLISHED' && this.modules.find((m) => m.id === l.moduleId)?.courseId === courseId).length;
  }

  async findModule(id: string) {
    const m = this.modules.find((x) => x.id === id);
    return m ? { id: m.id, courseId: m.courseId } : null;
  }
  async addModule(courseId: string, i: { title: string; description: string | null }) {
    if (!this.courses.has(courseId)) return null;
    const pos = Math.max(0, ...this.modules.filter((m) => m.courseId === courseId).map((m) => m.position)) + 1;
    const m = { id: randomUUID(), courseId, position: pos, ...i };
    this.modules.push(m);
    return m.id;
  }
  async updateModule(id: string, changes: Partial<ModRow>) {
    const m = this.modules.find((x) => x.id === id);
    if (m) Object.assign(m, changes);
    return m !== undefined;
  }
  private hasProgress(lessonIds: string[]): boolean {
    return this.progress.some((p) => lessonIds.includes(p.lessonId));
  }
  async deleteModule(id: string) {
    const m = this.modules.find((x) => x.id === id);
    if (!m) return 'not_found' as const;
    const ids = this.lessons.filter((l) => l.moduleId === id).map((l) => l.id);
    if (this.hasProgress(ids)) return 'has_progress' as const;
    this.lessons = this.lessons.filter((l) => l.moduleId !== id);
    this.attachments = this.attachments.filter((a) => !ids.includes(a.lessonId));
    this.modules = this.modules.filter((x) => x.id !== id);
    return 'deleted' as const;
  }
  private reorder<T extends { id: string; position: number }>(items: T[], ids: string[]): 'ok' | 'mismatch' {
    if (items.length !== ids.length || new Set(ids).size !== ids.length || !ids.every((i) => items.some((x) => x.id === i))) return 'mismatch';
    ids.forEach((id, i) => ((items.find((x) => x.id === id) as T).position = i + 1));
    return 'ok';
  }
  async reorderModules(courseId: string, ids: string[]) {
    return this.courses.has(courseId) ? this.reorder(this.modules.filter((m) => m.courseId === courseId), ids) : ('not_found' as const);
  }

  async findLesson(id: string) {
    const l = this.lessons.find((x) => x.id === id);
    return l ? { lesson: this.lessonRecord(l), courseId: (this.modules.find((m) => m.id === l.moduleId) as ModRow).courseId } : null;
  }
  async addLesson(moduleId: string, i: LessonWrite) {
    if (!this.modules.some((m) => m.id === moduleId)) return null;
    const pos = Math.max(0, ...this.lessons.filter((l) => l.moduleId === moduleId).map((l) => l.position)) + 1;
    const l = { id: randomUUID(), moduleId, position: pos, ...i };
    this.lessons.push(l);
    return l.id;
  }
  async updateLesson(id: string, i: LessonWrite) {
    const l = this.lessons.find((x) => x.id === id);
    if (l) Object.assign(l, i);
    return l !== undefined;
  }
  async deleteLesson(id: string) {
    if (!this.lessons.some((l) => l.id === id)) return 'not_found' as const;
    if (this.hasProgress([id])) return 'has_progress' as const;
    this.lessons = this.lessons.filter((l) => l.id !== id);
    this.attachments = this.attachments.filter((a) => a.lessonId !== id);
    return 'deleted' as const;
  }
  async reorderLessons(moduleId: string, ids: string[]) {
    return this.modules.some((m) => m.id === moduleId) ? this.reorder(this.lessons.filter((l) => l.moduleId === moduleId), ids) : ('not_found' as const);
  }
  async addAttachment(lessonId: string, i: { name: string; storageKey: string; mimeType: string; sizeBytes: number }) {
    if (!this.lessons.some((l) => l.id === lessonId)) return null;
    const a = { id: randomUUID(), lessonId, createdAt: this.now(), ...i };
    this.attachments.push(a);
    return a;
  }
  async findAttachment(id: string) {
    const a = this.attachments.find((x) => x.id === id);
    if (!a) return null;
    const l = this.lessons.find((x) => x.id === a.lessonId) as LessonRow;
    return { attachment: a, courseId: (this.modules.find((m) => m.id === l.moduleId) as ModRow).courseId };
  }
  async deleteAttachment(id: string) {
    const n = this.attachments.length;
    this.attachments = this.attachments.filter((a) => a.id !== id);
    return this.attachments.length < n;
  }

  // --- LearningRepository
  private active(e: EnrollRow, now: Date): boolean {
    return e.status === 'ACTIVE' && (e.expiresAt === null || e.expiresAt.getTime() > now.getTime());
  }
  private requiredOf(courseId: string): LessonRow[] {
    return this.lessons.filter((l) => l.status === 'PUBLISHED' && l.isRequired && this.modules.find((m) => m.id === l.moduleId)?.courseId === courseId);
  }
  async listActiveEnrollments(userId: string, now: Date): Promise<LearnerEnrollment[]> {
    return this.enrollments.filter((e) => e.userId === userId && this.active(e, now)).map((e) => {
      const c = this.courses.get(e.courseId) as CourseRow;
      const req = this.requiredOf(e.courseId);
      const done = req.filter((l) => this.progress.some((p) => p.enrollmentId === e.id && p.lessonId === l.id && p.completedAt !== null)).length;
      return { id: e.id, courseId: e.courseId, accessType: e.accessType, startedAt: e.startedAt, expiresAt: e.expiresAt, course: { slug: c.slug, title: c.title, thumbnailUrl: c.thumbnailUrl, workloadHours: c.workloadHours }, required: { total: req.length, completed: done } };
    });
  }
  async findActiveEnrollment(userId: string, courseId: string, now: Date) {
    const e = this.enrollments.find((x) => x.userId === userId && x.courseId === courseId && this.active(x, now));
    return e ? { id: e.id, expiresAt: e.expiresAt } : null;
  }
  async findActiveEnrollmentBySlug(userId: string, slug: string, now: Date) {
    const e = this.enrollments.find((x) => x.userId === userId && this.courses.get(x.courseId)?.slug === slug && this.active(x, now));
    if (!e) return null;
    const c = this.courses.get(e.courseId) as CourseRow;
    return { id: e.id, courseId: e.courseId, expiresAt: e.expiresAt, course: { slug: c.slug, title: c.title } };
  }
  async loadOutline(courseId: string, enrollmentId: string): Promise<LearnerOutline> {
    return {
      courseId,
      modules: this.moduleRecords(courseId, true).filter((m) => m.lessons.length > 0).map((m) => ({
        id: m.id, title: m.title, description: m.description, position: m.position,
        lessons: m.lessons.map((l): LearnerLesson => {
          const p = this.progress.find((x) => x.enrollmentId === enrollmentId && x.lessonId === l.id);
          return { lesson: l, moduleId: m.id, moduleTitle: m.title, completedAt: p?.completedAt ?? null, lastPositionSeconds: p?.pos ?? 0 };
        }),
      })),
    };
  }
  async findPublishedLesson(lessonId: string) {
    const l = this.lessons.find((x) => x.id === lessonId && x.status === 'PUBLISHED');
    return l ? { lesson: this.lessonRecord(l), courseId: (this.modules.find((m) => m.id === l.moduleId) as ModRow).courseId } : null;
  }
  async record(i: { enrollmentId: string; userId: string; lessonId: string; positionSeconds: number | null; complete: boolean | null }) {
    const e = this.enrollments.find((x) => x.id === i.enrollmentId && x.userId === i.userId);
    if (!e || !this.active(e, this.now())) return 'no_access' as const;
    const l = this.lessons.find((x) => x.id === i.lessonId && x.status === 'PUBLISHED' && this.modules.find((m) => m.id === x.moduleId)?.courseId === e.courseId);
    if (!l) return 'no_lesson' as const;
    let p = this.progress.find((x) => x.enrollmentId === e.id && x.lessonId === l.id);
    if (!p) this.progress.push((p = { enrollmentId: e.id, lessonId: l.id, completedAt: null, pos: 0 }));
    if (i.positionSeconds !== null) p.pos = i.positionSeconds;
    if (i.complete === true) p.completedAt ??= this.now();
    if (i.complete === false) p.completedAt = null;
    return 'ok' as const;
  }
}
