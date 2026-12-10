import { z } from 'zod';
import { validationError } from './errors.ts';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export interface Pagination {
  page: number;
  pageSize: number;
  skip: number;
  take: number;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/**
 * Lê `page` e `pageSize` da query string. Valores ausentes usam o padrão;
 * valores inválidos (não numéricos, zero, negativos, acima do máximo) geram erro 422.
 */
export function parsePagination(
  query: Record<string, string | string[] | undefined>,
  defaults: { pageSize?: number; maxPageSize?: number } = {},
): Pagination {
  const maxPageSize = defaults.maxPageSize ?? MAX_PAGE_SIZE;
  const schema = z.object({
    page: z.coerce.number().int('Informe um número inteiro.').min(1, 'A página começa em 1.').max(100_000, 'Página fora do limite.'),
    pageSize: z.coerce.number().int('Informe um número inteiro.').min(1, 'O tamanho mínimo é 1.').max(maxPageSize, `O tamanho máximo é ${maxPageSize}.`),
  });
  const parsed = schema.safeParse({
    page: one(query.page) ?? '1',
    pageSize: one(query.pageSize) ?? String(defaults.pageSize ?? DEFAULT_PAGE_SIZE),
  });
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0] ?? 'query')] ??= issue.message;
    throw validationError(errors);
  }
  const { page, pageSize } = parsed.data;
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

export function paginationMeta(p: Pagination, total: number): PaginationMeta {
  return { page: p.page, pageSize: p.pageSize, total, totalPages: Math.max(1, Math.ceil(total / p.pageSize)) };
}

/**
 * Ordenação segura: só campos da lista permitida (evita ordenar por coluna sensível ou inexistente).
 * Formato: `sort=campo` (crescente) ou `sort=-campo` (decrescente).
 */
export function parseSort<T extends string>(
  raw: string | string[] | undefined,
  allowed: readonly T[],
  fallback: { field: T; direction: 'asc' | 'desc' },
): { field: T; direction: 'asc' | 'desc' } {
  const value = one(raw);
  if (value === undefined || value === '') return fallback;
  const direction = value.startsWith('-') ? 'desc' : 'asc';
  const field = value.replace(/^[-+]/, '');
  const match = allowed.find((a) => a === field);
  if (match === undefined) throw validationError({ sort: `Ordenação inválida. Use: ${allowed.join(', ')}.` });
  return { field: match, direction };
}
