import { ok } from '../../http/envelope.ts';

import type { ApiRequest, HandlerContext, HttpMethod, Principal, Route, RouteDoc } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import * as svc from './service.ts';
import type { Actor, CatalogDeps } from './service.ts';

const cors = 'frontends' as const;
const PUBLIC_CACHE = 'public, max-age=60';
const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: (ctx.principal as Principal).userId, ip: req.ip });
const idParam = (name: string, what: string) => ({ name, in: 'path' as const, description: `UUID ${what}`, required: true, schema: { type: 'string', format: 'uuid' } });
const COMMON = [{ status: 401, description: 'Não autenticado' }, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const prop = (type: string, description: string, extra: Record<string, unknown> = {}) => ({ type, description, ...extra });
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', required, properties });

export function publicCatalogRoutes(deps: CatalogDeps): Route[] {
  return [
    {
      method: 'GET',
      path: '/api/v1/categories',
      operationId: 'catalogListCategories',
      cors,
      cacheControl: PUBLIC_CACHE,
      doc: { summary: 'Categorias ativas', tags: ['Catálogo'], responses: [{ status: 200, description: 'Categorias em ordem de exibição' }] },
      handler: async () => ({ body: ok(await svc.listPublicCategories(deps), 'Categorias') }),
    },
    {
      method: 'GET',
      path: '/api/v1/courses',
      operationId: 'catalogListCourses',
      cors,
      cacheControl: PUBLIC_CACHE,
      doc: {
        summary: 'Vitrine: cursos publicados',
        description: 'Paginada. `price.amountCents` já considera a promoção vigente. Ordenar por `price` usa o preço cheio.',
        tags: ['Catálogo'],
        parameters: [
          { name: 'page', in: 'query', description: 'Página', required: false, schema: { type: 'integer', minimum: 1 } },
          { name: 'pageSize', in: 'query', description: 'Itens por página (padrão 12, máx. 50)', required: false, schema: { type: 'integer', maximum: 50 } },
          { name: 'q', in: 'query', description: 'Busca no título e no resumo', required: false, schema: { type: 'string' } },
          { name: 'category', in: 'query', description: 'Slug da categoria', required: false, schema: { type: 'string' } },
          { name: 'level', in: 'query', description: 'Nível', required: false, schema: { type: 'string', enum: ['BEGINNER', 'INTERMEDIATE', 'ADVANCED'] } },
          { name: 'sort', in: 'query', description: 'title, price, publishedAt (prefixo - para decrescente; padrão -publishedAt)', required: false, schema: { type: 'string' } },
        ],
        responses: [{ status: 200, description: 'Cursos (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }],
      },
      handler: async (req) => {
        const r = await svc.listPublicCourses(deps, req.query);
        return { body: ok(r.items, 'Cursos', r.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      method: 'GET',
      path: '/api/v1/courses/:slug',
      operationId: 'catalogGetCourse',
      cors,
      cacheControl: PUBLIC_CACHE,
      doc: {
        summary: 'Detalhe de um curso publicado, com o programa (módulos e aulas)',
        description: 'O programa lista só títulos e metadados das aulas publicadas; conteúdo, vídeo e anexos exigem matrícula (`/me/...`).',
        tags: ['Catálogo'],
        parameters: [{ name: 'slug', in: 'path', description: 'Endereço do curso', required: true, schema: { type: 'string' } }],
        responses: [{ status: 200, description: 'Curso' }, { status: 404, description: 'Inexistente, rascunho ou arquivado' }],
      },
      handler: async (_r, ctx) => ({ body: ok(await svc.getPublicCourse(deps, ctx.params.slug ?? ''), 'Curso') }),
    },
  ];
}

interface AdminDef {
  method: HttpMethod;
  path: string;
  id: string;
  summary: string;
  description?: string;
  tags?: string[];
  params?: RouteDoc['parameters'];
  body?: RouteDoc['requestBody'];
  ok: string;
  extra?: { status: number; description: string }[];
  status?: number;
  run: (req: ApiRequest, ctx: HandlerContext) => Promise<{ data: unknown; message: string; meta?: Record<string, unknown> }>;
}

export function adminCatalogRoutes(deps: CatalogDeps): Route[] {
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
      tags: d.tags ?? ['Catálogo (administração)'],
      ...(d.params ? { parameters: d.params } : {}),
      ...(d.body ? { requestBody: d.body } : {}),
      responses: [{ status: d.status ?? 200, description: d.ok }, ...(d.body ? BODY : []), ...(d.extra ?? []), ...COMMON],
    },
    handler: async (req, ctx) => {
      const r = await d.run(req, ctx);
      return { status: d.status ?? 200, body: ok(r.data, r.message, r.meta ?? {}) };
    },
  });
  const course = [idParam('id', 'do curso')];
  const nf = (what: string) => ({ status: 404, description: `${what} não encontrado(a)` });
  const courseBody = {
    title: prop('string', 'Título (3 a 150)'), slug: prop('string', 'Endereço único; se omitido, gerado do título. Não muda depois de criado.'),
    shortDescription: prop('string', 'Resumo (10 a 300)'), description: prop('string', 'Descrição completa', { nullable: true }),
    categoryId: prop('string', 'UUID da categoria', { format: 'uuid' }), instructorId: prop('string', 'UUID do instrutor', { format: 'uuid', nullable: true }),
    level: prop('string', 'Nível', { enum: ['BEGINNER', 'INTERMEDIATE', 'ADVANCED'] }), workloadHours: prop('integer', 'Carga horária em horas (1 a 2000)'),
    priceCents: prop('integer', 'Preço em centavos'), promo: { type: 'object', nullable: true, description: 'Promoção: preço menor que o cheio, com janela opcional', properties: { priceCents: prop('integer', 'Preço promocional em centavos'), startsAt: prop('string', 'Início (ISO 8601)', { format: 'date-time', nullable: true }), endsAt: prop('string', 'Fim (ISO 8601)', { format: 'date-time', nullable: true }) } },
    accessType: prop('string', 'Modalidade de acesso', { enum: ['LIFETIME', 'TEMPORARY'] }), accessDays: prop('integer', 'Prazo em dias (obrigatório se TEMPORARY): 30, 90, 180, 365 ou personalizado até 3650', { nullable: true }),
    thumbnailUrl: prop('string', 'URL https da imagem de capa (sem envio de arquivo nesta fase)', { nullable: true }),
  };
  const lessonBody = {
    title: prop('string', 'Título'), description: prop('string', 'Descrição', { nullable: true }), type: prop('string', 'Tipo', { enum: ['VIDEO', 'TEXT', 'FILE'] }),
    videoRef: prop('string', 'Referência PRIVADA do vídeo no provedor (não uma URL pública)', { nullable: true }), content: prop('string', 'Texto da aula', { nullable: true }),
    durationSeconds: prop('integer', 'Duração em segundos', { nullable: true }), isFreePreview: prop('boolean', 'Aula de demonstração'), isRequired: prop('boolean', 'Conta para os 80% da avaliação final (padrão true)'), status: prop('string', 'DRAFT ou PUBLISHED', { enum: ['DRAFT', 'PUBLISHED'] }),
  };
  const reorderBody = { description: 'Ids na nova ordem, exatamente os existentes', schema: obj({ ids: { type: 'array', items: { type: 'string', format: 'uuid' } } }, ['ids']) };

  return [
    def({ method: 'GET', path: '/categories', id: 'adminListCategories', summary: 'Categorias (inclui inativas)', ok: 'Categorias', run: async () => ({ data: await svc.listAdminCategories(deps), message: 'Categorias' }) }),
    def({ method: 'POST', path: '/categories', id: 'adminCreateCategory', summary: 'Cria categoria', status: 201, ok: 'Criada', extra: [{ status: 409, description: 'Endereço (slug) já existe' }], body: { description: 'Dados', schema: obj({ name: prop('string', 'Nome'), slug: prop('string', 'Opcional'), description: prop('string', 'Opcional', { nullable: true }), sortOrder: prop('integer', 'Ordem') }, ['name']) }, run: async (r, c) => ({ data: await svc.createCategory(deps, actor(r, c), r.body), message: 'Categoria criada' }) }),
    def({ method: 'PATCH', path: '/categories/:id', id: 'adminUpdateCategory', summary: 'Altera categoria (inclusive ativar/desativar)', ok: 'Atualizada', params: [idParam('id', 'da categoria')], extra: [nf('Categoria')], body: { description: 'Campos a alterar', schema: obj({ name: prop('string', 'Nome'), description: prop('string', 'Descrição', { nullable: true }), sortOrder: prop('integer', 'Ordem'), isActive: prop('boolean', 'Ativa') }) }, run: async (r, c) => (await svc.updateCategory(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Categoria atualizada' }) }),

    def({ method: 'GET', path: '/instructors', id: 'adminListInstructors', summary: 'Instrutores', ok: 'Instrutores', run: async () => ({ data: await svc.listInstructors(deps), message: 'Instrutores' }) }),
    def({ method: 'POST', path: '/instructors', id: 'adminCreateInstructor', summary: 'Cria instrutor', status: 201, ok: 'Criado', body: { description: 'Dados', schema: obj({ name: prop('string', 'Nome'), bio: prop('string', 'Mini currículo', { nullable: true }), photoUrl: prop('string', 'URL https da foto', { nullable: true }) }, ['name']) }, run: async (r, c) => ({ data: await svc.createInstructor(deps, actor(r, c), r.body), message: 'Instrutor criado' }) }),
    def({ method: 'PATCH', path: '/instructors/:id', id: 'adminUpdateInstructor', summary: 'Altera instrutor', ok: 'Atualizado', params: [idParam('id', 'do instrutor')], extra: [nf('Instrutor')], body: { description: 'Campos a alterar', schema: obj({ name: prop('string', 'Nome'), bio: prop('string', 'Bio', { nullable: true }), photoUrl: prop('string', 'Foto', { nullable: true }) }) }, run: async (r, c) => (await svc.updateInstructor(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Instrutor atualizado' }) }),

    def({
      method: 'GET', path: '/courses', id: 'adminListCourses', summary: 'Lista todos os cursos (qualquer situação)', ok: 'Cursos (meta com paginação)',
      params: [{ name: 'status', in: 'query', description: 'DRAFT, PUBLISHED ou ARCHIVED', required: false, schema: { type: 'string' } }, { name: 'q', in: 'query', description: 'Busca', required: false, schema: { type: 'string' } }, { name: 'categoryId', in: 'query', description: 'UUID da categoria', required: false, schema: { type: 'string', format: 'uuid' } }, { name: 'page', in: 'query', description: 'Página', required: false, schema: { type: 'integer' } }, { name: 'pageSize', in: 'query', description: 'Itens por página', required: false, schema: { type: 'integer' } }],
      run: async (r) => {
        const x = await svc.listAdminCourses(deps, r.query);
        return { data: x.items, message: 'Cursos', meta: x.meta as unknown as Record<string, unknown> };
      },
    }),
    def({ method: 'POST', path: '/courses', id: 'adminCreateCourse', summary: 'Cria curso (nasce em rascunho)', description: 'Datas e valores são validados; o preço é sempre em centavos. A imagem de capa é uma URL https (não há envio de arquivos nesta fase).', status: 201, ok: 'Criado', extra: [{ status: 409, description: 'Endereço (slug) já existe' }], body: { description: 'Dados do curso', schema: obj(courseBody, ['title', 'shortDescription', 'categoryId', 'workloadHours', 'priceCents']), example: { title: 'Fundamentos de redes', shortDescription: 'Do cabo ao roteamento, passo a passo.', categoryId: '<uuid da categoria>', workloadHours: 20, priceCents: 19900, accessType: 'TEMPORARY', accessDays: 365 } }, run: async (r, c) => ({ data: await svc.createCourse(deps, actor(r, c), r.body), message: 'Curso criado' }) }),
    def({ method: 'GET', path: '/courses/:id', id: 'adminGetCourse', summary: 'Curso completo com módulos, aulas e anexos', ok: 'Curso', params: course, extra: [nf('Curso')], run: async (_r, c) => ({ data: await svc.getAdminCourse(deps, c.params.id ?? ''), message: 'Curso' }) }),
    def({ method: 'PATCH', path: '/courses/:id', id: 'adminUpdateCourse', summary: 'Altera campos do curso', description: 'O endereço (slug) não muda. Alterar preço não afeta pedidos já feitos (guardam o valor cobrado).', ok: 'Atualizado', params: course, extra: [nf('Curso')], body: { description: 'Campos a alterar', schema: obj(courseBody) }, run: async (r, c) => (await svc.updateCourse(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Curso atualizado' }) }),
    def({ method: 'POST', path: '/courses/:id/publish', id: 'adminPublishCourse', summary: 'Publica o curso', description: 'Exige ao menos uma aula publicada. Republicar um curso arquivado é permitido.', ok: 'Publicado', params: course, extra: [nf('Curso'), { status: 409, description: 'Sem aula publicada ou já publicado' }], run: async (r, c) => (await svc.changeCourseStatus(deps, actor(r, c), c.params.id ?? '', 'PUBLISHED'), { data: null, message: 'Curso publicado' }) }),
    def({ method: 'POST', path: '/courses/:id/archive', id: 'adminArchiveCourse', summary: 'Arquiva o curso (sai da vitrine)', description: 'Quem já está matriculado mantém o acesso ao conteúdo.', ok: 'Arquivado', params: course, extra: [nf('Curso'), { status: 409, description: 'Já arquivado' }], run: async (r, c) => (await svc.changeCourseStatus(deps, actor(r, c), c.params.id ?? '', 'ARCHIVED'), { data: null, message: 'Curso arquivado' }) }),
    def({ method: 'POST', path: '/courses/:id/unarchive', id: 'adminUnarchiveCourse', summary: 'Volta um curso arquivado para rascunho', ok: 'Em rascunho', params: course, extra: [nf('Curso'), { status: 409, description: 'O curso não está arquivado' }], run: async (r, c) => (await svc.changeCourseStatus(deps, actor(r, c), c.params.id ?? '', 'DRAFT'), { data: null, message: 'Curso em rascunho' }) }),

    def({ method: 'POST', path: '/courses/:id/modules', id: 'adminAddModule', summary: 'Cria módulo no fim do curso', status: 201, ok: 'Criado', params: course, extra: [nf('Curso')], body: { description: 'Dados', schema: obj({ title: prop('string', 'Título'), description: prop('string', 'Descrição', { nullable: true }) }, ['title']) }, run: async (r, c) => ({ data: await svc.addModule(deps, actor(r, c), c.params.id ?? '', r.body), message: 'Módulo criado' }) }),
    def({ method: 'PUT', path: '/courses/:id/modules/order', id: 'adminReorderModules', summary: 'Reordena os módulos do curso', description: 'Envie todos os ids, na nova ordem, sem repetir nem omitir.', ok: 'Reordenado', params: course, extra: [nf('Curso')], body: reorderBody, run: async (r, c) => (await svc.reorderModules(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Módulos reordenados' }) }),
    def({ method: 'PATCH', path: '/modules/:id', id: 'adminUpdateModule', summary: 'Altera módulo', ok: 'Atualizado', params: [idParam('id', 'do módulo')], extra: [nf('Módulo')], body: { description: 'Campos a alterar', schema: obj({ title: prop('string', 'Título'), description: prop('string', 'Descrição', { nullable: true }) }) }, run: async (r, c) => (await svc.updateModule(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Módulo atualizado' }) }),
    def({ method: 'DELETE', path: '/modules/:id', id: 'adminDeleteModule', summary: 'Apaga módulo (e suas aulas)', description: 'Recusado se alguma aula tem progresso de alunos ou se deixaria o curso publicado sem aula publicada.', ok: 'Apagado', params: [idParam('id', 'do módulo')], extra: [nf('Módulo'), { status: 409, description: 'Há progresso de alunos ou é a última aula publicada' }], run: async (r, c) => (await svc.deleteModule(deps, actor(r, c), c.params.id ?? ''), { data: null, message: 'Módulo apagado' }) }),

    def({ method: 'POST', path: '/modules/:id/lessons', id: 'adminAddLesson', summary: 'Cria aula no fim do módulo', description: 'Para publicar: VIDEO precisa de `videoRef`, TEXT de `content`, FILE de ao menos um anexo (adicione o anexo e depois publique).', status: 201, ok: 'Criada', params: [idParam('id', 'do módulo')], extra: [nf('Módulo')], body: { description: 'Dados', schema: obj(lessonBody, ['title']) }, run: async (r, c) => ({ data: await svc.addLesson(deps, actor(r, c), c.params.id ?? '', r.body), message: 'Aula criada' }) }),
    def({ method: 'PUT', path: '/modules/:id/lessons/order', id: 'adminReorderLessons', summary: 'Reordena as aulas do módulo', ok: 'Reordenado', params: [idParam('id', 'do módulo')], extra: [nf('Módulo')], body: reorderBody, run: async (r, c) => (await svc.reorderLessons(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Aulas reordenadas' }) }),
    def({ method: 'GET', path: '/lessons/:id', id: 'adminGetLesson', summary: 'Aula completa (inclui referência do vídeo e anexos)', ok: 'Aula', params: [idParam('id', 'da aula')], extra: [nf('Aula')], run: async (_r, c) => ({ data: await svc.getAdminLesson(deps, c.params.id ?? ''), message: 'Aula' }) }),
    def({ method: 'PATCH', path: '/lessons/:id', id: 'adminUpdateLesson', summary: 'Altera aula (inclusive publicar/despublicar)', ok: 'Atualizada', params: [idParam('id', 'da aula')], extra: [nf('Aula'), { status: 409, description: 'Deixaria o curso publicado sem aula publicada' }], body: { description: 'Campos a alterar', schema: obj(lessonBody) }, run: async (r, c) => (await svc.updateLesson(deps, actor(r, c), c.params.id ?? '', r.body), { data: null, message: 'Aula atualizada' }) }),
    def({ method: 'DELETE', path: '/lessons/:id', id: 'adminDeleteLesson', summary: 'Apaga aula', description: 'Recusado se há progresso de alunos (despublique) ou se for a última aula publicada de um curso publicado.', ok: 'Apagada', params: [idParam('id', 'da aula')], extra: [nf('Aula'), { status: 409, description: 'Há progresso de alunos ou é a última aula publicada' }], run: async (r, c) => (await svc.deleteLesson(deps, actor(r, c), c.params.id ?? ''), { data: null, message: 'Aula apagada' }) }),
    def({ method: 'POST', path: '/lessons/:id/attachments', id: 'adminAddAttachment', summary: 'Registra um anexo (PDF ou arquivo complementar) da aula', description: 'Registra apenas os **metadados** e a chave do arquivo. Não há envio de arquivo nem provedor de armazenamento nesta fase; alunos veem nome, tipo e tamanho, sem download.', status: 201, ok: 'Registrado', params: [idParam('id', 'da aula')], extra: [nf('Aula')], body: { description: 'Metadados', schema: obj({ name: prop('string', 'Nome exibido'), storageKey: prop('string', 'Chave no armazenamento privado'), mimeType: prop('string', 'Ex.: application/pdf'), sizeBytes: prop('integer', 'Tamanho em bytes (máx. 500 MB)') }, ['name', 'storageKey', 'mimeType', 'sizeBytes']) }, run: async (r, c) => ({ data: await svc.addAttachment(deps, actor(r, c), c.params.id ?? '', r.body), message: 'Anexo registrado' }) }),
    def({ method: 'DELETE', path: '/attachments/:id', id: 'adminDeleteAttachment', summary: 'Remove o registro de um anexo', ok: 'Removido', params: [idParam('id', 'do anexo')], extra: [nf('Anexo'), { status: 409, description: 'Último anexo de aula de arquivo publicada' }], run: async (r, c) => (await svc.deleteAttachment(deps, actor(r, c), c.params.id ?? ''), { data: null, message: 'Anexo removido' }) }),
  ];
}

