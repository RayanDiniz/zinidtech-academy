import type { HttpTransport } from './inter/transport.ts';

const MAX_BODY_BYTES = 1_000_000;

/** Transporte HTTPS comum (sem certificado de cliente), para provedores que autenticam por token. */
export function createFetchTransport(options: { timeoutMs?: number } = {}): HttpTransport {
  const timeout = options.timeoutMs ?? 15_000;
  return async (req) => {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      ...(req.body !== undefined ? { body: req.body } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new Error('resposta grande demais');
    return { status: res.status, body: text };
  };
}
