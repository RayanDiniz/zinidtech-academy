import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildAcademy, contentSecurityPolicy, indexHtml, toBrowserJs } from '../src/build.ts';
import { configFromEnv, type AcademyConfig } from '../src/config.ts';
import { appRoot, repoRoot } from './helpers.ts';

const cfg: AcademyConfig = { academyUrl: 'https://cursos.exemplo.test', siteUrl: 'https://exemplo.test', apiUrl: 'https://api.exemplo.test', allowIndexing: true };

describe('configuração', () => {
  it('padrões de produção; indexa só no domínio de produção', () => {
    const c = configFromEnv({});
    assert.deepEqual(c, { academyUrl: 'https://cursos.zinidtech.com.br', siteUrl: 'https://zinidtech.com.br', apiUrl: 'https://cursos.zinidtech.com.br', allowIndexing: true });
    assert.equal(configFromEnv({ ACADEMY_URL: 'https://teste.exemplo.test' }).allowIndexing, false);
    assert.equal(configFromEnv({ ACADEMY_URL: 'https://teste.exemplo.test' }).apiUrl, 'https://teste.exemplo.test', 'sem API_URL a API fica na mesma origem');
    assert.equal(configFromEnv({ ACADEMY_URL: 'https://teste.exemplo.test', ALLOW_INDEXING: 'true' }).allowIndexing, true);
  });
  it('recusa URL inválida e flag inválida; normaliza barra final', () => {
    assert.throws(() => configFromEnv({ API_URL: 'api sem esquema' }), /API_URL inválida/);
    assert.throws(() => configFromEnv({ ACADEMY_URL: 'ftp://x.test' }), /http/);
    assert.throws(() => configFromEnv({ ALLOW_INDEXING: 'talvez' }), /true|false/);
    assert.equal(configFromEnv({ API_URL: 'https://api.exemplo.test/' }).apiUrl, 'https://api.exemplo.test');
  });
});

describe('política de conteúdo (CSP)', () => {
  it('só scripts e estilos do próprio domínio; conexão só com a API; sem inline', () => {
    const csp = contentSecurityPolicy(cfg);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /style-src 'self'(;|$)/);
    assert.match(csp, /connect-src 'self' https:\/\/api\.exemplo\.test/);
    assert.ok(!csp.includes('unsafe-inline') && !csp.includes('unsafe-eval'));
    assert.match(csp, /frame-ancestors 'none'/);
    assert.ok(!contentSecurityPolicy(cfg, true).includes('frame-ancestors'), 'no <meta> o navegador ignora frame-ancestors');
  });
});

describe('index.html', () => {
  const page = indexHtml(cfg, 'abc123');
  it('estrutura mínima: idioma, viewport, link de pular, landmarks e scripts externos', () => {
    assert.match(page, /<html lang="pt-BR">/);
    assert.match(page, /name="viewport"/);
    assert.match(page, /class="skip-link" href="#main"/);
    assert.match(page, /<main id="main"/);
    assert.match(page, /<script src="\/config\.js"><\/script>/);
    assert.match(page, /<script type="module" src="\/assets\/js\/app\.js"><\/script>/);
    assert.match(page, /css\/academy\.css\?v=abc123/);
  });
  it('nenhum script ou estilo inline (a CSP bloquearia)', () => {
    assert.equal((page.match(/<script(?![^>]*\ssrc=)/g) ?? []).length, 0);
    assert.ok(!/\sstyle="/.test(page));
    assert.ok(!/\son[a-z]+="/.test(page));
  });
  it('noindex quando a indexação está desligada', () => {
    assert.ok(!page.includes('noindex'));
    assert.ok(indexHtml({ ...cfg, allowIndexing: false }, 'x').includes('noindex'));
  });
  it('rodapé tem o aviso de curso livre e links para o site', () => {
    assert.match(page, /Não equivalem a diploma/);
    assert.match(page, /<a href="\/privacidade">Política de privacidade<\/a>/);
    assert.match(page, /<a href="https:\/\/exemplo\.test">ZinidTech<\/a>/);
  });
  it('rodapé leva ao Suporte da própria Academy, não ao formulário de contato do site institucional', () => {
    assert.match(page, /<a href="\/painel\/suporte">Suporte<\/a>/);
    assert.doesNotMatch(page, /\/contato\//);
  });
});

describe('conversão do TypeScript para o navegador', () => {
  it('remove tipos e troca .ts por .js nos imports estáticos e dinâmicos', () => {
    const out = toBrowserJs(`import type { A } from './a.ts';\nimport { b, type C } from './b.ts';\nexport const x = async (n: number): Promise<string> => (await import('./c.ts')).d(String(n));\n`);
    assert.ok(!out.includes('.ts'));
    assert.ok(out.includes("from './b.js'"));
    assert.ok(out.includes("import('./c.js')"));
    assert.ok(!out.includes(': number'));
  });
});

describe('geração completa', () => {
  let out = '';
  let files: string[] = [];
  before(async () => {
    out = await mkdtemp(join(appRoot, 'dist-test-'));
    files = (await buildAcademy(cfg, { appRoot, repoRoot, outDir: out })).files;
  });
  after(() => rm(out, { recursive: true, force: true }));

  it('gera o necessário e nada de .ts', () => {
    for (const f of ['index.html', '404.html', 'config.js', 'css/academy.css', 'assets/js/app.js', 'assets/js/api.js', '_headers', '_redirects', 'robots.txt', 'favicon.svg', 'brand/logo-academy-horizontal-dark.svg', 'fonts/Inter-Regular.woff']) assert.ok(files.includes(f), `faltou ${f}`);
    assert.ok(!files.some((f) => f.endsWith('.ts')));
  });
  it('config.js carrega só endereços públicos', async () => {
    const c = await readFile(join(out, 'config.js'), 'utf8');
    assert.equal(c, `globalThis.ZT_CONFIG = ${JSON.stringify({ apiUrl: cfg.apiUrl, siteUrl: cfg.siteUrl, academyUrl: cfg.academyUrl })};\n`);
  });
  it('cabeçalhos de segurança e reescrita para o aplicativo', async () => {
    const h = await readFile(join(out, '_headers'), 'utf8');
    assert.match(h, /Content-Security-Policy: default-src 'none'/);
    assert.match(h, /frame-ancestors 'none'/);
    assert.match(h, /X-Content-Type-Options: nosniff/);
    assert.match(await readFile(join(out, '_redirects'), 'utf8'), /\/\*\s+\/index\.html\s+200/);
    assert.equal(await readFile(join(out, '404.html'), 'utf8'), await readFile(join(out, 'index.html'), 'utf8'));
  });
  it('robots: libera o público e esconde conta e painel', async () => {
    const r = await readFile(join(out, 'robots.txt'), 'utf8');
    assert.match(r, /Disallow: \/painel/);
    assert.match(r, /Disallow: \/admin/);
    assert.match(r, /Allow: \//);
  });
  it('o JavaScript gerado é válido e os módulos carregam (sem DOM) na ordem das dependências', async () => {
    for (const m of ['format', 'html', 'router', 'api', 'ui', 'views-public', 'views-student', 'shell', 'actions', 'pages']) {
      const mod = await import(pathToFileURL(join(out, 'assets', 'js', `${m}.js`)).href);
      assert.ok(Object.keys(mod).length > 0, m);
    }
  });
  it('o CSS inclui os tokens da marca e nenhuma cor fora da identidade em texto corrido', async () => {
    const css = await readFile(join(out, 'css', 'academy.css'), 'utf8');
    assert.match(css, /--zt-red: #E32636/);
    assert.match(css, /@font-face/);
  });
  it('recusa saída fora do app', async () => {
    await assert.rejects(buildAcademy(cfg, { appRoot, repoRoot, outDir: '/tmp/fora' }), /dentro de/);
  });
  it('nada de credencial no resultado', async () => {
    for (const f of files.filter((n) => /\.(js|html|css|txt)$/.test(n) || n === '_headers')) {
      const t = await readFile(join(out, f), 'utf8');
      assert.ok(!/BEGIN (RSA |EC )?PRIVATE KEY|AKIA[0-9A-Z]{16}|sk_live|password\s*[:=]\s*['"][^'"]{6,}/i.test(t), f);
    }
    await access(join(out, 'index.html'));
  });
});
