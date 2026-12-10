import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { CpfProtector } from '../../src/security/cpf-protection.ts';
import { isValidCpf, maskCpf, normalizeCpf } from '../../src/security/cpf.ts';
import { parseDuration } from '../../src/security/duration.ts';
import { signAccessToken, verifyAccessToken } from '../../src/security/jwt.ts';
import { generateToken, hashToken, isWellFormedToken } from '../../src/security/opaque-token.ts';
import { validatePassword } from '../../src/security/password.ts';

const SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
const opts = { issuer: 'zinidtech-api', audience: 'zinidtech-clients' };
const NOW = 1_800_000_000;
const mk = (over: Record<string, unknown> = {}): string => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub: 'u1', sid: 's1', role: 'STUDENT', iat: NOW, exp: NOW + 900, iss: opts.issuer, aud: opts.audience, ...over })).toString('base64url');
  return `${h}.${p}.${createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`;
};

describe('JWT HS256', () => {
  const sign = (): string => signAccessToken({ sub: 'u1', sid: 's1', role: 'ADMIN' }, SECRET, { ...opts, ttlSeconds: 900, nowSeconds: NOW });

  it('emite e verifica um token válido', () => {
    const r = verifyAccessToken(sign(), SECRET, { ...opts, nowSeconds: NOW + 10 });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.claims.sub, 'u1');
      assert.equal(r.claims.sid, 's1');
      assert.equal(r.claims.role, 'ADMIN');
      assert.equal(r.claims.exp - r.claims.iat, 900);
    }
  });
  it('a implementação própria é compatível com o formato JWT padrão (token montado por fora é aceito)', () => {
    assert.equal(verifyAccessToken(mk(), SECRET, { ...opts, nowSeconds: NOW + 1 }).ok, true);
  });
  it('recusa token expirado (inclusive no instante exato) e emitido no futuro', () => {
    assert.deepEqual(verifyAccessToken(sign(), SECRET, { ...opts, nowSeconds: NOW + 900 }), { ok: false, reason: 'expired' });
    assert.deepEqual(verifyAccessToken(sign(), SECRET, { ...opts, nowSeconds: NOW + 5000 }), { ok: false, reason: 'expired' });
    assert.equal(verifyAccessToken(mk({ iat: NOW + 3600, exp: NOW + 7200 }), SECRET, { ...opts, nowSeconds: NOW }).ok, false);
  });
  it('recusa segredo errado e payload adulterado', () => {
    assert.deepEqual(verifyAccessToken(sign(), 'outro-segredo-de-teste-com-32-caracteres!!', { ...opts, nowSeconds: NOW }), { ok: false, reason: 'signature' });
    const [h, , s] = sign().split('.') as [string, string, string];
    const forged = Buffer.from(JSON.stringify({ sub: 'u1', sid: 's1', role: 'SUPER_ADMIN', iat: NOW, exp: NOW + 900, iss: opts.issuer, aud: opts.audience })).toString('base64url');
    assert.deepEqual(verifyAccessToken(`${h}.${forged}.${s}`, SECRET, { ...opts, nowSeconds: NOW }), { ok: false, reason: 'signature' });
  });
  it('recusa alg "none", outros algoritmos e cabeçalhos diferentes do emitido', () => {
    const payload = Buffer.from(JSON.stringify({ sub: 'u1', sid: 's1', role: 'SUPER_ADMIN', iat: NOW, exp: NOW + 900, iss: opts.issuer, aud: opts.audience })).toString('base64url');
    for (const header of [{ alg: 'none', typ: 'JWT' }, { alg: 'HS512', typ: 'JWT' }, { alg: 'RS256', typ: 'JWT' }, { alg: 'HS256' }, { typ: 'JWT', alg: 'HS256', kid: 'x' }]) {
      const h = Buffer.from(JSON.stringify(header)).toString('base64url');
      for (const sig of ['', createHmac('sha256', SECRET).update(`${h}.${payload}`).digest('base64url')]) {
        assert.equal(verifyAccessToken(`${h}.${payload}.${sig}`, SECRET, { ...opts, nowSeconds: NOW }).ok, false, JSON.stringify(header));
      }
    }
  });
  it('recusa emissor/público errados e claims ausentes ou de tipo errado', () => {
    for (const over of [{ iss: 'outro' }, { aud: 'outro' }, { sub: '' }, { sid: undefined }, { role: 5 }, { exp: '9999999999' }, { iat: null }]) {
      assert.equal(verifyAccessToken(mk(over), SECRET, { ...opts, nowSeconds: NOW }).ok, false, JSON.stringify(over));
    }
  });
  it('recusa lixo sem lançar exceção', () => {
    for (const t of ['', 'a', 'a.b', 'a.b.c', '..', 'a.b.c.d', 'ç.ç.ç', 'x'.repeat(5000), '{"a":1}', 'eyJ.eyJ.eyJ']) {
      assert.equal(verifyAccessToken(t, SECRET, { ...opts, nowSeconds: NOW }).ok, false, t.slice(0, 20));
    }
  });
});

describe('tokens opacos', () => {
  it('são aleatórios, de 43 caracteres base64url, e o hash depende do segredo', () => {
    const a = generateToken();
    const b = generateToken();
    assert.notEqual(a, b);
    assert.ok(isWellFormedToken(a));
    assert.match(hashToken(a, 'segredo-1'), /^[0-9a-f]{64}$/);
    assert.equal(hashToken(a, 'segredo-1'), hashToken(a, 'segredo-1'));
    assert.notEqual(hashToken(a, 'segredo-1'), hashToken(a, 'segredo-2'));
    assert.ok(!hashToken(a, 'segredo-1').includes(a));
  });
  it('formato malformado é recusado antes de consultar o banco', () => {
    for (const v of [undefined, null, 5, '', 'curto', 'x'.repeat(44), `${'a'.repeat(42)}!`, ' '.repeat(43), {}]) assert.equal(isWellFormedToken(v), false);
  });
});

describe('CPF', () => {
  it('valida CPFs reais (formatados ou não) e recusa inválidos', () => {
    for (const ok of ['529.982.247-25', '52998224725', '111.444.777-35', '168.995.350-09']) assert.equal(isValidCpf(ok), true, ok);
    for (const bad of ['529.982.247-24', '111.111.111-11', '00000000000', '12345678900', '123', '', 'abc', '5299822472', '529982247250']) assert.equal(isValidCpf(bad), false, bad);
  });
  it('normaliza e mascara mostrando só os dois últimos dígitos', () => {
    assert.equal(normalizeCpf('529.982.247-25'), '52998224725');
    assert.equal(maskCpf('52998224725'), '***.***.***-25');
  });
});

describe('proteção do CPF (AES-256-GCM + índice cego)', () => {
  const keys = { encryptionKeyBase64: randomBytes(32).toString('base64'), hashKeyBase64: randomBytes(48).toString('base64') };
  const p = new CpfProtector(keys);
  it('cifra e decifra, com IV diferente a cada vez', () => {
    const a = p.encrypt('52998224725');
    const b = p.encrypt('52998224725');
    assert.notEqual(a, b);
    assert.equal(p.decrypt(a), '52998224725');
    assert.ok(a.startsWith('v1.'));
    assert.ok(!a.includes('52998224725'));
  });
  it('índice cego é estável, hexadecimal e não revela o CPF', () => {
    const h = p.blindIndex('52998224725');
    assert.match(h, /^[0-9a-f]{64}$/);
    assert.equal(h, p.blindIndex('52998224725'));
    assert.notEqual(h, p.blindIndex('11144477735'));
    assert.notEqual(h, new CpfProtector({ ...keys, hashKeyBase64: randomBytes(48).toString('base64') }).blindIndex('52998224725'));
  });
  it('detecta adulteração e chave errada', () => {
    const enc = p.encrypt('52998224725');
    const parts = enc.split('.');
    const flipped = [parts[0], parts[1], parts[2], Buffer.from(randomBytes(11)).toString('base64url')].join('.');
    assert.throws(() => p.decrypt(flipped));
    assert.throws(() => p.decrypt('v2.a.b.c'));
    assert.throws(() => p.decrypt('lixo'));
    assert.throws(() => new CpfProtector({ ...keys, encryptionKeyBase64: randomBytes(32).toString('base64') }).decrypt(enc));
  });
  it('recusa chaves fracas ou repetidas', () => {
    assert.throws(() => new CpfProtector({ ...keys, encryptionKeyBase64: randomBytes(16).toString('base64') }));
    assert.throws(() => new CpfProtector({ ...keys, hashKeyBase64: randomBytes(16).toString('base64') }));
    const same = randomBytes(32).toString('base64');
    assert.throws(() => new CpfProtector({ encryptionKeyBase64: same, hashKeyBase64: same }));
  });
});

describe('política de senha', () => {
  it('aceita senhas razoáveis, inclusive com espaços (frases)', () => {
    for (const ok of ['correct horse battery', 'Zr7#kLm2pQ9x', 'uma frase bem longa e boa']) assert.equal(validatePassword(ok), null, ok);
  });
  it('recusa curta, longa, comum, repetida, só números', () => {
    assert.match(validatePassword('curta1') ?? '', /pelo menos 10/);
    assert.match(validatePassword('a'.repeat(129)) ?? '', /no máximo 128/);
    for (const bad of ['Password123', 'SENHA123', 'qwertyuiop', '1q2w3e4r5t', 'zinidtech123', 'aaaaaaaaaaaa', '1234567890', '98765432101']) assert.notEqual(validatePassword(bad), null, bad);
  });
  it('recusa senha que contém o e-mail ou é o nome', () => {
    assert.match(validatePassword('maria.souza2026!', { email: 'maria.souza@exemplo.com' }) ?? '', /e-mail/);
    assert.notEqual(validatePassword('Fernanda', { name: 'Fernanda Lima' }), null);
    assert.equal(validatePassword('Zr7#kLm2pQ9x', { email: 'maria@exemplo.com', name: 'Maria' }), null);
  });
  it('aceita exatamente o limite máximo', () => {
    assert.equal(validatePassword(`Ab1${'x7'.repeat(62)}`.slice(0, 128)), null);
  });
});

describe('duração', () => {
  it('converte e recusa formatos inválidos', () => {
    assert.equal(parseDuration('15m'), 900);
    assert.equal(parseDuration('30d'), 2_592_000);
    assert.equal(parseDuration('24h'), 86_400);
    assert.equal(parseDuration('45s'), 45);
    for (const bad of ['', '0m', '15', 'm', '1x', '-5m', '1.5h', '9999999d']) assert.equal(parseDuration(bad), null, bad);
  });
});
