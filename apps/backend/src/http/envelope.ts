import type { AppError } from './errors.ts';

/** Formato único de resposta da API (docs/API.md). */
export interface Envelope<T = unknown> {
  success: boolean;
  message: string;
  data: T | null;
  meta: Record<string, unknown>;
}

export function ok<T>(data: T, message = 'Operação realizada com sucesso', meta: Record<string, unknown> = {}): Envelope<T> {
  return { success: true, message, data, meta };
}

export function failure(error: AppError | { code: string; message: string; details?: Record<string, string> | undefined }, requestId?: string): Envelope<null> {
  const meta: Record<string, unknown> = { code: error.code };
  if (error.details !== undefined) meta.errors = error.details;
  if (requestId !== undefined) meta.requestId = requestId;
  return { success: false, message: error.message, data: null, meta };
}
