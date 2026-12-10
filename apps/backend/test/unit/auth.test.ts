import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createPrivilegedUser } from '../../src/modules/auth/service.ts';
import type { ApiResponse } from '../../src/http/types.ts';
import { harness, type Harness } from '../helpers/fakes.ts';

const CPF_A = '52998224725';
const CPF_B = '11144477735';
const PASS = 'Cadeado-Azul-71';
const NEW_PASS = 'Janela-Verde-92x';
const API = '/api/v1';

const reg = (over: Record<string, unknown> = {}) => ({ name: 'Maria Souza', email: 'maria@exemplo.com.br', cpf: CPF_A, password: PASS, consent: true, ...over });

function req(h: Harness, method: string, path: string, body?: unknown, token?: string): Promise<ApiResponse> {
  const headers: Record<string, string> = { 'user-agent': 'teste/1.0' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const [pathname = '', qs = ''] = path.split('?');
  const query: Record<string, string> = Object.fromEntries(new URLSearchParams(qs));
  return h.call(method, `${API}${pathname}`, { headers, body, query });
}
const post = (h: Harness, path: string, body?: unknown, token?: string) => req(h, 'POST', path, body, token);
const data = (r: ApiResponse): any => r.body?.data;

/** Último token enviado por e-mail (o link tem ?token=). */
function lastToken(h: Harness, subject: RegExp): string {
  const m = [...h.mailer.sent].reverse().find((x) => subject.test(x.subject));
  assert.ok(m, `e-mail com assunto ${subject} não foi enviado`);
  const t = /token=([A-Za-z0-9_-]{43})/.exec(m.text)?.[1];
  assert.ok(t, 'link sem token');
  return t;
}

async function registered(h: Harness, over: Record<string, unknown> = {}) {
  assert.equal((await post(h, '/auth/register', reg(over))).status, 201);
  await h.flush();
  assert.equal((await post(h, '/auth/verify-email', { token: lastToken(h, /Confirme/) })).status, 200);
}
async function loggedIn(h: Harness, email = 'maria@exemplo.com.br', password = PASS) {
  const r = await post(h, '/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return data(r) as { accessToken: string; refreshToken: string; user: { id: string; role: string } };
}
function staff(h: Harness, role: 'SUPER_ADMIN' | 'ADMIN' | 'INSTRUCTOR' | 'STUDENT', email: string) {
  return h.authRepo.addUser({ name: `Pessoa ${role}`, email, role, passwordHash: `fake$${Buffer.from(PASS).toString('base64')}` });
}

describe('cadastro e confirmação de e-mail', () => {
  it('201 genérico; conta PENDING; CPF cifrado (sem número em claro); e-mail de confirmação; auditoria', async () => {
    const h = harness();
    const r = await post(h, '/auth/register', reg());
    assert.equal(r.status, 201);
    await h.flush();
    const u = await h.authRepo.findUserByEmail('maria@exemplo.com.br');
    assert.equal(u?.status, 'PENDING');
    assert.equal(u?.role, 'STUDENT');
    assert.ok(u?.cpfEncrypted?.startsWith('v1.'));
    assert.ok(!JSON.stringify([...h.authRepo.users.values()]).includes(CPF_A), 'CPF em claro no armazenamento');
    assert.match(h.mailer.sent[0]?.text ?? '', /cursos\.zinidtech\.com\.br\/verificar-email\?token=/);
    assert.deepEqual(h.audit.actions(), ['auth.registered']);
    assert.ok(!JSON.stringify(r.body).includes('maria'), 'resposta não pode ecoar dados');
  });

  it('422 com mensagens por campo: CPF inválido, senha fraca, sem consentimento, nome sem sobrenome', async () => {
    const h = harness();
    const r = await post(h, '/auth/register', reg({ cpf: '11111111111', password: '12345678901', consent: false, name: 'Maria' }));
    assert.equal(r.status, 422);
    const e = r.body?.meta.errors as Record<string, string>;
    assert.deepEqual(Object.keys(e).sort(), ['consent', 'cpf', 'name', 'password']);
    assert.equal(h.authRepo.users.size, 0);
    const missing = await post(h, '/auth/register', {});
    assert.equal(missing.status, 422);
    assert.equal((missing.body?.meta.errors as Record<string, string>).email, 'Campo obrigatório.');
  });

  it('anti-enumeração: e-mail ou CPF repetidos devolvem a MESMA resposta, sem criar conta; dono do e-mail é avisado', async () => {
    const h = harness();
    const first = await post(h, '/auth/register', reg());
    const sameEmail = await post(h, '/auth/register', reg({ cpf: CPF_B }));
    const sameCpf = await post(h, '/auth/register', reg({ email: 'outra@exemplo.com.br' }));
    for (const r of [sameEmail, sameCpf]) {
      assert.equal(r.status, first.status);
      assert.deepEqual(r.body, first.body);
    }
    await h.flush();
    assert.equal(h.authRepo.users.size, 1);
    const warned = h.mailer.sent.filter((m) => /Já existe/.test(m.subject));
    assert.equal(warned.length, 1);
    assert.equal(warned[0]?.to, 'maria@exemplo.com.br');
  });

  it('falha no envio de e-mail não derruba o cadastro nem vaza detalhes', async () => {
    const h = harness();
    h.mailer.fail = true;
    assert.equal((await post(h, '/auth/register', reg())).status, 201);
    await h.flush();
    assert.ok(h.logs.some((l) => l.event === 'auth.email_failed'));
    assert.ok(!JSON.stringify(h.logs).includes('maria@exemplo.com.br'));
  });

  it('verify-email: ativa a conta; token é de uso único; lixo e expirado dão 400 INVALID_TOKEN', async () => {
    const h = harness();
    assert.equal((await post(h, '/auth/register', reg())).status, 201);
    await h.flush();
    const t = lastToken(h, /Confirme/);
    assert.equal((await post(h, '/auth/verify-email', { token: t })).status, 200);
    assert.equal((await h.authRepo.findUserByEmail('maria@exemplo.com.br'))?.status, 'ACTIVE');
    const again = await post(h, '/auth/verify-email', { token: t });
    assert.equal(again.status, 400);
    assert.equal(again.body?.meta.code, 'INVALID_TOKEN');
    assert.equal((await post(h, '/auth/verify-email', { token: 'lixo' })).status, 400);
    assert.equal((await post(h, '/auth/verify-email', {})).status, 422);

    const h2 = harness();
    await post(h2, '/auth/register', reg());
    await h2.flush();
    h2.clock.t += 25 * 3600_000;
    assert.equal((await post(h2, '/auth/verify-email', { token: lastToken(h2, /Confirme/) })).status, 400);
  });

  it('resend-verification: resposta genérica; só PENDING recebe; no máximo 1 por minuto', async () => {
    const h = harness();
    await post(h, '/auth/register', reg());
    await h.flush();
    const sent = (): number => h.mailer.sent.length;
    assert.equal(sent(), 1);
    const a = await post(h, '/auth/resend-verification', { email: 'maria@exemplo.com.br' });
    const b = await post(h, '/auth/resend-verification', { email: 'ninguem@exemplo.com.br' });
    assert.equal(a.status, 202);
    assert.deepEqual(a.body, b.body);
    await h.flush();
    assert.equal(sent(), 1, 'dentro de 60 s não reenvia');
    h.clock.t += 61_000;
    await post(h, '/auth/resend-verification', { email: 'maria@exemplo.com.br' });
    await h.flush();
    assert.equal(sent(), 2);
    // O token antigo deixa de valer quando um novo é emitido.
    const [m1, m2] = h.mailer.sent;
    const tok = (m: typeof m1) => /token=([\w-]{43})/.exec(m?.text ?? '')?.[1];
    assert.equal((await post(h, '/auth/verify-email', { token: tok(m1) })).status, 400);
    assert.equal((await post(h, '/auth/verify-email', { token: tok(m2) })).status, 200);
  });
});

describe('login', () => {
  it('200 com accessToken (JWT), refreshToken e usuário público; sem hash de senha em lugar nenhum', async () => {
    const h = harness();
    await registered(h);
    const r = await post(h, '/auth/login', { email: 'MARIA@exemplo.com.br ', password: PASS });
    assert.equal(r.status, 200);
    const d = data(r);
    assert.equal(d.tokenType, 'Bearer');
    assert.equal(d.expiresIn, 900);
    assert.equal(d.accessToken.split('.').length, 3);
    assert.equal(d.refreshToken.length, 43);
    assert.deepEqual(Object.keys(d.user).sort(), ['email', 'id', 'name', 'role']);
    assert.ok(!JSON.stringify(r.body).includes('fake$'));
    assert.equal(r.headers['Cache-Control'], 'no-store');
    assert.ok(h.audit.actions().includes('auth.login'));
  });

  it('erro genérico idêntico para e-mail inexistente e senha errada; o hash é verificado nos dois casos', async () => {
    const h = harness();
    await registered(h);
    const before = h.hasher.calls;
    const a = await post(h, '/auth/login', { email: 'ninguem@exemplo.com.br', password: PASS });
    const b = await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: 'errada-errada-1' });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.deepEqual(a.body?.meta.code, 'INVALID_CREDENTIALS');
    assert.equal(a.body?.message, b.body?.message);
    assert.equal(a.headers['WWW-Authenticate'], 'Bearer');
    assert.ok(h.hasher.calls - before >= 2, 'inexistente também gasta uma verificação (timing)');
  });

  it('conta não confirmada: 403 EMAIL_NOT_VERIFIED só com a senha certa; senha errada continua 401', async () => {
    const h = harness();
    await post(h, '/auth/register', reg());
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: 'errada-errada-1' })).status, 401);
    const r = await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS });
    assert.equal(r.status, 403);
    assert.equal(r.body?.meta.code, 'EMAIL_NOT_VERIFIED');
  });

  it('conta suspensa não entra', async () => {
    const h = harness();
    await registered(h);
    const u = await h.authRepo.findUserByEmail('maria@exemplo.com.br');
    await h.authRepo.setStatus(u!.id, 'SUSPENDED');
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS })).status, 403);
  });

  it('bloqueio após falhas seguidas: mesmo a senha certa é recusada até passar o prazo', async () => {
    const h = harness();
    await registered(h);
    for (let i = 0; i < 3; i++) assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: 'errada-errada-1' })).status, 401);
    assert.ok(h.audit.actions().includes('auth.account_locked'));
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS })).status, 401);
    h.clock.t += 16 * 60_000;
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS })).status, 200);
  });

  it('corpo inválido: 422; Content-Type errado: 415', async () => {
    const h = harness();
    assert.equal((await post(h, '/auth/login', { email: 'a@b.co' })).status, 422);
    assert.equal((await post(h, '/auth/login', { email: 'a@b.co', password: 'x'.repeat(2000) })).status, 422);
    const r = await h.call('POST', `${API}/auth/login`, { headers: { 'content-type': 'text/plain' }, body: 'x' });
    assert.equal(r.status, 415);
  });

  it('limite de tentativas de login por IP: 429 com Retry-After', async () => {
    const h = harness({ config: { rateLimit: { windowMs: 60_000, globalMax: 1000, supportMax: 5, loginMax: 3, authMax: 1000 } } });
    for (let i = 0; i < 3; i++) assert.equal((await post(h, '/auth/login', { email: 'x@exemplo.com.br', password: 'qualquer-coisa-1' })).status, 401);
    const r = await post(h, '/auth/login', { email: 'x@exemplo.com.br', password: 'qualquer-coisa-1' });
    assert.equal(r.status, 429);
    assert.ok(r.headers['Retry-After']);
  });
});

describe('proteção das rotas autenticadas', () => {
  it('sem token, token malformado, adulterado ou expirado: 401 com WWW-Authenticate', async () => {
    const h = harness();
    await registered(h);
    const { accessToken } = await loggedIn(h);
    const no = await req(h, 'GET', '/users/me');
    assert.equal(no.status, 401);
    assert.equal(no.headers['WWW-Authenticate'], 'Bearer');
    assert.equal((await req(h, 'GET', '/users/me', undefined, 'lixo')).status, 401);
    const [a, b, c] = accessToken.split('.');
    assert.equal((await req(h, 'GET', '/users/me', undefined, `${a}.${b}.${c!.slice(0, -2)}xx`)).status, 401);
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${b}.`;
    assert.equal((await req(h, 'GET', '/users/me', undefined, none)).status, 401);
    assert.equal((await req(h, 'GET', '/users/me', undefined, accessToken)).status, 200);
    h.clock.t += 16 * 60_000;
    assert.equal((await req(h, 'GET', '/users/me', undefined, accessToken)).status, 401);
  });

  it('esquema diferente de Bearer é recusado', async () => {
    const h = harness();
    const r = await h.call('GET', `${API}/users/me`, { headers: { authorization: 'Basic abc' } });
    assert.equal(r.status, 401);
  });
});

describe('refresh token (rotação e detecção de reuso)', () => {
  it('troca por novo par; o refresh antigo deixa de valer', async () => {
    const h = harness();
    await registered(h);
    const s = await loggedIn(h);
    const r = await post(h, '/auth/refresh', { refreshToken: s.refreshToken });
    assert.equal(r.status, 200);
    assert.notEqual(data(r).refreshToken, s.refreshToken);
    assert.equal((await req(h, 'GET', '/users/me', undefined, data(r).accessToken)).status, 200);
  });

  it('reuso de refresh já trocado revoga a família inteira (inclusive o token novo) e é auditado', async () => {
    const h = harness();
    await registered(h);
    const s = await loggedIn(h);
    const r1 = data(await post(h, '/auth/refresh', { refreshToken: s.refreshToken }));
    const replay = await post(h, '/auth/refresh', { refreshToken: s.refreshToken });
    assert.equal(replay.status, 401);
    assert.ok(h.audit.actions().includes('auth.refresh_reuse_detected'));
    assert.equal((await post(h, '/auth/refresh', { refreshToken: r1.refreshToken })).status, 401);
    assert.equal((await req(h, 'GET', '/users/me', undefined, r1.accessToken)).status, 401);
  });

  it('inválido, malformado, expirado ou de conta suspensa: 401 genérico', async () => {
    const h = harness();
    await registered(h);
    assert.equal((await post(h, '/auth/refresh', { refreshToken: 'x' })).status, 401);
    assert.equal((await post(h, '/auth/refresh', { refreshToken: 'A'.repeat(43) })).status, 401);
    assert.equal((await post(h, '/auth/refresh', {})).status, 422);
    const s = await loggedIn(h);
    h.clock.t += 31 * 86400_000;
    assert.equal((await post(h, '/auth/refresh', { refreshToken: s.refreshToken })).status, 401);
  });
});

describe('logout', () => {
  it('logout encerra a sessão: access e refresh deixam de valer na hora', async () => {
    const h = harness();
    await registered(h);
    const s = await loggedIn(h);
    assert.equal((await post(h, '/auth/logout', undefined, s.accessToken)).status, 200);
    assert.equal((await req(h, 'GET', '/users/me', undefined, s.accessToken)).status, 401);
    assert.equal((await post(h, '/auth/refresh', { refreshToken: s.refreshToken })).status, 401);
    assert.equal((await post(h, '/auth/logout')).status, 401);
  });

  it('logout-all encerra todas as sessões e informa quantas', async () => {
    const h = harness();
    await registered(h);
    const a = await loggedIn(h);
    const b = await loggedIn(h);
    const r = await post(h, '/auth/logout-all', undefined, a.accessToken);
    assert.equal(r.status, 200);
    assert.equal(data(r).sessions, 2);
    assert.equal((await req(h, 'GET', '/users/me', undefined, b.accessToken)).status, 401);
  });
});

describe('recuperação e troca de senha', () => {
  it('forgot-password: resposta idêntica para conta existente e inexistente; só a existente recebe e-mail; 1/min', async () => {
    const h = harness();
    await registered(h);
    const base = h.mailer.sent.length;
    const a = await post(h, '/auth/forgot-password', { email: 'maria@exemplo.com.br' });
    const b = await post(h, '/auth/forgot-password', { email: 'ninguem@exemplo.com.br' });
    assert.equal(a.status, 202);
    assert.deepEqual(a.body, b.body);
    await h.flush();
    assert.equal(h.mailer.sent.length, base + 1);
    await post(h, '/auth/forgot-password', { email: 'maria@exemplo.com.br' });
    await h.flush();
    assert.equal(h.mailer.sent.length, base + 1, 'cooldown de 60 s');
  });

  it('reset-password: troca a senha, encerra sessões, desbloqueia, token de uso único; a senha antiga para de funcionar', async () => {
    const h = harness();
    await registered(h);
    const s = await loggedIn(h);
    for (let i = 0; i < 3; i++) await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: 'errada-errada-1' });
    await post(h, '/auth/forgot-password', { email: 'maria@exemplo.com.br' });
    await h.flush();
    const t = lastToken(h, /Redefinição/);
    assert.equal((await post(h, '/auth/reset-password', { token: t, password: '12345678901' })).status, 422);
    const ok = await post(h, '/auth/reset-password', { token: t, password: NEW_PASS });
    assert.equal(ok.status, 200);
    assert.equal((await post(h, '/auth/reset-password', { token: t, password: NEW_PASS })).status, 400);
    assert.equal((await req(h, 'GET', '/users/me', undefined, s.accessToken)).status, 401);
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS })).status, 401);
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: NEW_PASS })).status, 200);
    await h.flush();
    assert.ok(h.mailer.sent.some((m) => /foi alterada/.test(m.subject)));
  });

  it('reset expira e não aceita token de confirmação de e-mail (tipos separados)', async () => {
    const h = harness();
    await post(h, '/auth/register', reg());
    await h.flush();
    assert.equal((await post(h, '/auth/reset-password', { token: lastToken(h, /Confirme/), password: NEW_PASS })).status, 400);
    const h2 = harness();
    await registered(h2);
    await post(h2, '/auth/forgot-password', { email: 'maria@exemplo.com.br' });
    await h2.flush();
    h2.clock.t += 31 * 60_000;
    assert.equal((await post(h2, '/auth/reset-password', { token: lastToken(h2, /Redefinição/), password: NEW_PASS })).status, 400);
  });

  it('change-password: exige a senha atual, aplica a política, encerra as OUTRAS sessões e avisa por e-mail', async () => {
    const h = harness();
    await registered(h);
    const a = await loggedIn(h);
    const b = await loggedIn(h);
    const wrong = await post(h, '/auth/change-password', { currentPassword: 'errada-errada-1', newPassword: NEW_PASS }, a.accessToken);
    assert.equal(wrong.status, 422);
    assert.ok((wrong.body?.meta.errors as Record<string, string>).currentPassword);
    assert.equal((await post(h, '/auth/change-password', { currentPassword: PASS, newPassword: '123' }, a.accessToken)).status, 422);
    assert.equal((await post(h, '/auth/change-password', { currentPassword: PASS, newPassword: PASS }, a.accessToken)).status, 422);
    assert.equal((await post(h, '/auth/change-password', { currentPassword: PASS, newPassword: NEW_PASS })).status, 401);
    const ok = await post(h, '/auth/change-password', { currentPassword: PASS, newPassword: NEW_PASS }, a.accessToken);
    assert.equal(ok.status, 200);
    assert.equal((await req(h, 'GET', '/users/me', undefined, a.accessToken)).status, 200, 'sessão atual continua');
    assert.equal((await req(h, 'GET', '/users/me', undefined, b.accessToken)).status, 401, 'outras sessões caem');
    await h.flush();
    assert.ok(h.mailer.sent.some((m) => /foi alterada/.test(m.subject)));
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: NEW_PASS })).status, 200);
  });

  it('senha atual errada repetida em change-password também bloqueia a conta (token roubado não adivinha a senha)', async () => {
    const h = harness();
    await registered(h);
    const a = await loggedIn(h);
    for (let i = 0; i < 3; i++) await post(h, '/auth/change-password', { currentPassword: 'errada-errada-1', newPassword: NEW_PASS }, a.accessToken);
    assert.equal((await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS })).status, 401);
  });
});

describe('perfil e sessões do próprio usuário', () => {
  it('GET /users/me: CPF só mascarado; nunca devolve hash de senha, CPF cifrado nem número completo', async () => {
    const h = harness();
    await registered(h);
    const s = await loggedIn(h);
    const r = await req(h, 'GET', '/users/me', undefined, s.accessToken);
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.body);
    assert.ok(!text.includes(CPF_A));
    assert.ok(!text.includes('fake$') && !text.includes('v1.'));
    assert.equal(data(r).email, 'maria@exemplo.com.br');
    assert.match(data(r).cpfMasked, /\*/);
    assert.ok(data(r).cpfMasked.endsWith('25'));
    assert.equal(data(r).emailVerified, true);
  });

  it('PATCH /users/me: altera nome e telefone; recusa e-mail, papel, CPF e corpo vazio', async () => {
    const h = harness();
    await registered(h);
    const s = await loggedIn(h);
    const ok = await req(h, 'PATCH', '/users/me', { name: '  Maria   S. Souza ', phone: '(98) 91234-5678' }, s.accessToken);
    assert.equal(ok.status, 200);
    assert.equal(data(ok).name, 'Maria S. Souza');
    assert.equal(data(ok).phone, '98912345678');
    for (const bad of [{ email: 'x@y.com' }, { role: 'ADMIN' }, { cpf: CPF_B }, {}, { name: 'x' }, { phone: 'abc' }]) {
      assert.equal((await req(h, 'PATCH', '/users/me', bad, s.accessToken)).status, 422, JSON.stringify(bad));
    }
    assert.equal((await req(h, 'PATCH', '/users/me', { phone: null }, s.accessToken)).status, 200);
    assert.equal((await h.authRepo.findUserByEmail('maria@exemplo.com.br'))?.role, 'STUDENT');
  });

  it('histórico de sessões marca a atual e mostra encerradas; só encerra sessão própria (404 para a de outro)', async () => {
    const h = harness();
    await registered(h);
    const a = await loggedIn(h);
    const b = await loggedIn(h);
    const list = await req(h, 'GET', '/users/me/sessions', undefined, b.accessToken);
    assert.equal(list.status, 200);
    assert.equal(data(list).length, 2);
    assert.equal(data(list).filter((x: any) => x.current).length, 1);
    const other = data(list).find((x: any) => !x.current);
    assert.equal((await req(h, 'DELETE', `/users/me/sessions/${other.id}`, undefined, b.accessToken)).status, 200);
    assert.equal((await req(h, 'GET', '/users/me', undefined, a.accessToken)).status, 401);
    assert.equal((await req(h, 'DELETE', `/users/me/sessions/${other.id}`, undefined, b.accessToken)).status, 404);
    assert.equal((await req(h, 'DELETE', '/users/me/sessions/nao-e-uuid', undefined, b.accessToken)).status, 404);

    const stranger = staff(h, 'STUDENT', 'outro@exemplo.com.br');
    const so = await loggedIn(h, 'outro@exemplo.com.br');
    assert.equal(stranger.email, 'outro@exemplo.com.br');
    assert.equal((await req(h, 'DELETE', `/users/me/sessions/${other.id}`, undefined, so.accessToken)).status, 404);
  });
});

describe('RBAC e administração de usuários', () => {
  async function actors() {
    const h = harness();
    const sa = staff(h, 'SUPER_ADMIN', 'super@exemplo.com.br');
    const ad = staff(h, 'ADMIN', 'admin@exemplo.com.br');
    const ad2 = staff(h, 'ADMIN', 'admin2@exemplo.com.br');
    const st = staff(h, 'STUDENT', 'aluno@exemplo.com.br');
    const tokens = {
      sa: (await loggedIn(h, sa.email)).accessToken,
      ad: (await loggedIn(h, ad.email)).accessToken,
      st: (await loggedIn(h, st.email)).accessToken,
    };
    return { h, sa, ad, ad2, st, tokens };
  }

  it('aluno e instrutor recebem 403 nas rotas administrativas; sem token 401', async () => {
    const { h, tokens, st } = await actors();
    for (const [m, p, b] of [['GET', '/users'], ['GET', `/users/${st.id}`], ['PATCH', `/users/${st.id}/status`, { status: 'SUSPENDED' }], ['PATCH', `/users/${st.id}/role`, { role: 'ADMIN' }]] as const) {
      assert.equal((await req(h, m, p, b, tokens.st)).status, 403, `${m} ${p}`);
      assert.equal((await req(h, m, p, b)).status, 401, `${m} ${p} sem token`);
    }
    staff(h, 'INSTRUCTOR', 'prof@exemplo.com.br');
    const prof = await loggedIn(h, 'prof@exemplo.com.br');
    assert.equal((await req(h, 'GET', '/users', undefined, prof.accessToken)).status, 403);
  });

  it('listagem paginada com filtros, busca e ordenação; /users/me não é capturado por /users/:id', async () => {
    const { h, tokens } = await actors();
    const all = await req(h, 'GET', '/users?pageSize=2&sort=email', undefined, tokens.ad);
    assert.equal(all.status, 200);
    assert.equal(data(all).length, 2);
    assert.deepEqual({ ...all.body?.meta }, { page: 1, pageSize: 2, total: 4, totalPages: 2 });
    const asc = data(all).map((u: any) => u.email);
    assert.deepEqual([...asc].sort(), ['admin2@exemplo.com.br', 'admin@exemplo.com.br']);
    const everyAsc = data(await req(h, 'GET', '/users?sort=email', undefined, tokens.ad)).map((u: any) => u.email);
    const everyDesc = data(await req(h, 'GET', '/users?sort=-email', undefined, tokens.ad)).map((u: any) => u.email);
    assert.deepEqual(everyDesc, [...everyAsc].reverse());
    assert.equal(data(await req(h, 'GET', '/users?role=STUDENT', undefined, tokens.ad)).length, 1);
    assert.equal(data(await req(h, 'GET', '/users?q=ALUNO', undefined, tokens.ad)).length, 1);
    for (const q of ['role=X', 'status=Y', 'sort=password', 'pageSize=1000']) assert.equal((await req(h, 'GET', `/users?${q}`, undefined, tokens.ad)).status, 422, q);
    const me = await req(h, 'GET', '/users/me', undefined, tokens.ad);
    assert.equal(data(me).email, 'admin@exemplo.com.br');
    assert.ok(!JSON.stringify(all.body).includes('passwordHash') && !JSON.stringify(all.body).includes('cpf'));
  });

  it('ADMIN suspende aluno: efeito imediato (token cai), auditado; reativa depois', async () => {
    const { h, tokens, st } = await actors();
    assert.equal((await req(h, 'PATCH', `/users/${st.id}/status`, { status: 'SUSPENDED' }, tokens.ad)).status, 200);
    assert.equal((await req(h, 'GET', '/users/me', undefined, tokens.st)).status, 401);
    assert.equal((await post(h, '/auth/login', { email: st.email, password: PASS })).status, 403);
    assert.ok(h.audit.actions().includes('admin.user_suspended'));
    assert.equal((await req(h, 'PATCH', `/users/${st.id}/status`, { status: 'ACTIVE' }, tokens.ad)).status, 200);
    assert.equal((await post(h, '/auth/login', { email: st.email, password: PASS })).status, 200);
    assert.equal((await req(h, 'PATCH', `/users/${st.id}/status`, { status: 'DELETED' }, tokens.ad)).status, 422);
  });

  it('ADMIN não gerencia ADMIN/SUPER_ADMIN nem a si mesmo; SUPER_ADMIN gerencia ADMIN', async () => {
    const { h, tokens, sa, ad, ad2 } = await actors();
    for (const id of [ad2.id, sa.id, ad.id]) assert.equal((await req(h, 'PATCH', `/users/${id}/status`, { status: 'SUSPENDED' }, tokens.ad)).status, 403, id);
    assert.equal((await req(h, 'PATCH', `/users/${sa.id}/status`, { status: 'SUSPENDED' }, tokens.sa)).status, 403, 'nem a si mesmo');
    assert.equal((await req(h, 'PATCH', `/users/${ad2.id}/status`, { status: 'SUSPENDED' }, tokens.sa)).status, 200);
  });

  it('só SUPER_ADMIN altera papéis; ninguém altera o próprio; papel inválido 422; id inexistente 404', async () => {
    const { h, tokens, sa, st } = await actors();
    assert.equal((await req(h, 'PATCH', `/users/${st.id}/role`, { role: 'INSTRUCTOR' }, tokens.ad)).status, 403);
    assert.equal((await req(h, 'PATCH', `/users/${sa.id}/role`, { role: 'ADMIN' }, tokens.sa)).status, 403);
    assert.equal((await req(h, 'PATCH', `/users/${st.id}/role`, { role: 'DONO' }, tokens.sa)).status, 422);
    assert.equal((await req(h, 'PATCH', '/users/00000000-0000-4000-8000-000000000000/role', { role: 'ADMIN' }, tokens.sa)).status, 404);
    assert.equal((await req(h, 'PATCH', '/users/xyz/role', { role: 'ADMIN' }, tokens.sa)).status, 404);
    const ok = await req(h, 'PATCH', `/users/${st.id}/role`, { role: 'INSTRUCTOR' }, tokens.sa);
    assert.equal(ok.status, 200);
    assert.equal(data(ok).role, 'INSTRUCTOR');
    assert.ok(h.audit.entries.some((e) => e.action === 'admin.role_changed' && e.metadata?.to === 'INSTRUCTOR'));
  });

  it('o papel vem do banco, não do token: rebaixar um ADMIN tira o acesso na hora, com o mesmo token', async () => {
    const { h, tokens, ad } = await actors();
    assert.equal((await req(h, 'GET', '/users', undefined, tokens.ad)).status, 200);
    assert.equal((await req(h, 'PATCH', `/users/${ad.id}/role`, { role: 'STUDENT' }, tokens.sa)).status, 200);
    assert.equal((await req(h, 'GET', '/users', undefined, tokens.ad)).status, 403);
  });

  it('SUPER_ADMIN rebaixado perde os poderes de SUPER_ADMIN na hora, com o mesmo token', async () => {
    const { h, tokens } = await actors();
    const sa2 = staff(h, 'SUPER_ADMIN', 'super2@exemplo.com.br');
    const t2 = (await loggedIn(h, sa2.email)).accessToken;
    const target = staff(h, 'STUDENT', 'alvo@exemplo.com.br');
    assert.equal((await req(h, 'PATCH', `/users/${target.id}/role`, { role: 'INSTRUCTOR' }, t2)).status, 200);
    assert.equal((await req(h, 'PATCH', `/users/${sa2.id}/role`, { role: 'ADMIN' }, tokens.sa)).status, 200);
    assert.equal((await req(h, 'PATCH', `/users/${target.id}/role`, { role: 'STUDENT' }, t2)).status, 403);
  });
});

describe('criação do primeiro administrador (script de implantação)', () => {
  it('cria SUPER_ADMIN ativo e verificado, com política de senha; recusa STUDENT, senha fraca e e-mail repetido', async () => {
    const h = harness();
    const deps = { auth: h.authRepo, hasher: h.hasher, audit: h.audit, now: () => new Date(h.clock.t), log: { debug() {}, info() {}, warn() {}, error() {} } };
    const id = await createPrivilegedUser(deps, { name: 'Rayan Diniz', email: 'Rayan@exemplo.com.br', password: PASS, role: 'SUPER_ADMIN' });
    const u = await h.authRepo.findUserById(id);
    assert.equal(u?.role, 'SUPER_ADMIN');
    assert.equal(u?.status, 'ACTIVE');
    assert.equal(u?.email, 'rayan@exemplo.com.br');
    assert.equal((await post(h, '/auth/login', { email: 'rayan@exemplo.com.br', password: PASS })).status, 200);
    await assert.rejects(createPrivilegedUser(deps, { name: 'X Y', email: 'a@b.co', password: PASS, role: 'STUDENT' }));
    await assert.rejects(createPrivilegedUser(deps, { name: 'X Y', email: 'a@b.co', password: '123', role: 'ADMIN' }));
    await assert.rejects(createPrivilegedUser(deps, { name: 'Rayan', email: 'rayan@exemplo.com.br', password: PASS, role: 'ADMIN' }));
  });
});

describe('privacidade e documentação', () => {
  it('logs nunca contêm senha, tokens, CPF ou e-mail; falha de auditoria é logada sem quebrar a ação', async () => {
    const h = harness();
    h.audit.fail = true;
    await registered(h);
    const s = await loggedIn(h);
    await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: 'errada-errada-1' });
    const logs = JSON.stringify(h.logs);
    for (const secret of [PASS, 'errada-errada-1', s.accessToken, s.refreshToken, CPF_A, 'maria@exemplo.com.br']) assert.ok(!logs.includes(secret), `vazou: ${secret.slice(0, 6)}`);
    assert.ok(h.logs.some((l) => l.event === 'audit.failed'));
  });

  it('respostas de autenticação não são cacheáveis', async () => {
    const h = harness();
    await registered(h);
    for (const r of [await post(h, '/auth/login', { email: 'maria@exemplo.com.br', password: PASS }), await post(h, '/auth/forgot-password', { email: 'a@b.co' })]) {
      assert.equal(r.headers['Cache-Control'], 'no-store');
    }
  });

  it('OpenAPI: segurança Bearer só nas rotas autenticadas, 401/403 documentados e todas as rotas de auth/usuários presentes', () => {
    const h = harness();
    const doc = h.openapi as any;
    assert.equal(doc.components.securitySchemes.bearerAuth.scheme, 'bearer');
    const open = ['/api/v1/auth/register', '/api/v1/auth/login', '/api/v1/auth/refresh', '/api/v1/auth/forgot-password'];
    for (const p of open) assert.equal(doc.paths[p].post.security, undefined, p);
    for (const [p, m] of [['/api/v1/auth/logout', 'post'], ['/api/v1/users/me', 'get'], ['/api/v1/users', 'get'], ['/api/v1/users/{id}/role', 'patch']] as const) {
      assert.deepEqual(doc.paths[p][m].security, [{ bearerAuth: [] }], p);
      assert.ok(doc.paths[p][m].responses['401'], p);
    }
    assert.ok(doc.paths['/api/v1/users'].get.responses['403']);
    const ops = Object.values(doc.paths).flatMap((x: any) => Object.values(x).map((o: any) => o.operationId));
    assert.equal(new Set(ops).size, ops.length, 'operationId duplicado');
    for (const id of ['authRegister', 'authVerifyEmail', 'authResendVerification', 'authLogin', 'authRefresh', 'authLogout', 'authLogoutAll', 'authForgotPassword', 'authResetPassword', 'authChangePassword', 'usersGetMe', 'usersUpdateMe', 'usersListMySessions', 'usersRevokeMySession', 'usersList', 'usersGet', 'usersSetStatus', 'usersSetRole']) assert.ok(ops.includes(id), id);
  });
});
