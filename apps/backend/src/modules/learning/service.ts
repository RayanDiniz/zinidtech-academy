import { z } from 'zod';
import { forbidden, notFound } from '../../http/errors.ts';
import { validate } from '../../http/validate.ts';
import type { LearnerLesson, LearnerOutline, LearningRepository, ProgressOutcome } from '../../ports.ts';
import { computeProgress, type ProgressSummary } from './progress.ts';

export interface LearningDeps {
  learning: LearningRepository;
  now: () => Date;
}
export interface Learner {
  userId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_ACCESS = 'Você não tem acesso ativo a este curso.';
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

export function summarize(outline: LearnerOutline): ProgressSummary {
  const required = outline.modules.flatMap((m) => m.lessons).filter((l) => l.lesson.isRequired);
  return computeProgress(required.length, required.filter((l) => l.completedAt !== null).length);
}

/** Primeira aula ainda não concluída, na ordem do curso (onde o aluno deve retomar). */
function resumeLesson(outline: LearnerOutline): LearnerLesson | null {
  return outline.modules.flatMap((m) => m.lessons).find((l) => l.completedAt === null) ?? null;
}

export async function myCourses(deps: LearningDeps, who: Learner) {
  const items = await deps.learning.listActiveEnrollments(who.userId, deps.now());
  return items.map((e) => ({
    enrollmentId: e.id,
    courseId: e.courseId,
    course: e.course,
    access: { type: e.accessType, startedAt: e.startedAt.toISOString(), expiresAt: iso(e.expiresAt) },
    progress: computeProgress(e.required.total, e.required.completed),
  }));
}

export async function courseContent(deps: LearningDeps, who: Learner, slug: string) {
  const access = /^[a-z0-9-]{1,80}$/.test(slug) ? await deps.learning.findActiveEnrollmentBySlug(who.userId, slug, deps.now()) : null;
  if (access === null) throw forbidden(NO_ACCESS);
  const outline = await deps.learning.loadOutline(access.courseId, access.id);
  const resume = resumeLesson(outline);
  return {
    courseId: access.courseId,
    course: access.course,
    enrollment: { id: access.id, expiresAt: iso(access.expiresAt) },
    progress: summarize(outline),
    resumeLessonId: resume?.lesson.id ?? null,
    modules: outline.modules.map((m) => ({
      id: m.id,
      title: m.title,
      description: m.description,
      position: m.position,
      lessons: m.lessons.map((l) => ({
        id: l.lesson.id,
        title: l.lesson.title,
        type: l.lesson.type,
        durationSeconds: l.lesson.durationSeconds,
        isRequired: l.lesson.isRequired,
        position: l.lesson.position,
        completed: l.completedAt !== null,
        lastPositionSeconds: l.lastPositionSeconds,
      })),
    })),
  };
}

/** Aula + navegação (anterior/próxima, atravessando módulos). Sem referência de vídeo nem chave de arquivo. */
export async function getLesson(deps: LearningDeps, who: Learner, lessonId: string) {
  const found = UUID.test(lessonId) ? await deps.learning.findPublishedLesson(lessonId) : null;
  if (found === null) throw notFound('Aula não encontrada.');
  const enrollment = await deps.learning.findActiveEnrollment(who.userId, found.courseId, deps.now());
  if (enrollment === null) throw forbidden(NO_ACCESS);
  const outline = await deps.learning.loadOutline(found.courseId, enrollment.id);
  const flat = outline.modules.flatMap((m) => m.lessons);
  const idx = flat.findIndex((l) => l.lesson.id === lessonId);
  const here = flat[idx];
  if (here === undefined) throw notFound('Aula não encontrada.');
  const nav = (l: LearnerLesson | undefined) => (l === undefined ? null : { id: l.lesson.id, title: l.lesson.title });
  const l = here.lesson;
  return {
    id: l.id,
    title: l.title,
    description: l.description,
    type: l.type,
    content: l.content,
    durationSeconds: l.durationSeconds,
    isRequired: l.isRequired,
    /** A reprodução depende do provedor de vídeo privado, ainda não integrado: só informamos que há vídeo. */
    hasVideo: l.videoRef !== null,
    /** Download depende do armazenamento privado, ainda não integrado: só metadados. */
    attachments: l.attachments.map((a) => ({ id: a.id, name: a.name, mimeType: a.mimeType, sizeBytes: a.sizeBytes })),
    completed: here.completedAt !== null,
    lastPositionSeconds: here.lastPositionSeconds,
    module: { id: here.moduleId, title: here.moduleTitle },
    previous: nav(flat[idx - 1]),
    next: nav(flat[idx + 1]),
    progress: summarize(outline),
  };
}

const positionSchema = z.object({ positionSeconds: z.number().int().min(0).max(172_800) }).strict();

async function record(deps: LearningDeps, who: Learner, lessonId: string, positionSeconds: number | null, complete: boolean | null) {
  const found = UUID.test(lessonId) ? await deps.learning.findPublishedLesson(lessonId) : null;
  if (found === null) throw notFound('Aula não encontrada.');
  const enrollment = await deps.learning.findActiveEnrollment(who.userId, found.courseId, deps.now());
  if (enrollment === null) throw forbidden(NO_ACCESS);
  const dur = found.lesson.durationSeconds;
  // Posição além da duração conhecida é cortada na duração (player pode reportar um pouco além).
  const pos = positionSeconds === null ? null : dur !== null && dur > 0 ? Math.min(positionSeconds, dur) : positionSeconds;
  const outcome: ProgressOutcome = await deps.learning.record({ enrollmentId: enrollment.id, userId: who.userId, lessonId, positionSeconds: pos, complete });
  if (outcome === 'no_access') throw forbidden(NO_ACCESS);
  if (outcome === 'no_lesson') throw notFound('Aula não encontrada.');
  const outline = await deps.learning.loadOutline(found.courseId, enrollment.id);
  const here = outline.modules.flatMap((m) => m.lessons).find((l) => l.lesson.id === lessonId);
  return { lessonId, completed: here?.completedAt != null, lastPositionSeconds: here?.lastPositionSeconds ?? 0, progress: summarize(outline) };
}

export const savePosition = (deps: LearningDeps, who: Learner, lessonId: string, body: unknown) =>
  record(deps, who, lessonId, validate(positionSchema, body).positionSeconds, null);
export const completeLesson = (deps: LearningDeps, who: Learner, lessonId: string) => record(deps, who, lessonId, null, true);
export const reopenLesson = (deps: LearningDeps, who: Learner, lessonId: string) => record(deps, who, lessonId, null, false);
