import { ok } from '../../http/envelope.ts';
import type { Principal, Route } from '../../http/types.ts';
import { completeLesson, courseContent, getLesson, myCourses, reopenLesson, savePosition, type LearningDeps } from './service.ts';
import { REQUIRED_PERCENT } from './progress.ts';

const P = (c: { principal?: Principal }): Principal => c.principal as Principal;
const LESSON = { name: 'id', in: 'path' as const, description: 'UUID da aula', required: true, schema: { type: 'string', format: 'uuid' } };
const AUTH = [{ status: 401, description: 'Não autenticado' }];
const NOACCESS = { status: 403, description: 'Sem matrícula ativa (ou expirada) neste curso' };

export function learningRoutes(deps: LearningDeps): Route[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/me/courses',
      operationId: 'learningMyCourses',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Meus cursos (matrículas ativas) com o progresso',
        description: `Só matrículas ativas e dentro da validade. \`progress.percent\` é calculado no servidor sobre as aulas **obrigatórias publicadas**; \`eligibleForExam\` fica verdadeiro a partir de ${REQUIRED_PERCENT}%.`,
        tags: ['Aprendizado'],
        responses: [{ status: 200, description: 'Lista (pode ser vazia)' }, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await myCourses(deps, P(ctx)), 'Meus cursos') }),
    },
    {
      method: 'GET',
      path: '/api/v1/me/courses/:slug',
      operationId: 'learningCourseContent',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Conteúdo do curso para o aluno matriculado',
        description: 'Módulos e aulas publicados, em ordem, com o que já foi concluído, o progresso e a aula onde retomar. Não devolve referência de vídeo nem chave de arquivo.',
        tags: ['Aprendizado'],
        parameters: [{ name: 'slug', in: 'path', description: 'Endereço do curso', required: true, schema: { type: 'string' } }],
        responses: [{ status: 200, description: 'Conteúdo e progresso' }, NOACCESS, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await courseContent(deps, P(ctx), ctx.params.slug ?? ''), 'Conteúdo do curso') }),
    },
    {
      method: 'GET',
      path: '/api/v1/me/lessons/:id',
      operationId: 'learningGetLesson',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Aula (texto, descrição, anexos) com navegação anterior/próxima',
        description: 'Exige matrícula ativa no curso da aula. `hasVideo` indica que existe vídeo; a reprodução e o download de anexos dependem de provedores privados **ainda não integrados**.',
        tags: ['Aprendizado'],
        parameters: [LESSON],
        responses: [{ status: 200, description: 'Aula' }, NOACCESS, { status: 404, description: 'Aula inexistente ou não publicada' }, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await getLesson(deps, P(ctx), ctx.params.id ?? ''), 'Aula') }),
    },
    {
      method: 'PUT',
      path: '/api/v1/me/lessons/:id/progress',
      operationId: 'learningSavePosition',
      cors: 'frontends',
      auth: {},
      hasBody: true,
      doc: {
        summary: 'Registra que a aula foi iniciada e a posição atual',
        description: 'Idempotente: cria o registro de progresso na primeira chamada e atualiza a posição nas seguintes. Não conclui a aula.',
        tags: ['Aprendizado'],
        parameters: [LESSON],
        requestBody: { description: 'Posição em segundos', schema: { type: 'object', required: ['positionSeconds'], properties: { positionSeconds: { type: 'integer', minimum: 0, maximum: 172800 } } }, example: { positionSeconds: 95 } },
        responses: [{ status: 200, description: 'Progresso atualizado' }, { status: 422, description: 'Posição inválida' }, NOACCESS, { status: 404, description: 'Aula inexistente ou não publicada' }, ...AUTH],
      },
      handler: async (req, ctx) => ({ body: ok(await savePosition(deps, P(ctx), ctx.params.id ?? '', req.body), 'Progresso salvo') }),
    },
    {
      method: 'POST',
      path: '/api/v1/me/lessons/:id/complete',
      operationId: 'learningCompleteLesson',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Marca a aula como concluída',
        description: 'Idempotente: a data da primeira conclusão é mantida. Devolve o progresso recalculado no servidor.',
        tags: ['Aprendizado'],
        parameters: [LESSON],
        responses: [{ status: 200, description: 'Aula concluída; progresso recalculado' }, NOACCESS, { status: 404, description: 'Aula inexistente ou não publicada' }, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await completeLesson(deps, P(ctx), ctx.params.id ?? ''), 'Aula concluída') }),
    },
    {
      method: 'DELETE',
      path: '/api/v1/me/lessons/:id/complete',
      operationId: 'learningReopenLesson',
      cors: 'frontends',
      auth: {},
      doc: {
        summary: 'Desmarca a conclusão da aula',
        tags: ['Aprendizado'],
        parameters: [LESSON],
        responses: [{ status: 200, description: 'Conclusão removida; progresso recalculado' }, NOACCESS, { status: 404, description: 'Aula inexistente ou não publicada' }, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await reopenLesson(deps, P(ctx), ctx.params.id ?? ''), 'Conclusão removida') }),
    },
  ];
}
