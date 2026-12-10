import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import type { AcademyConfig } from './config.ts';
import { escapeHtml } from './client/html.ts';

export interface BuildPaths {
  appRoot: string;
  repoRoot: string;
  outDir: string;
}

const BRAND_FILES = [
  ['academy/logo-academy-horizontal-dark.svg', 'brand/logo-academy-horizontal-dark.svg'],
  ['academy/favicon.svg', 'favicon.svg'],
  ['academy/favicon.ico', 'favicon.ico'],
  ['academy/png/apple-touch-icon.png', 'apple-touch-icon.png'],
  ['zinidtech/pattern-traces.svg', 'brand/pattern-traces.svg'],
] as const;

/** Política de conteúdo: só scripts e estilos do próprio domínio; a API é a única origem externa permitida para conexões. */
export function contentSecurityPolicy(cfg: AcademyConfig, forMeta = false): string {
  const parts = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' https:",
    "font-src 'self'",
    `connect-src 'self' ${cfg.apiUrl}`,
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ];
  // frame-ancestors só vale como cabeçalho HTTP; dentro de <meta> o navegador o ignora e reclama.
  return (forMeta ? parts.filter((p) => !p.startsWith('frame-ancestors')) : parts).join('; ');
}

/** Troca os imports ".ts" por ".js" depois de remover os tipos (o navegador só entende JavaScript). */
export function toBrowserJs(source: string): string {
  const js = stripTypeScriptTypes(source, { mode: 'strip' });
  return js.replace(/(\bfrom\s+|\bimport\s*\(\s*)(['"])(\.\.?\/[^'"]+)\.ts\2/g, '$1$2$3.js$2');
}

export function indexHtml(cfg: AcademyConfig, cssVersion: string): string {
  const csp = contentSecurityPolicy(cfg, true);
  const noindex = cfg.allowIndexing ? '' : '\n<meta name="robots" content="noindex, follow">';
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ZinidTech Academy</title>
<meta name="description" content="Cursos livres de capacitação profissional da ZinidTech, com certificado validável por QR Code.">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="theme-color" content="#101114">
<meta name="color-scheme" content="dark">${noindex}
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/fonts/Inter-Regular.woff" as="font" type="font/woff" crossorigin>
<link rel="stylesheet" href="/css/academy.css?v=${cssVersion}">
</head>
<body>
<a class="skip-link" href="#main">Ir para o conteúdo</a>
<header class="site-header" id="site-header"></header>
<main id="main" tabindex="-1"><noscript><div class="noscript"><h1>Ative o JavaScript</h1><p>A ZinidTech Academy precisa de JavaScript para funcionar. Ative-o no navegador e recarregue a página.</p></div></noscript></main>
<footer class="site-footer"><div class="container">
<p>ZinidTech Academy: cursos livres de capacitação profissional. Não equivalem a diploma de curso técnico ou de graduação reconhecido pelo MEC.</p>
<p><a href="${escapeHtml(cfg.siteUrl)}">ZinidTech</a> · <a href="${escapeHtml(cfg.siteUrl)}/privacidade/">Política de privacidade</a> · <a href="/painel/suporte">Suporte</a></p>
</div></footer>
<script src="/config.js"></script>
<script type="module" src="/assets/js/app.js"></script>
</body>
</html>
`;
}

async function listFiles(root: string, sub = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, sub), { withFileTypes: true })) {
    const rel = sub === '' ? e.name : `${sub}/${e.name}`;
    if (e.isDirectory()) out.push(...(await listFiles(root, rel)));
    else out.push(rel);
  }
  return out;
}

async function write(outDir: string, file: string, data: string): Promise<void> {
  const target = join(outDir, file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, data, 'utf8');
}

export async function buildAcademy(cfg: AcademyConfig, paths: BuildPaths): Promise<{ files: string[] }> {
  const appRoot = resolve(paths.appRoot);
  const repoRoot = resolve(paths.repoRoot);
  const outDir = resolve(paths.outDir);
  if (outDir === appRoot || !outDir.startsWith(appRoot + sep)) throw new Error(`A pasta de saída precisa ficar dentro de ${appRoot}`);

  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const tokens = await readFile(join(repoRoot, 'packages', 'ui', 'tokens', 'tokens.css'), 'utf8');
  const sheet = await readFile(join(appRoot, 'public', 'css', 'academy.css'), 'utf8');
  const css = `${tokens}\n${sheet}`;
  const cssVersion = createHash('sha256').update(css).digest('hex').slice(0, 8);

  await cp(join(appRoot, 'public', 'fonts'), join(outDir, 'fonts'), { recursive: true });
  await write(outDir, 'css/academy.css', css);

  const clientDir = join(appRoot, 'src', 'client');
  for (const f of (await readdir(clientDir)).filter((n) => n.endsWith('.ts'))) {
    await write(outDir, `assets/js/${f.replace(/\.ts$/, '.js')}`, toBrowserJs(await readFile(join(clientDir, f), 'utf8')));
  }

  for (const [from, to] of BRAND_FILES) {
    const target = join(outDir, to);
    await mkdir(dirname(target), { recursive: true });
    await cp(join(repoRoot, 'assets', 'branding', from), target);
  }

  const publicConfig = { apiUrl: cfg.apiUrl, siteUrl: cfg.siteUrl, academyUrl: cfg.academyUrl };
  await write(outDir, 'config.js', `globalThis.ZT_CONFIG = ${JSON.stringify(publicConfig)};\n`);

  const index = indexHtml(cfg, cssVersion);
  await write(outDir, 'index.html', index);
  // Hospedagens sem regra de reescrita servem o 404.html: ele carrega o mesmo aplicativo.
  await write(outDir, '404.html', index);
  await write(outDir, '_redirects', '/*  /index.html  200\n');
  await write(
    outDir,
    '_headers',
    `/*\n  Content-Security-Policy: ${contentSecurityPolicy(cfg)}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: DENY\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n\n/assets/*\n  Cache-Control: no-cache\n\n/css/*\n  Cache-Control: no-cache\n\n/fonts/*\n  Cache-Control: public, max-age=31536000, immutable\n`,
  );
  await write(
    outDir,
    'robots.txt',
    cfg.allowIndexing
      ? `User-agent: *\nDisallow: /painel\nDisallow: /admin\nDisallow: /entrar\nDisallow: /cadastrar\nDisallow: /confirmar-email\nDisallow: /redefinir-senha\nAllow: /\n`
      : `User-agent: *\nDisallow: /\n`,
  );

  return { files: (await listFiles(outDir)).sort() };
}
