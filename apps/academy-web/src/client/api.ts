/**
 * Cliente da API. Sem dependências e sem acesso a `window`: `fetch` e o armazenamento
 * entram por parâmetro, então tudo aqui roda e é testado no Node.
 *
 * Sessão: o token de acesso (curto) fica só na memória; o token de renovação fica no
 * armazenamento do navegador para a pessoa continuar logada ao recarregar a página.
 * A API gira o token de renovação a cada uso e encerra a sessão se um token antigo reaparecer.
 */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: string;
}

export interface ApiResult<T = any> {
  status: number;
  data: T;
  meta: Record<string, any>;
  message: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string>;
  readonly meta: Record<string, any>;
  constructor(status: number, code: string, message: string, meta: Record<string, any> = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.meta = meta;
    this.fields = typeof meta.errors === 'object' && meta.errors !== null ? (meta.errors as Record<string, string>) : {};
  }
}

export type AuthMode = 'none' | 'optional' | 'required';

export interface RequestOptions {
  query?: Record<string, string | number | undefined | null>;
  body?: unknown;
  auth?: AuthMode;
}

export interface Api {
  get<T = any>(path: string, opts?: RequestOptions): Promise<ApiResult<T>>;
  post<T = any>(path: string, body?: unknown, opts?: RequestOptions): Promise<ApiResult<T>>;
  put<T = any>(path: string, body?: unknown, opts?: RequestOptions): Promise<ApiResult<T>>;
  patch<T = any>(path: string, body?: unknown, opts?: RequestOptions): Promise<ApiResult<T>>;
  delete<T = any>(path: string, opts?: RequestOptions): Promise<ApiResult<T>>;
  /** Baixa um arquivo autenticado (ex.: PDF do certificado). */
  download(path: string, fallbackName?: string): Promise<{ blob: Blob; filename: string }>;
  login(email: string, password: string): Promise<SessionUser>;
  logout(): Promise<void>;
  /** Tenta retomar a sessão guardada. Devolve o usuário ou null. */
  restore(): Promise<SessionUser | null>;
  user(): SessionUser | null;
  /** Atualiza o nome guardado depois de editar o perfil. */
  setUserName(name: string): void;
}

export interface ApiDeps {
  baseUrl: string;
  fetch: typeof fetch;
  storage: StorageLike;
  /** Relógio em milissegundos (para testes). */
  now?: () => number;
  /** Chamado quando a sessão começa ou termina (user === null). */
  onSession?: (user: SessionUser | null) => void;
}

export const REFRESH_KEY = 'zt.academy.refresh';
export const USER_KEY = 'zt.academy.user';
const NETWORK_MESSAGE = 'Não foi possível falar com o servidor. Verifique sua conexão e tente de novo.';
const SKEW_MS = 30_000;

function buildUrl(base: string, path: string, query?: RequestOptions['query']): string {
  const url = new URL(`/api/v1${path}`, base);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  return url.toString();
}

async function parse(res: Response): Promise<{ ok: boolean; body: any }> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { ok: res.ok, body };
}

function toError(res: Response, body: any): ApiError {
  const meta = body?.meta ?? {};
  const message = typeof body?.message === 'string' && body.message !== '' ? body.message : 'Algo deu errado. Tente novamente em instantes.';
  return new ApiError(res.status, typeof meta.code === 'string' ? meta.code : `HTTP_${res.status}`, message, meta);
}

export function createApi(deps: ApiDeps): Api {
  const now = deps.now ?? Date.now;
  let accessToken: string | null = null;
  let accessExpiresAt = 0;
  let user: SessionUser | null = null;
  let refreshing: Promise<void> | null = null;

  const emit = (u: SessionUser | null): void => {
    user = u;
    deps.onSession?.(u);
  };

  const clear = (): void => {
    accessToken = null;
    accessExpiresAt = 0;
    deps.storage.removeItem(REFRESH_KEY);
    deps.storage.removeItem(USER_KEY);
    if (user !== null) emit(null);
  };

  const readStoredUser = (): SessionUser | null => {
    try {
      const v = JSON.parse(deps.storage.getItem(USER_KEY) ?? 'null');
      return v && typeof v.id === 'string' && typeof v.name === 'string' ? (v as SessionUser) : null;
    } catch {
      return null;
    }
  };

  const adopt = (data: any): void => {
    accessToken = data.accessToken;
    accessExpiresAt = now() + Number(data.expiresIn ?? 0) * 1000;
    deps.storage.setItem(REFRESH_KEY, data.refreshToken);
    if (data.user) {
      deps.storage.setItem(USER_KEY, JSON.stringify(data.user));
      emit(data.user as SessionUser);
    }
  };

  async function send(method: string, path: string, opts: RequestOptions, token: string | null): Promise<{ res: Response; body: any }> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    if (token !== null) headers.Authorization = `Bearer ${token}`;
    let res: Response;
    try {
      res = await deps.fetch(buildUrl(deps.baseUrl, path, opts.query), { method, headers, body });
    } catch {
      throw new ApiError(0, 'NETWORK', NETWORK_MESSAGE);
    }
    const parsed = await parse(res);
    return { res, body: parsed.body };
  }

  /** Renova o par de tokens; chamadas simultâneas esperam a mesma renovação (o token gira a cada uso). */
  function refresh(): Promise<void> {
    refreshing ??= (async () => {
      const rt = deps.storage.getItem(REFRESH_KEY);
      if (rt === null || rt === '') {
        clear();
        throw new ApiError(401, 'SESSION_ENDED', 'Sua sessão terminou. Entre novamente.');
      }
      const { res, body } = await send('POST', '/auth/refresh', { body: { refreshToken: rt } }, null);
      if (res.ok && body?.data?.accessToken) {
        if (!body.data.user && user === null) body.data.user = readStoredUser() ?? undefined;
        adopt(body.data);
        return;
      }
      if (res.status >= 500 || res.status === 429) throw toError(res, body);
      clear();
      throw new ApiError(401, 'SESSION_ENDED', 'Sua sessão terminou. Entre novamente.');
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<ApiResult<T>> {
    const auth = opts.auth ?? 'required';
    let token: string | null = null;
    if (auth !== 'none') {
      const fresh = accessToken !== null && now() < accessExpiresAt - SKEW_MS;
      if (!fresh && deps.storage.getItem(REFRESH_KEY) !== null) await refresh();
      token = accessToken;
      if (token === null && auth === 'required') throw new ApiError(401, 'SESSION_ENDED', 'Entre na sua conta para continuar.');
    }
    let out = await send(method, path, opts, token);
    if (out.res.status === 401 && token !== null) {
      await refresh();
      out = await send(method, path, opts, accessToken);
    }
    if (!out.res.ok) {
      if (out.res.status === 401 && token !== null) clear();
      throw toError(out.res, out.body);
    }
    return { status: out.res.status, data: out.body?.data as T, meta: out.body?.meta ?? {}, message: out.body?.message ?? '' };
  }

  return {
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body: body ?? undefined }),
    put: (path, body, opts) => request('PUT', path, { ...opts, body: body ?? undefined }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body: body ?? undefined }),
    delete: (path, opts) => request('DELETE', path, opts),

    async download(path, fallbackName = 'certificado.pdf') {
      const exec = async (token: string | null): Promise<Response> => {
        try {
          return await deps.fetch(buildUrl(deps.baseUrl, path), { method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} });
        } catch {
          throw new ApiError(0, 'NETWORK', NETWORK_MESSAGE);
        }
      };
      if (accessToken === null || now() >= accessExpiresAt - SKEW_MS) await refresh();
      let res = await exec(accessToken);
      if (res.status === 401) {
        await refresh();
        res = await exec(accessToken);
      }
      if (!res.ok) throw toError(res, await parse(res).then((p) => p.body));
      const cd = res.headers.get('Content-Disposition') ?? '';
      const name = /filename="?([A-Za-z0-9._-]+)"?/.exec(cd)?.[1] ?? fallbackName;
      return { blob: await res.blob(), filename: name };
    },

    async login(email, password) {
      const { data } = await request<any>('POST', '/auth/login', { body: { email, password }, auth: 'none' });
      adopt(data);
      return data.user as SessionUser;
    },

    async logout() {
      try {
        if (accessToken !== null || deps.storage.getItem(REFRESH_KEY) !== null) await request('POST', '/auth/logout', { auth: 'optional' });
      } catch {
        // sair sempre funciona localmente, mesmo se a API não responder
      } finally {
        clear();
      }
    },

    async restore() {
      if (user !== null) return user;
      if (deps.storage.getItem(REFRESH_KEY) === null) return null;
      try {
        await refresh();
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NETWORK') {
          const stored = readStoredUser();
          if (stored) user = stored;
          return stored;
        }
        return null;
      }
      return user;
    },

    user: () => user,

    setUserName(name) {
      if (user === null) return;
      emit({ ...user, name });
      deps.storage.setItem(USER_KEY, JSON.stringify(user));
    },
  };
}
