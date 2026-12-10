import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../../src/config.ts';

export const authEnv = {
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_REFRESH_SECRET: 'b'.repeat(40),
  CPF_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
  CPF_HASH_KEY: Buffer.alloc(32, 2).toString('base64'),
};
const base = { DATABASE_URL: 'postgresql://u:senha-secreta@localhost:5432/db', ...authEnv };

describe('loadConfig', () => {
  it('aplica padrões seguros', () => {
    const c = loadConfig(base);
    assert.equal(c.env, 'development');
    assert.equal(c.port, 3000);
    assert.equal(c.academyOrigin, 'https://cursos.zinidtech.com.br');
    assert.equal(c.smtp, null);
    assert.equal(c.swaggerEnabled, true);
    assert.equal(c.trustProxy, 0);
    assert.deepEqual(c.extraOrigins, []);
  });

  it('exige DATABASE_URL de PostgreSQL', () => {
    assert.throws(() => loadConfig({}), ConfigError);
    assert.throws(() => loadConfig({ DATABASE_URL: 'mysql://x' }), /DATABASE_URL/);
  });

  it('nunca inclui valores (senhas) na mensagem de erro', () => {
    try {
      loadConfig({ DATABASE_URL: 'mysql://u:senha-secreta@h/db' });
      assert.fail('deveria lançar');
    } catch (e) {
      assert.ok(e instanceof ConfigError);
      assert.ok(!e.message.includes('senha-secreta'));
    }
  });

  it('trata variável vazia como ausente (padrão do .env.example)', () => {
    const c = loadConfig({ ...base, SMTP_USER: '', SMTP_PASSWORD: '', SMTP_HOST: '', SUPPORT_TO: '' });
    assert.equal(c.smtp, null);
    assert.equal(c.supportTo, null);
  });

  it('normaliza origens do CORS e recusa "*" e origens inválidas', () => {
    const c = loadConfig({ ...base, CORS_ALLOWED_ORIGINS: 'http://localhost:5173/, https://app.exemplo.com/caminho' });
    assert.deepEqual(c.extraOrigins, ['http://localhost:5173', 'https://app.exemplo.com']);
    assert.throws(() => loadConfig({ ...base, CORS_ALLOWED_ORIGINS: '*' }), /não é permitido/);
    assert.throws(() => loadConfig({ ...base, CORS_ALLOWED_ORIGINS: 'ftp://x.com' }), /origem inválida/);
  });

  const prod = { ...base, NODE_ENV: 'production', TRUST_PROXY: '1', SMTP_HOST: 'smtp.exemplo.com', SUPPORT_TO: 'equipe@exemplo.com' };
  it('em produção exige https e desliga o Swagger por padrão', () => {
    assert.throws(() => loadConfig({ ...prod, ACADEMY_URL: 'http://cursos.zinidtech.com.br' }), /https/);
    const c = loadConfig(prod);
    assert.equal(c.swaggerEnabled, false);
    assert.equal(c.trustProxy, 1);
    assert.equal(loadConfig({ ...prod, SWAGGER_ENABLED: 'true' }).swaggerEnabled, true);
  });
  it('em produção exige TRUST_PROXY explícito (inclusive 0), SMTP e origens https', () => {
    const { TRUST_PROXY: _t, ...semProxy } = prod;
    assert.throws(() => loadConfig(semProxy), /TRUST_PROXY/);
    assert.throws(() => loadConfig({ ...prod, TRUST_PROXY: '' }), /TRUST_PROXY/);
    assert.equal(loadConfig({ ...prod, TRUST_PROXY: '0' }).trustProxy, 0);
    const { SMTP_HOST: _s, SUPPORT_TO: _u, ...semSmtp } = prod;
    assert.throws(() => loadConfig(semSmtp), /SMTP_HOST/);
    assert.throws(() => loadConfig({ ...prod, CORS_ALLOWED_ORIGINS: 'http://app.exemplo.com' }), /https/);
    // Fora de produção nada disso é exigido.
    assert.equal(loadConfig(base).trustProxy, 0);
  });

  it('SMTP exige destinatário e usuário/senha juntos', () => {
    assert.throws(() => loadConfig({ ...base, SMTP_HOST: 'smtp.x.com' }), /SUPPORT_TO/);
    assert.throws(() => loadConfig({ ...base, SMTP_HOST: 'smtp.x.com', SUPPORT_TO: 'a@b.com', SMTP_USER: 'u' }), /juntos/);
    const c = loadConfig({ ...base, SMTP_HOST: 'localhost', SMTP_PORT: '1025', SUPPORT_TO: 'equipe@zinidtech.com.br' });
    assert.deepEqual(c.smtp, { host: 'localhost', port: 1025, secure: false });
  });

  it('valida faixas numéricas', () => {
    assert.throws(() => loadConfig({ ...base, API_PORT: '70000' }), /API_PORT/);
    assert.throws(() => loadConfig({ ...base, RATE_LIMIT_SUPPORT_MAX: '0' }), /RATE_LIMIT_SUPPORT_MAX/);
    assert.equal(loadConfig({ ...base, API_PORT: '8080' }).port, 8080);
  });
  describe('autenticação (Fase 5)', () => {
    it('lê padrões seguros e expõe config.auth', () => {
      const c = loadConfig(base);
      assert.equal(c.auth.accessTtlSeconds, 900);
      assert.equal(c.auth.refreshTtlSeconds, 30 * 86400);
      assert.equal(c.auth.maxFailedLogins, 5);
      assert.equal(c.auth.lockMinutes, 15);
      assert.equal(c.rateLimit.loginMax, 10);
    });
    it('exige segredos e chaves, sem ecoar valores', () => {
      assert.throws(() => loadConfig({ DATABASE_URL: base.DATABASE_URL }), /JWT_ACCESS_SECRET/);
      assert.throws(() => loadConfig({ ...base, JWT_ACCESS_SECRET: 'curto' }), /JWT_ACCESS_SECRET/);
      try {
        loadConfig({ ...base, JWT_ACCESS_SECRET: 'segredo-curto-vazar' });
        assert.fail('deveria lançar');
      } catch (e) {
        assert.ok(e instanceof ConfigError);
        assert.ok(!e.message.includes('segredo-curto-vazar'));
      }
    });
    it('recusa segredos iguais, TTL inválido, token de acesso longo e chaves de CPF inválidas', () => {
      assert.throws(() => loadConfig({ ...base, JWT_REFRESH_SECRET: base.JWT_ACCESS_SECRET }), /diferentes/);
      assert.throws(() => loadConfig({ ...base, JWT_ACCESS_TTL: 'abc' }), /JWT_ACCESS_TTL/);
      assert.throws(() => loadConfig({ ...base, JWT_ACCESS_TTL: '2h' }), /no máximo 1h/);
      assert.throws(() => loadConfig({ ...base, CPF_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString('base64') }), /CPF_ENCRYPTION_KEY/);
      assert.throws(() => loadConfig({ ...base, AUTH_MAX_FAILED_LOGINS: '1' }), /AUTH_MAX_FAILED_LOGINS/);
    });
  });
});
