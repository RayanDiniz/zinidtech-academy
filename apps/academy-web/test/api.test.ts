import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, createApi, REFRESH_KEY, USER_KEY, type SessionUser } from '../src/client/api.ts';
import { errEnvelope, F, json, memoryStorage, okEnvelope, scriptedFetch } from './helpers.ts';

const BASE = 'https://api.exemplo.test';
const USER: SessionUser = { id: 'u1', name: 'Maria Souza', email: 'maria@exemplo.test', role: 'STUDENT' };
const tokens = (n: number, extra: Record<string, unknown> = {}) => ({ accessToken: `A${n}`, refreshToken: `R${n}`, expiresIn: 900, user: USER, ...extra });

function setup(handler: Parameters<typeof scriptedFetch>[0], stored: Record<string, string> = {}) {
  const f = scriptedFetch(handler);
  const storage = memoryStorage(stored);
  let t = 1_000_000;
  const sessions: (SessionUser | null)[] = [];
  const api = createApi({ baseUrl: BASE, fetch: f.fetch, storage, now: () => t, onSession: (u) => sessions.push(u) });
  return { api, storage, calls: f.calls, sessions, advance: (ms: number) => (t += ms) };
}

describe('cliente da API: login e sessão', () => {
  it('login guarda o token de renovação e usa o de acesso nas chamadas seguintes', async () => {
    const t = setup((c) => (c.path === '/auth/login' ? okEnvelope(tokens(1)) : okEnvelope([])));
    const user = await t.api.login('maria@exemplo.test', 'segredo-longo-1');
    assert.equal(user.name, 'Maria Souza');
    assert.equal(t.storage.getItem(REFRESH_KEY), 'R1');
    assert.equal(t.calls[0]?.auth, null, 'o login não manda Authorization');
    await t.api.get('/me/courses');
    assert.equal(t.calls[1]?.auth, 'Bearer A1');
    assert.deepEqual(t.sessions, [USER]);
  });

  it('login com a resposta real da API (fixture)', async () => {
    const t = setup(() => json(200, F.login));
    const u = await t.api.login('a@b.com', 'x');
    assert.equal(u.role, 'STUDENT');
    assert.equal(t.storage.getItem(REFRESH_KEY), 'REFRESH-TOKEN-DE-TESTE');
  });

  it('401 renova uma vez e repete a chamada', async () => {
    let first = true;
    const t = setup((c) => {
      if (c.path === '/auth/refresh') return okEnvelope(tokens(2));
      if (c.path === '/me/courses' && first) {
        first = false;
        return errEnvelope(401, 'UNAUTHORIZED', 'Token expirado');
      }
      return okEnvelope(['ok']);
    }, { [REFRESH_KEY]: 'R1' });
    const r = await t.api.get('/me/courses');
    assert.deepEqual(r.data, ['ok']);
    assert.deepEqual(t.calls.map((c) => c.path), ['/auth/refresh', '/me/courses', '/auth/refresh', '/me/courses']);
    assert.equal(t.calls[3]?.auth, 'Bearer A2');
    assert.equal(t.calls[0]?.body.refreshToken, 'R1');
    assert.equal(t.calls[2]?.body.refreshToken, 'R2', 'a segunda renovação usa o token que acabou de girar');
    assert.equal(t.storage.getItem(REFRESH_KEY), 'R2', 'o token de renovação girou');
  });

  it('chamadas simultâneas esperam a MESMA renovação (o token gira a cada uso)', async () => {
    const t = setup((c) => (c.path === '/auth/refresh' ? okEnvelope(tokens(2)) : okEnvelope([])), { [REFRESH_KEY]: 'R1' });
    await Promise.all([t.api.get('/me/courses'), t.api.get('/me/orders'), t.api.get('/users/me')]);
    assert.equal(t.calls.filter((c) => c.path === '/auth/refresh').length, 1);
  });

  it('renova antes de expirar (margem de 30 s)', async () => {
    const t = setup((c) => (c.path === '/auth/login' ? okEnvelope(tokens(1, { expiresIn: 60 })) : c.path === '/auth/refresh' ? okEnvelope(tokens(2)) : okEnvelope([])));
    await t.api.login('a@b.com', 'x');
    await t.api.get('/me/courses');
    assert.equal(t.calls.filter((c) => c.path === '/auth/refresh').length, 0, 'ainda válido');
    t.advance(35_000);
    await t.api.get('/me/courses');
    assert.equal(t.calls.filter((c) => c.path === '/auth/refresh').length, 1, 'faltando menos de 30 s, renova');
    assert.equal(t.calls.at(-1)?.auth, 'Bearer A2');
  });

  it('renovação recusada encerra a sessão local e avisa', async () => {
    const t = setup((c) => (c.path === '/auth/refresh' ? errEnvelope(401, 'INVALID_TOKEN', 'Sessão inválida') : okEnvelope([])), { [REFRESH_KEY]: 'R1', [USER_KEY]: JSON.stringify(USER) });
    await t.api.restore();
    await assert.rejects(t.api.get('/me/courses'), (e: ApiError) => e.code === 'SESSION_ENDED');
    assert.equal(t.storage.getItem(REFRESH_KEY), null);
    assert.equal(t.storage.getItem(USER_KEY), null);
    assert.equal(t.api.user(), null);
  });

  it('rede fora na renovação NÃO derruba a sessão', async () => {
    const t = setup(() => { throw new TypeError('fetch failed'); }, { [REFRESH_KEY]: 'R1', [USER_KEY]: JSON.stringify(USER) });
    await assert.rejects(t.api.get('/me/courses'), (e: ApiError) => e.code === 'NETWORK');
    assert.equal(t.storage.getItem(REFRESH_KEY), 'R1');
  });

  it('erro 5xx na renovação também não derruba a sessão', async () => {
    const t = setup((c) => (c.path === '/auth/refresh' ? errEnvelope(503, 'SERVICE_UNAVAILABLE', 'Indisponível') : okEnvelope([])), { [REFRESH_KEY]: 'R1' });
    await assert.rejects(t.api.get('/me/courses'), (e: ApiError) => e.status === 503);
    assert.equal(t.storage.getItem(REFRESH_KEY), 'R1');
  });

  it('sem sessão, rota autenticada falha sem tocar a rede', async () => {
    const t = setup(() => okEnvelope([]));
    await assert.rejects(t.api.get('/me/courses'), (e: ApiError) => e.code === 'SESSION_ENDED');
    assert.equal(t.calls.length, 0);
  });

  it('rota pública não manda Authorization nem tenta renovar no 401', async () => {
    const t = setup(() => errEnvelope(401, 'INVALID_CREDENTIALS', 'E-mail ou senha inválidos.'), { [REFRESH_KEY]: 'R1' });
    await assert.rejects(t.api.post('/auth/login', { email: 'a@b.c' }, { auth: 'none' }), (e: ApiError) => e.code === 'INVALID_CREDENTIALS');
    assert.deepEqual(t.calls.map((c) => [c.path, c.auth]), [['/auth/login', null]]);
  });

  it('restore: sem token devolve null; com token devolve o usuário; sem rede usa o guardado', async () => {
    assert.equal(await setup(() => okEnvelope({})).api.restore(), null);
    const ok = setup(() => okEnvelope(tokens(2)), { [REFRESH_KEY]: 'R1' });
    assert.equal((await ok.api.restore())?.id, 'u1');
    const off = setup(() => { throw new TypeError('x'); }, { [REFRESH_KEY]: 'R1', [USER_KEY]: JSON.stringify(USER) });
    assert.equal((await off.api.restore())?.name, 'Maria Souza');
    const dead = setup(() => errEnvelope(401, 'INVALID_TOKEN', 'x'), { [REFRESH_KEY]: 'R1' });
    assert.equal(await dead.api.restore(), null);
    assert.equal(dead.storage.getItem(REFRESH_KEY), null);
  });

  it('logout limpa tudo mesmo se a API não responder', async () => {
    const t = setup((c) => (c.path === '/auth/logout' ? errEnvelope(500, 'INTERNAL', 'x') : okEnvelope(tokens(1))), { [REFRESH_KEY]: 'R1', [USER_KEY]: JSON.stringify(USER) });
    await t.api.restore();
    await t.api.logout();
    assert.equal(t.storage.getItem(REFRESH_KEY), null);
    assert.equal(t.api.user(), null);
    assert.equal(t.sessions.at(-1), null);
  });

  it('trocar o nome atualiza o usuário guardado', async () => {
    const t = setup(() => okEnvelope(tokens(1)));
    await t.api.login('a@b.c', 'x');
    t.api.setUserName('Maria S. Souza');
    assert.equal(t.api.user()?.name, 'Maria S. Souza');
    assert.equal(JSON.parse(t.storage.getItem(USER_KEY) as string).name, 'Maria S. Souza');
  });
});

describe('cliente da API: requisições e erros', () => {
  it('monta a URL com query sem valores vazios e envia JSON', async () => {
    const t = setup(() => okEnvelope([]));
    await t.api.get('/courses', { auth: 'none', query: { q: 'fibra óptica', page: 2, level: '', sort: undefined } });
    assert.equal(t.calls[0]?.path, '/courses?q=fibra+%C3%B3ptica&page=2');
    await t.api.post('/auth/forgot-password', { email: 'a@b.c' }, { auth: 'none' });
    assert.deepEqual(t.calls[1]?.body, { email: 'a@b.c' });
  });

  it('erro da API vira ApiError com código, mensagem e erros por campo', async () => {
    const t = setup(() => json(422, F.registerError));
    await assert.rejects(t.api.post('/auth/register', {}, { auth: 'none' }), (e: ApiError) => {
      assert.equal(e.status, 422);
      assert.equal(e.code, 'VALIDATION_ERROR');
      assert.equal(e.fields.cpf, 'Campo obrigatório.');
      assert.match(e.message, /Dados inválidos/);
      return true;
    });
  });

  it('corpo que não é JSON (ex.: página de erro de proxy) vira mensagem amigável', async () => {
    const t = setup(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    await assert.rejects(t.api.get('/courses', { auth: 'none' }), (e: ApiError) => e.status === 502 && e.code === 'HTTP_502' && !e.message.includes('<html>'));
  });

  it('rede fora vira NETWORK com mensagem clara', async () => {
    const t = setup(() => { throw new TypeError('fetch failed'); });
    await assert.rejects(t.api.get('/courses', { auth: 'none' }), (e: ApiError) => e.code === 'NETWORK' && /conex/.test(e.message));
  });

  it('204/corpo vazio de sucesso não quebra', async () => {
    const t = setup(() => new Response(null, { status: 204 }));
    const r = await t.api.get('/courses', { auth: 'none' });
    assert.equal(r.status, 204);
  });
});

describe('cliente da API: download', () => {
  const pdf = (headers: Record<string, string> = {}) => new Response(new Blob(['%PDF-1.4']), { status: 200, headers: { 'Content-Type': 'application/pdf', ...headers } });

  it('usa o nome do cabeçalho; se o navegador esconder, o nome sugerido', async () => {
    const a = setup((c) => (c.path === '/auth/refresh' ? okEnvelope(tokens(2)) : pdf({ 'Content-Disposition': 'attachment; filename="certificado-ZT-AAAA.pdf"' })), { [REFRESH_KEY]: 'R1' });
    assert.equal((await a.api.download('/me/certificates/1/pdf')).filename, 'certificado-ZT-AAAA.pdf');
    const b = setup((c) => (c.path === '/auth/refresh' ? okEnvelope(tokens(2)) : pdf()), { [REFRESH_KEY]: 'R1' });
    assert.equal((await b.api.download('/me/certificates/1/pdf', 'certificado-ZT-BBBB.pdf')).filename, 'certificado-ZT-BBBB.pdf');
    assert.equal((await b.api.download('/x')).filename, 'certificado.pdf');
  });

  it('certificado revogado (409) vira ApiError', async () => {
    const t = setup((c) => (c.path === '/auth/refresh' ? okEnvelope(tokens(2)) : errEnvelope(409, 'CONFLICT', 'Certificado revogado.')), { [REFRESH_KEY]: 'R1' });
    await assert.rejects(t.api.download('/me/certificates/1/pdf'), (e: ApiError) => e.status === 409 && e.message === 'Certificado revogado.');
  });

  it('manda o token e repete uma vez no 401', async () => {
    let n = 0;
    const t = setup((c) => (c.path === '/auth/refresh' ? okEnvelope(tokens(++n + 1)) : c.auth === 'Bearer A2' ? errEnvelope(401, 'UNAUTHORIZED', 'x') : pdf()), { [REFRESH_KEY]: 'R1' });
    await t.api.download('/me/certificates/1/pdf');
    assert.equal(t.calls.filter((c) => c.path === '/auth/refresh').length, 2);
  });
});
