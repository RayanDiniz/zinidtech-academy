/** Erro previsto da aplicação: vira uma resposta HTTP padronizada. Nunca coloque dado pessoal na mensagem. */
export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_NOT_VERIFIED'
  | 'INVALID_TOKEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'METHOD_NOT_ALLOWED'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'PAYLOAD_TOO_LARGE'
  | 'RATE_LIMITED'
  | 'TOO_FAST'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /** Detalhes seguros para o cliente (por campo, por exemplo). */
  readonly details: Record<string, string> | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options: { details?: Record<string, string>; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.headers = options.headers;
  }
}

export const badRequest = (message = 'Requisição inválida.'): AppError => new AppError(400, 'BAD_REQUEST', message);
export const unauthorized = (message = 'Autenticação necessária.', code: 'UNAUTHORIZED' | 'INVALID_CREDENTIALS' = 'UNAUTHORIZED'): AppError =>
  new AppError(401, code, message, { headers: { 'WWW-Authenticate': 'Bearer' } });
export const forbidden = (message = 'Você não tem permissão para esta ação.'): AppError => new AppError(403, 'FORBIDDEN', message);
export const conflict = (message = 'A operação conflita com o estado atual do recurso.'): AppError => new AppError(409, 'CONFLICT', message);
export const notFound = (message = 'Recurso não encontrado.'): AppError => new AppError(404, 'NOT_FOUND', message);
export const validationError = (errors: Record<string, string>): AppError =>
  new AppError(422, 'VALIDATION_ERROR', 'Dados inválidos. Corrija os campos indicados.', { details: errors });
export const unavailable = (message = 'Serviço indisponível no momento.'): AppError =>
  new AppError(503, 'SERVICE_UNAVAILABLE', message);
