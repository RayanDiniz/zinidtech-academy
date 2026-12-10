import { randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Logger } from '../logger.ts';
import { corsHeaders, preflightHeaders } from './cors.ts';
import { failure } from './envelope.ts';
import { AppError, forbidden, unauthorized } from './errors.ts';
import { FixedWindowLimiter } from './rate-limit.ts';
import type { ApiRequest, ApiResponse, Authenticator, CorsPolicy, Principal, Route } from './types.ts';

interface CompiledRoute {
  route: Route;
  pattern: RegExp;
  names: string[];
}

function compile(route: Route): CompiledRoute {
  const names: string[] = [];
  const source = route.path
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        names.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { route, pattern: new RegExp(`^${source}/?$`), names };
}

export interface ApiCore {
  handle(req: ApiRequest): Promise<ApiResponse>;
  readonly routes: readonly Route[];
}

export interface CoreOptions {
  config: Pick<Config, 'academyOrigin' | 'extraOrigins' | 'rateLimit' | 'env'>;
  /** Obrigatório se alguma rota usar `auth`. */
  authenticate?: Authenticator;
  routes: readonly Route[];
  log: Logger;
  now?: () => number;
}

/**
 * Despacho das requisições: rota, CORS, limite de taxa, corpo JSON, tratamento de erros e formato de resposta.
 * É independente do Express (o adaptador em app.ts só traduz entrada e saída).
 */
export function createCore(options: CoreOptions): ApiCore {
  const { config, log } = options;
  const now = options.now ?? Date.now;
  const compiled = options.routes.map(compile);

  const origins: Record<CorsPolicy, ReadonlySet<string>> = {
    // Só a Academy (e as origens de desenvolvimento listadas em CORS_ALLOWED_ORIGINS).
    frontends: new Set([config.academyOrigin, ...config.extraOrigins]),
    none: new Set(),
  };

  const globalLimiter = new FixedWindowLimiter({ max: config.rateLimit.globalMax, windowMs: config.rateLimit.windowMs, now });
  const routeLimiters = {
    support: new FixedWindowLimiter({ max: config.rateLimit.supportMax, windowMs: config.rateLimit.windowMs, now }),
    login: new FixedWindowLimiter({ max: config.rateLimit.loginMax, windowMs: config.rateLimit.windowMs, now }),
    auth: new FixedWindowLimiter({ max: config.rateLimit.authMax, windowMs: config.rateLimit.windowMs, now }),
  };
  if (options.routes.some((r) => r.auth !== undefined) && options.authenticate === undefined) {
    throw new Error('Há rotas com auth, mas nenhum autenticador foi informado');
  }

  function respond(
    req: ApiRequest,
    status: number,
    body: ApiResponse['body'],
    headers: Record<string, string>,
    meta: { route: string; started: number },
    file?: ApiResponse['file'],
  ): ApiResponse {
    const out: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Request-Id': req.requestId, ...headers };
    // Cabeçalhos de log sem dado pessoal: padrão da rota (não o caminho real), status e duração.
    log.info('request', { method: req.method, route: meta.route, status, durationMs: now() - meta.started, requestId: req.requestId });
    return { status, body, ...(file !== undefined ? { file } : {}), headers: out };
  }

  function errorResponse(req: ApiRequest, error: AppError, headers: Record<string, string>, meta: { route: string; started: number }): ApiResponse {
    return respond(req, error.status, failure(error, req.requestId), { ...headers, ...(error.headers ?? {}) }, meta);
  }

  async function handle(req: ApiRequest): Promise<ApiResponse> {
    const started = now();
    const origin = req.headers.origin;
    const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;

    let matched: { c: CompiledRoute; params: Record<string, string> } | null = null;
    const allowedMethods: string[] = [];
    let pathKnown: CompiledRoute | null = null;
    for (const c of compiled) {
      const m = c.pattern.exec(path);
      if (m === null) continue;
      pathKnown ??= c;
      allowedMethods.push(c.route.method);
      if (c.route.method === req.method.toUpperCase() && matched === null) {
        const params: Record<string, string> = {};
        c.names.forEach((n, i) => {
          try {
            params[n] = decodeURIComponent(m[i + 1] ?? '');
          } catch {
            params[n] = '';
          }
        });
        matched = { c, params };
      }
    }

    const noRoute = { route: '(sem rota)', started };

    // Pré-verificação (CORS): responde sem executar a rota.
    if (req.method.toUpperCase() === 'OPTIONS' && pathKnown !== null) {
      const headers = preflightHeaders(origin, origins[pathKnown.route.cors], allowedMethods);
      return respond(req, 204, null, { ...headers, 'Cache-Control': 'no-store' }, { route: pathKnown.route.path, started });
    }

    if (matched === null) {
      if (pathKnown !== null) {
        const err = new AppError(405, 'METHOD_NOT_ALLOWED', 'Método não permitido para este recurso.', { headers: { Allow: [...new Set(allowedMethods)].join(', ') } });
        return errorResponse(req, err, corsHeaders(origin, origins[pathKnown.route.cors]), { route: pathKnown.route.path, started });
      }
      return errorResponse(req, new AppError(404, 'NOT_FOUND', 'Recurso não encontrado.'), {}, noRoute);
    }

    const { route } = matched.c;
    const meta = { route: route.path, started };
    const baseHeaders = corsHeaders(origin, origins[route.cors]);

    // Limite de taxa: global por IP e, se houver, específico da rota.
    const g = globalLimiter.hit(req.ip);
    const specific = route.rateLimit === undefined ? null : routeLimiters[route.rateLimit].hit(`${route.rateLimit}:${req.ip}`);
    const blocked = !g.allowed ? g : specific !== null && !specific.allowed ? specific : null;
    const shown = specific ?? g;
    const rateHeaders = {
      'RateLimit-Limit': String(shown.limit),
      'RateLimit-Remaining': String(shown.remaining),
      'RateLimit-Reset': String(shown.retryAfterSeconds),
    };
    if (blocked !== null) {
      const err = new AppError(429, 'RATE_LIMITED', 'Muitas tentativas. Tente novamente mais tarde.', {
        headers: { 'Retry-After': String(blocked.retryAfterSeconds) },
      });
      return errorResponse(req, err, { ...baseHeaders, ...rateHeaders }, meta);
    }

    try {
      if (route.hasBody === true) {
        const type = (req.headers['content-type'] ?? '').toLowerCase();
        if (!type.startsWith('application/json')) {
          throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Envie o corpo como application/json.');
        }
        if (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
          throw new AppError(400, 'BAD_REQUEST', 'O corpo da requisição deve ser um objeto JSON.');
        }
      }
      let principal: Principal | undefined;
      if (route.auth !== undefined) {
        const header = req.headers.authorization ?? '';
        const m = /^Bearer ([A-Za-z0-9._~+/=-]{1,4096})$/.exec(header);
        if (m === null) throw unauthorized();
        const found = await (options.authenticate as Authenticator)(m[1] as string);
        if (found === null) throw unauthorized('Sessão inválida ou expirada. Entre novamente.');
        if (route.auth.roles !== undefined && !route.auth.roles.includes(found.role)) {
          log.warn('auth.forbidden', { route: route.path, userId: found.userId, role: found.role, requestId: req.requestId });
          throw forbidden();
        }
        principal = found;
      }
      const result = await route.handler(req, principal === undefined ? { params: matched.params } : { params: matched.params, principal });
      const cache: Record<string, string> = route.cacheControl === undefined ? {} : { 'Cache-Control': route.cacheControl };
      return respond(req, result.status ?? 200, result.body, { ...baseHeaders, ...rateHeaders, ...cache, ...(result.headers ?? {}) }, meta, result.file);
    } catch (err) {
      if (err instanceof AppError) return errorResponse(req, err, { ...baseHeaders, ...rateHeaders }, meta);
      // Erro inesperado: registra só o tipo/código (a mensagem pode conter dados do banco) e responde genérico.
      const code = typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code : undefined;
      log.error('request.unhandled', { route: route.path, requestId: req.requestId, error: err instanceof Error ? err.name : 'desconhecido', ...(code !== undefined ? { code } : {}) });
      return errorResponse(req, new AppError(500, 'INTERNAL_ERROR', 'Erro interno. Tente novamente mais tarde.'), { ...baseHeaders, ...rateHeaders }, meta);
    }
  }

  return { handle, routes: options.routes };
}

export const newRequestId = (): string => randomUUID();

/** Resposta de erro para falhas que acontecem antes do núcleo (ex.: JSON malformado no Express). */
export function transportError(error: AppError, requestId: string): ApiResponse {
  return {
    status: error.status,
    body: failure(error, requestId),
    headers: { 'Cache-Control': 'no-store', 'X-Request-Id': requestId },
  };
}
