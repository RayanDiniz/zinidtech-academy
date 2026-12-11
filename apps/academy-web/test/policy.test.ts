import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PAGES, pageByName } from '../src/client/pages.ts';
import { POLICY_HTML, POLICY_VERSION } from '../src/client/policy-content.ts';
import { convert, generate } from '../scripts/gen-policy.ts';
import { matchRoute } from '../src/client/router.ts';
import { ROUTES } from '../src/client/pages.ts';
import type { ViewCtx } from '../src/client/views-public.ts';

const md = readFileSync(fileURLToPath(new URL('../../../docs/POLITICA-PRIVACIDADE.md', import.meta.url)), 'utf8');
const ctx: ViewCtx = { user: null, siteUrl: 'https://zinidtech.com.br', academyUrl: 'https://cursos.zinidtech.com.br' };

describe('página da política de privacidade', () => {
  it('o conteúdo gerado está em dia com o texto em docs/', () => {
    const cur = readFileSync(fileURLToPath(new URL('../src/client/policy-content.ts', import.meta.url)), 'utf8');
    assert.equal(cur, generate(md));
  });
  it('versão 1.0, 13 seções e as 4 tabelas', () => {
    assert.equal(POLICY_VERSION, '1.0');
    assert.equal((POLICY_HTML.match(/<h2>/g) ?? []).length, 13);
    assert.equal((POLICY_HTML.match(/<table/g) ?? []).length, 4);
  });
  it('não vaza a nota interna do repositório nem marcação crua', () => {
    assert.ok(!POLICY_HTML.includes('Texto revisado'));
    assert.ok(!POLICY_HTML.includes('PENDENCIAS'));
    assert.ok(!POLICY_HTML.includes('**'));
    assert.ok(!/<script|onerror|javascript:/i.test(POLICY_HTML));
  });
  it('conversor: escapa HTML e aceita só links https', () => {
    const r = convert('Versão: 9\n\n## T\n\n<img src=x onerror=1> [a](javascript:alert(1)) [b](https://ok.test/x)\n').html;
    assert.ok(!r.includes('<img'));
    assert.ok(!r.includes('href="javascript'));
    assert.match(r, /<a href="https:\/\/ok\.test\/x" target="_blank" rel="noopener noreferrer">b<\/a>/);
  });
  it('rota pública /privacidade, indexável, sem chamada à API', async () => {
    const p = pageByName('privacy')!;
    assert.equal(matchRoute(ROUTES, '/privacidade')?.name, 'privacy');
    assert.equal(p.auth, false);
    assert.ok(!p.noindex);
    assert.equal(await p.load({} as never, {} as never), null);
    const v = p.render(null, ctx, {} as never).value;
    assert.match(v, /<h1>Política de Privacidade da ZinidTech Academy<\/h1>/);
    assert.match(v, /privacidade@zinidtech\.com\.br/);
  });
  it('cadastro e rodapé apontam para a página', () => {
    const reg = pageByName('register')!.render(null, ctx, { query: {}, params: {}, name: '', path: '' } as never).value;
    assert.match(reg, /<a href="\/privacidade"/);
    assert.ok(PAGES.some((x) => x.name === 'privacy'));
  });
});
