import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiError, createApi, type Api, type ApiResult, type StorageLike } from '../src/client/api.ts';

export const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = resolve(appRoot, '..', '..');

/** Respostas REAIS da API (geradas por scripts/capture-fixtures.ts). */
export const F: Record<string, any> = JSON.parse(readFileSync(join(appRoot, 'test', 'fixtures', 'api.json'), 'utf8'));

export function memoryStorage(initial: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export interface Call {
  method: string;
  path: string;
  auth: string | null;
  body: any;
}

/** fetch roteirizado: `handler` recebe a chamada e devolve a Response. */
export function scriptedFetch(handler: (c: Call, n: number) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.pathname.replace('/api/v1', '') + url.search,
      auth: init.headers?.Authorization ?? null,
      body: init.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return handler(call, calls.length);
  }) as unknown as typeof fetch;
  return { fetch: fn, calls };
}

export const okEnvelope = (data: unknown, meta: Record<string, unknown> = {}) => json(200, { success: true, message: 'ok', data, meta });
export const errEnvelope = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => json(status, { success: false, message, data: null, meta: { code, ...extra } });

/**
 * API de mentira para testar `pages` e `actions` sem rede: responde por "MÉTODO /caminho".
 * Chamada sem rota registrada falha o teste (nada de resposta inventada por acaso).
 */
export function fakeApi(routes: Record<string, (body?: any, opts?: any) => any>, user: { id: string; name: string; email: string; role: string } | null = null) {
  const calls: { key: string; body: any; opts: any }[] = [];
  const run = async (method: string, path: string, body?: any, opts?: any): Promise<ApiResult> => {
    const key = `${method} ${path.split('?')[0]}`;
    calls.push({ key, body, opts });
    const r = routes[key];
    if (!r) throw new Error(`rota não prevista no teste: ${key}`);
    const v = await r(body, opts);
    if (v instanceof ApiError) throw v;
    return { status: 200, data: v?.data ?? v, meta: v?.meta ?? {}, message: v?.message ?? '' };
  };
  const api: Api = {
    get: (path, opts) => run('GET', path, undefined, opts),
    post: (path, body, opts) => run('POST', path, body, opts),
    put: (path, body, opts) => run('PUT', path, body, opts),
    patch: (path, body, opts) => run('PATCH', path, body, opts),
    delete: (path, opts) => run('DELETE', path, undefined, opts),
    download: async (path, name) => {
      calls.push({ key: `DOWNLOAD ${path}`, body: name, opts: undefined });
      return { blob: new Blob(['%PDF-1.4']), filename: name ?? 'certificado.pdf' };
    },
    login: async () => user as any,
    logout: async () => {},
    restore: async () => user,
    user: () => user,
    setUserName: () => {},
  };
  return { api, calls };
}

export const apiError = (status: number, code: string, message = 'erro', meta: Record<string, any> = {}) => new ApiError(status, code, message, { code, ...meta });
export { createApi };
