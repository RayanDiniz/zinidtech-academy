import { ok } from '../../http/envelope.ts';
import type { ApiRequest, HandlerContext, HandlerResult, Principal, Route } from '../../http/types.ts';
import { ADMIN_ROLES } from '../../security/rbac.ts';
import * as svc from './service.ts';
import type { Actor, CertificatesDeps } from './service.ts';

const P = (c: { principal?: Principal }): Principal => c.principal as Principal;
const actor = (req: ApiRequest, ctx: HandlerContext): Actor => ({ userId: P(ctx).userId, ip: req.ip });
const AUTH = [{ status: 401, description: 'Não autenticado' }];
const ADMIN_COMMON = [...AUTH, { status: 403, description: 'Papel sem permissão (ADMIN ou SUPER_ADMIN)' }];
const BODY = [{ status: 400, description: 'Corpo não é um objeto JSON válido' }, { status: 415, description: 'Content-Type diferente de application/json' }, { status: 422, description: 'Dados inválidos (meta.errors por campo)' }];
const ID = { name: 'id', in: 'path' as const, description: 'UUID do certificado', required: true, schema: { type: 'string', format: 'uuid' } };
const q = (name: string, description: string, schema: Record<string, unknown> = { type: 'string' }) => ({ name, in: 'query' as const, description, required: false, schema });
const PAGING = [q('page', 'Página', { type: 'integer' }), q('pageSize', 'Itens por página', { type: 'integer' })];

function pdfResult(file: { code: string; data: Uint8Array }): HandlerResult {
  return {
    body: null,
    file: { contentType: 'application/pdf', data: file.data },
    headers: { 'Content-Disposition': `attachment; filename="certificado-${file.code}.pdf"`, 'X-Content-Type-Options': 'nosniff' },
  };
}

export function certificateRoutes(deps: CertificatesDeps): Route[] {
  const base = { cors: 'frontends' as const, auth: {} };
  const tags = ['Certificados'];
  return [
    {
      ...base, method: 'POST', path: '/api/v1/me/certificates', operationId: 'certificatesIssue', hasBody: true,
      doc: {
        summary: 'Emite o certificado de um curso concluído',
        description:
          'Só emite quando **todas** as condições são cumpridas, conferidas no servidor: (1) pagamento confirmado, quando o curso foi comprado; (2) matrícula ativa e dentro da validade; (3) ao menos 80% das aulas obrigatórias concluídas; (4) avaliação final realizada; (5) nota 7,0 ou mais. ' +
          'Repetir a chamada devolve o mesmo certificado (200). Quando falta algo, a resposta 409 traz em `meta.errors.requirement` o que falta: `payment`, `progress` ou `exam`.',
        tags,
        requestBody: { description: 'Curso', schema: { type: 'object', required: ['courseId'], properties: { courseId: { type: 'string', format: 'uuid' } } }, example: { courseId: '<uuid do curso>' } },
        responses: [{ status: 201, description: 'Certificado emitido' }, { status: 200, description: 'Já havia certificado (devolvido o mesmo, mesmo se revogado)' }, { status: 403, description: 'Sem matrícula ativa no curso' }, { status: 404, description: 'Curso não encontrado' }, { status: 409, description: 'Condição de emissão não cumprida (meta.errors.requirement)' }, ...BODY, ...AUTH],
      },
      handler: async (r, c) => {
        const x = await svc.issueMine(deps, P(c), r.body, r.ip);
        return { status: x.created ? 201 : 200, body: ok(x.certificate, x.created ? 'Certificado emitido' : 'Certificado já emitido') };
      },
    },
    {
      ...base, method: 'GET', path: '/api/v1/me/certificates', operationId: 'certificatesList',
      doc: { summary: 'Meus certificados', tags, responses: [{ status: 200, description: 'Certificados' }, ...AUTH] },
      handler: async (_r, c) => ({ body: ok(await svc.listMine(deps, P(c)), 'Certificados') }),
    },
    {
      ...base, method: 'GET', path: '/api/v1/me/certificates/:id', operationId: 'certificatesGet',
      doc: { summary: 'Detalhe de um certificado meu', tags, parameters: [ID], responses: [{ status: 200, description: 'Certificado' }, { status: 404, description: 'Inexistente ou de outra pessoa' }, ...AUTH] },
      handler: async (_r, c) => ({ body: ok(await svc.getMine(deps, P(c), c.params.id ?? ''), 'Certificado') }),
    },
    {
      ...base, method: 'GET', path: '/api/v1/me/certificates/:id/pdf', operationId: 'certificatesPdf',
      doc: {
        summary: 'Baixa o PDF do certificado (com QR Code de validação)',
        description: 'Resposta `application/pdf`. Certificado revogado não pode ser baixado (409).',
        tags, parameters: [ID],
        responses: [{ status: 200, description: 'Arquivo PDF' }, { status: 404, description: 'Inexistente ou de outra pessoa' }, { status: 409, description: 'Certificado revogado' }, ...AUTH],
      },
      handler: async (_r, c) => pdfResult(await svc.pdfMine(deps, P(c), c.params.id ?? '')),
    },
  ];
}

export function publicCertificateRoutes(deps: CertificatesDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/v1/certificates/verify/:code', operationId: 'certificatesVerify', cors: 'frontends',
      doc: {
        summary: 'Valida um certificado pelo código (público)',
        description:
          'Alimenta a página `/validar/CODIGO` da Academy. Informa se o certificado é autêntico e se está válido ou revogado, com nome, curso, carga horária e datas. ' +
          '**Nunca** devolve CPF ou e-mail. Código que não existe (ou malformado) responde sempre 404 "Certificado inexistente.". Maiúsculas e minúsculas tanto faz.',
        tags: ['Certificados'],
        parameters: [{ name: 'code', in: 'path', description: 'Código impresso no certificado (ex.: ZT-ABCD-2345-WXYZ)', required: true, schema: { type: 'string' } }],
        responses: [{ status: 200, description: 'Autêntico (status VALID ou REVOKED)' }, { status: 404, description: 'Certificado inexistente' }],
      },
      handler: async (_r, c) => ({ body: ok(await svc.verifyPublic(deps, c.params.code ?? ''), 'Certificado autêntico') }),
    },
  ];
}

export function adminCertificateRoutes(deps: CertificatesDeps): Route[] {
  const base = { cors: 'frontends' as const, auth: { roles: ADMIN_ROLES } };
  const tags = ['Certificados (administração)'];
  return [
    {
      ...base, method: 'GET', path: '/api/v1/admin/certificates', operationId: 'adminListCertificates',
      doc: {
        summary: 'Lista certificados', tags,
        parameters: [q('status', 'ISSUED ou REVOKED'), q('userId', 'UUID do aluno', { type: 'string', format: 'uuid' }), q('courseId', 'UUID do curso', { type: 'string', format: 'uuid' }), q('code', 'Busca exata pelo código'), ...PAGING],
        responses: [{ status: 200, description: 'Certificados (meta com paginação)' }, { status: 422, description: 'Filtro inválido' }, ...ADMIN_COMMON],
      },
      handler: async (r) => {
        const x = await svc.listAdmin(deps, r.query);
        return { body: ok(x.items, 'Certificados', x.meta as unknown as Record<string, unknown>) };
      },
    },
    {
      ...base, method: 'GET', path: '/api/v1/admin/certificates/:id', operationId: 'adminGetCertificate',
      doc: { summary: 'Detalha um certificado (com motivo da revogação)', tags, parameters: [ID], responses: [{ status: 200, description: 'Certificado' }, { status: 404, description: 'Não encontrado' }, ...ADMIN_COMMON] },
      handler: async (_r, c) => ({ body: ok(await svc.getAdmin(deps, c.params.id ?? ''), 'Certificado') }),
    },
    {
      ...base, method: 'GET', path: '/api/v1/admin/certificates/:id/pdf', operationId: 'adminCertificatePdf',
      doc: { summary: 'Baixa o PDF de qualquer certificado não revogado', tags, parameters: [ID], responses: [{ status: 200, description: 'Arquivo PDF' }, { status: 404, description: 'Não encontrado' }, { status: 409, description: 'Revogado' }, ...ADMIN_COMMON] },
      handler: async (_r, c) => pdfResult(await svc.pdfAdmin(deps, c.params.id ?? '')),
    },
    {
      ...base, method: 'POST', path: '/api/v1/admin/certificates/:id/revoke', operationId: 'adminRevokeCertificate', hasBody: true,
      doc: {
        summary: 'Revoga um certificado',
        description: 'Exige o motivo. Fica registrado em `certificate_events` e na trilha de auditoria. A página pública passa a mostrar REVOKED. Não há "desrevogar": se foi um erro, o histórico mostra, e um novo certificado não é emitido para a mesma matrícula.',
        tags, parameters: [ID],
        requestBody: { description: 'Motivo', schema: { type: 'object', required: ['reason'], properties: { reason: { type: 'string', minLength: 3, maxLength: 200 } } }, example: { reason: 'Fraude na avaliação comprovada' } },
        responses: [{ status: 200, description: 'Certificado revogado' }, { status: 404, description: 'Não encontrado' }, { status: 409, description: 'Já revogado' }, ...BODY, ...ADMIN_COMMON],
      },
      handler: async (r, c) => ({ body: ok(await svc.revoke(deps, actor(r, c), c.params.id ?? '', r.body), 'Certificado revogado') }),
    },
  ];
}
