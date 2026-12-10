import { request } from 'node:https';

export interface HttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}
export interface HttpResponse {
  status: number;
  body: string;
}
/** Costura de rede: em produção é o transporte mTLS abaixo; nos testes, um simulado. */
export type HttpTransport = (req: HttpRequest) => Promise<HttpResponse>;

const MAX_BODY_BYTES = 1_000_000;

/**
 * Transporte HTTPS com certificado de cliente (mTLS), como o Inter exige.
 * `cert` e `key` são o conteúdo dos arquivos .crt e .key da integração (lidos fora do repositório).
 * NUNCA foi executado contra o Inter neste desenvolvimento.
 */
export function createMtlsTransport(options: { cert: string; key: string; timeoutMs?: number }): HttpTransport {
  const timeout = options.timeoutMs ?? 15_000;
  return (req) =>
    new Promise<HttpResponse>((resolve, reject) => {
      const r = request(req.url, { method: req.method, headers: req.headers, cert: options.cert, key: options.key, timeout }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            r.destroy(new Error('resposta grande demais'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
      r.on('timeout', () => r.destroy(new Error('tempo esgotado')));
      r.on('error', reject);
      if (req.body !== undefined) r.write(req.body);
      r.end();
    });
}
