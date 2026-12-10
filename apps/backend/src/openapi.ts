import type { Route } from './http/types.ts';

const toOpenApiPath = (p: string): string => p.replace(/:(\w+)/g, '{$1}');

const errorEnvelope = {
  type: 'object',
  required: ['success', 'message', 'data', 'meta'],
  properties: {
    success: { type: 'boolean', example: false },
    message: { type: 'string' },
    data: { nullable: true, example: null },
    meta: {
      type: 'object',
      properties: {
        code: { type: 'string', example: 'VALIDATION_ERROR' },
        requestId: { type: 'string', format: 'uuid' },
        errors: { type: 'object', additionalProperties: { type: 'string' }, description: 'Mensagens por campo (erros 422)' },
      },
    },
  },
};

const successEnvelope = {
  type: 'object',
  required: ['success', 'message', 'data', 'meta'],
  properties: {
    success: { type: 'boolean', example: true },
    message: { type: 'string' },
    data: {},
    meta: { type: 'object', description: 'Em listagens: page, pageSize, total, totalPages' },
  },
};

/** Gera o documento OpenAPI 3.0 a partir da tabela de rotas: o que existe na API é exatamente o que está documentado. */
export function buildOpenApi(routes: readonly Route[], info: { version: string; serverUrl: string }): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const path = (paths[toOpenApiPath(r.path)] ??= {});
    const responses: Record<string, unknown> = {};
    for (const resp of r.doc.responses) {
      responses[String(resp.status)] = {
        description: resp.description,
        content: { 'application/json': { schema: { $ref: resp.status < 400 ? '#/components/schemas/Success' : '#/components/schemas/Error' } } },
      };
    }
    if (r.auth !== undefined) {
      const e = { content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
      responses['401'] ??= { description: 'Não autenticado ou token inválido', ...e };
      if (r.auth.roles !== undefined) responses['403'] ??= { description: 'Papel sem permissão', ...e };
    }
    if (responses['429'] === undefined) responses['429'] = { description: 'Limite de requisições excedido', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    if (responses['500'] === undefined) responses['500'] = { description: 'Erro interno', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } };
    path[r.method.toLowerCase()] = {
      operationId: r.operationId,
      summary: r.doc.summary,
      ...(r.doc.description !== undefined ? { description: r.doc.description } : {}),
      tags: r.doc.tags,
      ...(r.doc.parameters !== undefined ? { parameters: r.doc.parameters } : {}),
      ...(r.doc.requestBody !== undefined
        ? {
            requestBody: {
              required: true,
              description: r.doc.requestBody.description,
              content: { 'application/json': { schema: r.doc.requestBody.schema, ...(r.doc.requestBody.example !== undefined ? { example: r.doc.requestBody.example } : {}) } },
            },
          }
        : {}),
      ...(r.auth !== undefined ? { security: [{ bearerAuth: [] }] } : {}),
      responses,
    };
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'API ZinidTech',
      version: info.version,
      description: 'API REST centralizada da ZinidTech. Todas as respostas seguem o formato { success, message, data, meta }. Esta API atende somente a ZinidTech Academy (plataforma de cursos).',
    },
    servers: [{ url: info.serverUrl }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Token de acesso obtido em /auth/login' } },
      schemas: { Success: successEnvelope, Error: errorEnvelope },
    },
  };
}
