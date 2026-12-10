export interface RouteDef {
  name: string;
  /** Ex.: /cursos/:slug. Segmentos ":x" casam um segmento qualquer, sem barra. */
  pattern: string;
}

export interface Matched {
  name: string;
  params: Record<string, string>;
  query: Record<string, string>;
  path: string;
}

export function splitUrl(url: string): { path: string; query: Record<string, string> } {
  const [rawPath = '/', rawQuery = ''] = url.split('#')[0]!.split('?');
  let path = rawPath === '' ? '/' : rawPath;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const query: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(rawQuery)) query[k] ??= v;
  return { path, query };
}

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

export function matchRoute(routes: readonly RouteDef[], url: string): Matched | null {
  const { path, query } = splitUrl(url);
  const parts = path.split('/').filter(Boolean);
  for (const r of routes) {
    const pat = r.pattern.split('/').filter(Boolean);
    if (pat.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (const [i, p] of pat.entries()) {
      const seg = parts[i] as string;
      if (p.startsWith(':')) {
        const v = safeDecode(seg);
        if (v === null || v === '') {
          ok = false;
          break;
        }
        params[p.slice(1)] = v;
      } else if (p !== seg) {
        ok = false;
        break;
      }
    }
    if (ok) return { name: r.name, params, query, path };
  }
  return null;
}

/** Só aceita caminhos internos como destino de redirecionamento (evita redirecionar para outro site). */
export function safeNext(next: string | undefined | null, fallback = '/painel'): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return fallback;
  if (/[\u0000-\u001f]/.test(next)) return fallback;
  return next;
}

export const enc = encodeURIComponent;
