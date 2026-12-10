import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { matchRoute, safeNext, splitUrl } from '../src/client/router.ts';
import { PAGES, ROUTES } from '../src/client/pages.ts';

describe('roteador', () => {
  it('casa rotas e extrai parâmetros decodificados', () => {
    const m = matchRoute(ROUTES, '/painel/cursos/meu-curso/aulas/abc-123?x=1');
    assert.equal(m?.name, 'lesson');
    assert.deepEqual(m?.params, { slug: 'meu-curso', id: 'abc-123' });
    assert.equal(matchRoute(ROUTES, '/validar/zt%20x')?.params.code, 'zt x');
  });
  it('barra final, query e fragmento não atrapalham', () => {
    assert.equal(matchRoute(ROUTES, '/cursos/')?.name, 'catalog');
    assert.equal(matchRoute(ROUTES, '/cursos?q=a#topo')?.query.q, 'a');
    assert.equal(matchRoute(ROUTES, '/')?.name, 'home');
    assert.deepEqual(splitUrl('/a/?b=1&b=2'), { path: '/a', query: { b: '1' } });
  });
  it('rota desconhecida, segmento a mais ou escape inválido não casam', () => {
    assert.equal(matchRoute(ROUTES, '/nada'), null);
    assert.equal(matchRoute(ROUTES, '/cursos/a/b'), null);
    assert.equal(matchRoute(ROUTES, '/cursos/%E0%A4%A'), null);
    assert.deepEqual(matchRoute(ROUTES, '/painel/pedidos/'), matchRoute(ROUTES, '/painel/pedidos'));
  });
  it('nomes e padrões das páginas são únicos', () => {
    assert.equal(new Set(PAGES.map((p) => p.name)).size, PAGES.length);
    assert.equal(new Set(PAGES.map((p) => p.pattern)).size, PAGES.length);
  });
  it('páginas privadas ficam sob /painel; as de conta não são indexadas', () => {
    for (const p of PAGES) {
      // /painel: área do aluno. /admin: administração, sempre com papéis definidos (ver admin.test.ts).
      assert.equal(p.auth, p.pattern.startsWith('/painel') || p.pattern.startsWith('/admin'), p.name);
      assert.equal(p.roles !== undefined, p.pattern.startsWith('/admin'), `${p.name}: só /admin tem papéis`);
      if (p.auth) assert.ok(p.noindex, `${p.name} deveria ser noindex`);
    }
  });
  it('redirecionamento só para caminho interno', () => {
    assert.equal(safeNext('/cursos/x'), '/cursos/x');
    assert.equal(safeNext('//malicioso.com'), '/painel');
    assert.equal(safeNext('https://malicioso.com'), '/painel');
    assert.equal(safeNext('/\\malicioso.com'), '/painel');
    assert.equal(safeNext('/a\nb'), '/painel');
    assert.equal(safeNext(undefined), '/painel');
    assert.equal(safeNext('javascript:alert(1)', '/x'), '/x');
  });
});
