import { ok } from '../../http/envelope.ts';
import type { ApiRequest, HandlerContext, HttpMethod, Principal, Route, RouteDoc } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import { REQUIRED_PERCENT } from '../learning/progress.ts';
import * as svc from './service.ts';
import type { Actor, ExamsDeps } from './service.ts';
import { DEFAULT_MAX_ATTEMPTS, DEFAULT_PASSING_GRADE, MAX_OPTIONS, MIN_OPTIONS } from './schema.ts';

const cors = 'frontends' as const;
const P = (c: { principal?: Principal }): Principal => c.principal as Principal;
const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: P(ctx).userId, ip: req.ip });
const uuidParam = (name: string, what: string) => ({ name, in: 'path' as const, description: `UUID ${what}`, required: true, schema: { type: 'string', format: 'uuid' } });
const AUTH = [{ status: 401, description: 'Não autenticado' }];
const ADMIN_COMMON = [...AUTH, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const NOACCESS = { status: 403, description: 'Sem matrícula ativa (ou expirada) neste curso' };
const prop = (type: string, description: string, extra: Record<string, unknown> = {}) => ({ type, description, ...extra });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', required, properties });

const examBody = {
  title: prop('string', 'Título (3 a 150)'),
  description: prop('string', 'Instruções exibidas ao aluno', { nullable: true }),
  passingGrade: prop('number', `Nota mínima de aprovação, de 0 a 10 (padrão ${DEFAULT_PASSING_GRADE})`),
  maxAttempts: prop('integer', `Limite de tentativas (padrão ${DEFAULT_MAX_ATTEMPTS}); \`null\` = ilimitado`, { nullable: true }),
  timeLimitMinutes: prop('integer', 'Tempo máximo por tentativa em minutos; `null` = sem limite', { nullable: true }),
};
const questionBody = obj(
  {
    statement: prop('string', 'Enunciado (3 a 2000)'),
    weight: prop('number', 'Peso na nota (0,01 a 100; padrão 1)'),
    options: { type: 'array', description: `De ${MIN_OPTIONS} a ${MAX_OPTIONS} alternativas, exatamente uma correta`, items: obj({ text: prop('string', 'Texto'), isCorrect: prop('boolean', 'Alternativa correta') }, ['text', 'isCorrect']) },
  },
  ['statement', 'options'],
);

interface AdminDef {
  method: HttpMethod;
  path: string;
  id: string;
  summary: string;
  description?: string;
  params?: RouteDoc['parameters'];
  body?: RouteDoc['requestBody'];
  ok: string;
  extra?: { status: number; description: string }[];
  status?: number;
  run: (req: ApiRequest, ctx: HandlerContext) => Promise<{ data: unknown; message: string }>;
}

export function adminExamRoutes(deps: ExamsDeps): Route[] {
  const def = (d: AdminDef): Route => ({
    method: d.method,
    path: `/api/v1/admin${d.path}`,
    operationId: d.id,
    cors,
    auth: { roles: ADMIN_ROLES },
    ...(d.body ? { hasBody: true } : {}),
    doc: {
      summary: d.summary,
      ...(d.description ? { description: d.description } : {}),
      tags: ['Avaliações (administração)'],
      ...(d.params ? { parameters: d.params } : {}),
      ...(d.body ? { requestBody: d.body } : {}),
      responses: [{ status: d.status ?? 200, description: d.ok }, ...(d.body ? BODY : []), ...(d.extra ?? []), ...ADMIN_COMMON],
    },
    handler: async (req, ctx) => {
      const r = await d.run(req, ctx);
      return { status: d.status ?? 200, body: ok(r.data, r.message) };
    },
  });
  const nf = (what: string) => ({ status: 404, description: `${what} não encontrado(a)` });
  const locked = { status: 409, description: 'Já há tentativas: conteúdo travado' };
  const course = [uuidParam('id', 'do curso')];
  const exam = [uuidParam('id', 'da avaliação')];
  const question = [uuidParam('id', 'da questão')];
  return [
    def({ method: 'GET', path: '/courses/:id/exam', id: 'adminGetExam', summary: 'Avaliação do curso, com questões, alternativas e gabarito', ok: 'Avaliação', params: course, extra: [nf('Curso ou avaliação')], run: async (_r, c) => ({ data: await svc.getAdminExam(deps, c.params.id ?? ''), message: 'Avaliação' }) }),
    def({ method: 'POST', path: '/courses/:id/exam', id: 'adminCreateExam', summary: 'Cria a avaliação do curso (nasce em rascunho)', description: `Um curso tem uma avaliação. Padrões: nota mínima ${DEFAULT_PASSING_GRADE}, ${DEFAULT_MAX_ATTEMPTS} tentativas, sem limite de tempo.`, status: 201, ok: 'Criada', params: course, extra: [nf('Curso'), { status: 409, description: 'O curso já tem avaliação' }], body: { description: 'Dados', schema: obj(examBody, ['title']), example: { title: 'Avaliação final', passingGrade: 7, maxAttempts: 3, timeLimitMinutes: 60 } }, run: async (r, c) => ({ data: await svc.createExam(deps, actor(r, c), c.params.id ?? '', r.body), message: 'Avaliação criada' }) }),
    def({ method: 'PATCH', path: '/exams/:id', id: 'adminUpdateExam', summary: 'Altera a avaliação', description: 'Depois da primeira tentativa, nota mínima e tempo limite não mudam (título, descrição e limite de tentativas continuam editáveis).', ok: 'Atualizada', params: exam, extra: [nf('Avaliação'), { status: 409, description: 'Há tentativas: nota mínima e tempo limite travados' }], body: { description: 'Campos a alterar', schema: obj(examBody) }, run: async (r, c) => (await svc.updateExam(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Avaliação atualizada' }) }),
    def({ method: 'POST', path: '/exams/:id/publish', id: 'adminPublishExam', summary: 'Publica a avaliação', description: `Exige ao menos uma questão e, em cada uma, de ${MIN_OPTIONS} a ${MAX_OPTIONS} alternativas com exatamente uma correta. Aparece para o aluno que tem ao menos ${REQUIRED_PERCENT}% das aulas obrigatórias.`, ok: 'Publicada', params: exam, extra: [nf('Avaliação'), { status: 409, description: 'Já publicada' }, { status: 422, description: 'Questões incompletas (meta.errors por questão)' }], run: async (r, c) => (await svc.setExamStatus(deps, actor(r, c), c.params.id ?? '', 'PUBLISHED'), { data: null, message: 'Avaliação publicada' }) }),
    def({ method: 'POST', path: '/exams/:id/unpublish', id: 'adminUnpublishExam', summary: 'Volta a avaliação para rascunho', description: 'Impede novas tentativas; quem já está fazendo uma tentativa pode terminá-la.', ok: 'Em rascunho', params: exam, extra: [nf('Avaliação'), { status: 409, description: 'Já está em rascunho' }], run: async (r, c) => (await svc.setExamStatus(deps, actor(r, c), c.params.id ?? '', 'DRAFT'), { data: null, message: 'Avaliação em rascunho' }) }),
    def({ method: 'POST', path: '/exams/:id/questions', id: 'adminAddQuestion', summary: 'Adiciona uma questão de múltipla escolha ao fim da prova', status: 201, ok: 'Questão criada (devolve a avaliação)', params: exam, extra: [nf('Avaliação'), locked], body: { description: 'Questão e alternativas', schema: questionBody }, run: async (r, c) => ({ data: await svc.addQuestion(deps, actor(r, c), c.params.id ?? '', r.body), message: 'Questão criada' }) }),
    def({ method: 'PUT', path: '/questions/:id', id: 'adminReplaceQuestion', summary: 'Substitui o enunciado, o peso e as alternativas de uma questão', ok: 'Questão atualizada (devolve a avaliação)', params: question, extra: [nf('Questão'), locked], body: { description: 'Questão e alternativas completas', schema: questionBody }, run: async (r, c) => ({ data: await svc.updateQuestion(deps, actor(r, c), c.params.id ?? '', r.body), message: 'Questão atualizada' }) }),
    def({ method: 'DELETE', path: '/questions/:id', id: 'adminDeleteQuestion', summary: 'Apaga uma questão', ok: 'Apagada', params: question, extra: [nf('Questão'), { status: 409, description: 'Há tentativas, ou é a última questão de uma prova publicada' }], run: async (r, c) => (await svc.deleteQuestion(deps, actor(r, c), c.params.id ?? ''), { data: null, message: 'Questão apagada' }) }),
  ];
}

export function examRoutes(deps: ExamsDeps): Route[] {
  const SLUG = { name: 'slug', in: 'path' as const, description: 'Endereço do curso', required: true, schema: { type: 'string' } };
  const ATTEMPT = uuidParam('id', 'da tentativa');
  return [
    {
      method: 'GET',
      path: '/api/v1/me/courses/:slug/exam',
      operationId: 'examsOverview',
      cors,
      auth: {},
      doc: {
        summary: 'Avaliação do curso: regras, elegibilidade e histórico de tentativas',
        description: `\`canStart\` exige ao menos ${REQUIRED_PERCENT}% das aulas obrigatórias (calculado no servidor) e tentativas restantes. \`reason\` explica quando não pode começar. Não devolve questões.`,
        tags: ['Avaliações'],
        parameters: [SLUG],
        responses: [{ status: 200, description: 'Resumo' }, NOACCESS, { status: 404, description: 'O curso não tem avaliação publicada' }, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await svc.examOverview(deps, P(ctx), ctx.params.slug ?? ''), 'Avaliação') }),
    },
    {
      method: 'POST',
      path: '/api/v1/me/courses/:slug/exam/attempts',
      operationId: 'examsStartAttempt',
      cors,
      auth: {},
      doc: {
        summary: 'Inicia (ou retoma) uma tentativa',
        description: 'Devolve as questões em ordem embaralhada, **sem** o gabarito. Se já há uma tentativa em andamento, ela é retomada (200); uma nova devolve 201. O embaralhamento é fixo por tentativa.',
        tags: ['Avaliações'],
        parameters: [SLUG],
        responses: [
          { status: 201, description: 'Nova tentativa iniciada' },
          { status: 200, description: 'Tentativa em andamento retomada' },
          NOACCESS,
          { status: 404, description: 'O curso não tem avaliação publicada' },
          { status: 409, description: `Menos de ${REQUIRED_PERCENT}% concluído, ou tentativas esgotadas` },
          ...AUTH,
        ],
      },
      handler: async (_r, ctx) => {
        const r = await svc.startAttempt(deps, P(ctx), ctx.params.slug ?? '');
        return { status: r.created ? 201 : 200, body: ok(r.attempt, r.created ? 'Tentativa iniciada' : 'Tentativa retomada') };
      },
    },
    {
      method: 'GET',
      path: '/api/v1/me/exam-attempts/:id',
      operationId: 'examsGetAttempt',
      cors,
      auth: {},
      doc: {
        summary: 'Tentativa: questões e respostas salvas (em andamento) ou resultado (encerrada)',
        description: 'Em andamento: questões embaralhadas sem gabarito, respostas já salvas e tempo restante. Encerrada: nota, aprovação e número de acertos (o gabarito não é revelado). Uma tentativa com o prazo vencido é encerrada e corrigida ao ser consultada.',
        tags: ['Avaliações'],
        parameters: [ATTEMPT],
        responses: [{ status: 200, description: 'Tentativa' }, { status: 404, description: 'Tentativa inexistente ou de outra pessoa' }, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await svc.getAttempt(deps, P(ctx), ctx.params.id ?? ''), 'Tentativa') }),
    },
    {
      method: 'PUT',
      path: '/api/v1/me/exam-attempts/:id/answers/:questionId',
      operationId: 'examsSaveAnswer',
      cors,
      auth: {},
      hasBody: true,
      doc: {
        summary: 'Salva (ou troca) a resposta de uma questão',
        description: 'Idempotente. Só vale enquanto a tentativa está em andamento e dentro do prazo. A resposta **não** é corrigida aqui; a correção só acontece ao enviar.',
        tags: ['Avaliações'],
        parameters: [ATTEMPT, uuidParam('questionId', 'da questão')],
        requestBody: { description: 'Alternativa escolhida', schema: obj({ optionId: prop('string', 'UUID da alternativa', { format: 'uuid' }) }, ['optionId']) },
        responses: [
          { status: 200, description: 'Resposta salva' },
          { status: 404, description: 'Tentativa inexistente ou de outra pessoa' },
          { status: 409, description: 'Tentativa já enviada ou prazo esgotado (a tentativa é encerrada e corrigida)' },
          ...BODY.slice(0, 3),
          NOACCESS,
          ...AUTH,
        ],
      },
      handler: async (req, ctx) => ({ body: ok(await svc.saveAnswer(deps, P(ctx), ctx.params.id ?? '', ctx.params.questionId ?? '', req.body), 'Resposta salva') }),
    },
    {
      method: 'POST',
      path: '/api/v1/me/exam-attempts/:id/submit',
      operationId: 'examsSubmitAttempt',
      cors,
      auth: {},
      doc: {
        summary: 'Envia a tentativa e recebe a nota',
        description: 'A correção acontece **exclusivamente no servidor**: nota de 0 a 10 = soma dos pesos das questões certas ÷ soma dos pesos de todas × 10, com 2 casas; questões sem resposta contam como erradas. Idempotente: reenviar devolve o mesmo resultado. Se o prazo já acabou, a tentativa é corrigida com as respostas salvas no prazo e fica `EXPIRED`.',
        tags: ['Avaliações'],
        parameters: [ATTEMPT],
        responses: [{ status: 200, description: 'Resultado' }, { status: 404, description: 'Tentativa inexistente ou de outra pessoa' }, NOACCESS, ...AUTH],
      },
      handler: async (_r, ctx) => ({ body: ok(await svc.submitAttempt(deps, P(ctx), ctx.params.id ?? ''), 'Avaliação enviada') }),
    },
  ];
}
