/**
 * Servidor estático local para ver o resultado de `npm run build`. Só para desenvolvimento.
 * Rotas sem arquivo caem no index.html (o aplicativo resolve o caminho no navegador).
 * Variáveis: PORT (padrão 5174, a porta de ACADEMY_URL no .env.example) e SERVE_DIR (padrão dist).
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = resolve(appDir, process.env.SERVE_DIR ?? 'dist');
const port = Number(process.env.PORT ?? 5174);

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
};

async function fileFor(urlPath: string): Promise<string | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  } catch {
    return null;
  }
  const target = normalize(join(root, decoded));
  if (target !== root && !target.startsWith(root + sep)) return null;
  try {
    const info = await stat(target);
    return info.isFile() ? target : null;
  } catch {
    return null;
  }
}

createServer(async (req, res) => {
  try {
    const hit = await fileFor(req.url ?? '/');
    const file = hit ?? join(root, 'index.html');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Erro interno');
  }
}).listen(port, '127.0.0.1', () => console.log(`Servindo ${root} em http://127.0.0.1:${port}`));
