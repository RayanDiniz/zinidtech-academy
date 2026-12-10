/** Normaliza para "origem" (esquema + host + porta). Devolve null se não for uma URL http(s) válida. */
export function toOrigin(value: string): string | null {
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Decide o CORS de uma requisição. Só reflete a origem se ela estiver na lista;
 * nunca usa "*" e nunca habilita credenciais (a API usa Authorization por cabeçalho, não cookies).
 */
export function corsHeaders(origin: string | undefined, allowed: ReadonlySet<string>): Record<string, string> {
  const headers: Record<string, string> = { Vary: 'Origin' };
  if (origin !== undefined && allowed.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    // Sem isto o navegador esconde esses cabeçalhos do JavaScript da Academy (nome do PDF, código do erro para suporte, espera do limite).
    headers['Access-Control-Expose-Headers'] = 'Content-Disposition, X-Request-Id, Retry-After';
  }
  return headers;
}

export function preflightHeaders(
  origin: string | undefined,
  allowed: ReadonlySet<string>,
  methods: readonly string[],
): Record<string, string> {
  const headers = corsHeaders(origin, allowed);
  if (headers['Access-Control-Allow-Origin'] !== undefined) {
    headers['Access-Control-Allow-Methods'] = [...methods, 'OPTIONS'].join(', ');
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization';
    headers['Access-Control-Max-Age'] = '600';
  }
  return headers;
}
