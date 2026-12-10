import type { NextFunction, Request, Response } from 'express';
import express from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';
import type { Config } from './config.ts';
import { newRequestId, transportError, type ApiCore } from './http/core.ts';
import { AppError } from './http/errors.ts';
import type { ApiRequest, ApiResponse } from './http/types.ts';
import type { Logger } from './logger.ts';

function flattenHeaders(req: Request): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(req.headers as Record<string, string | string[] | undefined>)) out[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
  return out;
}

export function toApiRequest(req: Request, requestId: string): ApiRequest {
  return {
    method: req.method,
    path: req.path,
    query: req.query as ApiRequest['query'],
    headers: flattenHeaders(req),
    body: req.body as unknown,
    ...((req as Request & { rawBody?: string }).rawBody !== undefined ? { rawBody: (req as Request & { rawBody?: string }).rawBody as string } : {}),
    ip: req.ip ?? 'desconhecido',
    requestId,
  };
}

function send(res: Response, out: ApiResponse): void {
  for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
  if (out.file !== undefined) res.status(out.status).type(out.file.contentType).send(Buffer.from(out.file.data));
  else if (out.body === null) res.status(out.status).end();
  else res.status(out.status).json(out.body);
}

/**
 * Adaptador Express: só tradução. A lógica (rotas, CORS, limites, erros, formato) fica em `core`.
 * ESTA CAMADA NÃO FOI EXECUTADA na Fase 4 (Express não estava instalado no ambiente de desenvolvimento).
 */
export function createApp(deps: { core: ApiCore; config: Config; openapi: Record<string, unknown>; log: Logger }): express.Express {
  const { core, config, openapi, log } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Interface do Swagger: política de segurança própria (a página usa scripts e estilos embutidos).
  if (config.swaggerEnabled) {
    app.use('/api/docs', helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'API ZinidTech Academy' }));
  }

  app.use(helmet());
  app.use(
    express.json({
      limit: `${config.bodyLimitKb}kb`,
      type: ['application/json', 'application/*+json'],
      // Guarda o corpo original: webhooks de pagamento precisam dele para conferir a assinatura.
      verify: (req: unknown, _res: unknown, buf: Buffer) => {
        (req as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    }),
  );

  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = newRequestId();
    core
      .handle(toApiRequest(req, requestId))
      .then((out) => send(res, out))
      .catch(next);
  });

  // Erros anteriores ao núcleo: JSON malformado, corpo grande demais e falhas inesperadas.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const requestId = newRequestId();
    const type = (err as { type?: string } | null)?.type;
    let appError: AppError;
    if (type === 'entity.parse.failed') appError = new AppError(400, 'BAD_REQUEST', 'JSON inválido.');
    else if (type === 'entity.too.large') appError = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Corpo da requisição grande demais.');
    else {
      log.error('request.transport_error', { requestId, error: err instanceof Error ? err.name : 'desconhecido' });
      appError = new AppError(500, 'INTERNAL_ERROR', 'Erro interno. Tente novamente mais tarde.');
    }
    send(res, transportError(appError, requestId));
  });

  return app;
}
