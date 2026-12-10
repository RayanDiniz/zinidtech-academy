import type { Envelope } from './envelope.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Requisição já neutra (independente do Express): é o que os handlers e os testes enxergam. */
export interface ApiRequest {
  method: string;
  /** Caminho sem query string. */
  path: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | undefined>;
  body: unknown;
  /** Corpo exatamente como chegou (texto), para conferir assinaturas de webhook. Só preenchido em JSON. */
  rawBody?: string;
  ip: string;
  requestId: string;
}

/** Resposta que não é JSON (ex.: PDF). */
export interface FileBody {
  contentType: string;
  data: Uint8Array;
}

export interface ApiResponse {
  status: number;
  body: Envelope | null;
  /** Se presente, é enviado no lugar do JSON. */
  file?: FileBody;
  headers: Record<string, string>;
}

export type Role = 'SUPER_ADMIN' | 'ADMIN' | 'INSTRUCTOR' | 'STUDENT';

/** Quem está chamando, depois da autenticação. O papel vem do banco a cada requisição (não do token). */
export interface Principal {
  userId: string;
  sessionId: string;
  role: Role;
}

/** Valida o token de acesso e a sessão. Devolve null se o token for inválido, expirado, de sessão encerrada ou de usuário inativo. */
export type Authenticator = (bearerToken: string) => Promise<Principal | null>;

export interface HandlerContext {
  params: Record<string, string>;
  /** Presente nas rotas com `auth`. */
  principal?: Principal;
}

export interface HandlerResult {
  status?: number;
  /** Corpo JSON; use `null` junto com `file`. */
  body: Envelope | null;
  file?: FileBody;
  headers?: Record<string, string>;
}

export type Handler = (req: ApiRequest, ctx: HandlerContext) => Promise<HandlerResult>;

/** Política de CORS: quem pode chamar a rota a partir de um navegador. */
export type CorsPolicy = 'frontends' | 'none';

export interface RouteDoc {
  summary: string;
  description?: string;
  tags: string[];
  /** Respostas documentadas além dos erros gerais. */
  responses: { status: number; description: string }[];
  requestBody?: { description: string; schema: Record<string, unknown>; example?: unknown };
  parameters?: { name: string; in: 'path' | 'query'; description: string; required: boolean; schema: Record<string, unknown> }[];
}

export interface Route {
  method: HttpMethod;
  /** Ex.: /api/v1/catalog/courses/:slug */
  path: string;
  operationId: string;
  cors: CorsPolicy;
  /** Nome do limitador específico desta rota, além do global. */
  rateLimit?: 'support' | 'login' | 'auth';
  /** Exige token de acesso (Authorization: Bearer). `roles` restringe por papel; sem `roles`, qualquer usuário autenticado. */
  auth?: { roles?: readonly Role[] };
  /** Rota recebe corpo JSON. */
  hasBody?: boolean;
  /** Cache-Control da resposta de sucesso. Padrão: no-store. */
  cacheControl?: string;
  doc: RouteDoc;
  handler: Handler;
}
