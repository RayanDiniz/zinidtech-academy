import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { silentLogger, harness } from '../helpers/fakes.ts';
import type { Config } from '../../src/config.ts';

/**
 * Testes da camada Express (src/app.ts) com um servidor HTTP real em porta aleatória.
 * Precisam de `npm install` (express, helmet, swagger-ui-express). Sem eles, são PULADOS:
 * na Fase 4 foram escritos mas NÃO executados, porque o ambiente de desenvolvimento não tinha esses pacotes.
 */
let createApp: typeof import('../../src/app.ts').createApp | undefined;
let skip: string | false = false;
try {
  ({ createApp } = await import('../../src/app.ts'));
} catch {
  skip = 'express/helmet/swagger-ui-express não instalados (rode npm install); testes da camada Express NÃO executados';
}

const config = { trustProxy: 0, bodyLimitKb: 1, swaggerEnabled: true } as Config;

describe('camada Express', { skip }, () => {
  let server: Server;
  let base = '';
  let h: ReturnType<typeof harness>;

  before(async () => {
    h = harness({ config: { rateLimit: { windowMs: 60_000, globalMax: 1000, supportMax: 1000, loginMax: 1000, authMax: 1000 } } });
    const app = (createApp as NonNullable<typeof createApp>)({ core: h.core, config, openapi: h.openapi, log: silentLogger });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((resolve) => server?.close(() => resolve())));

  it('GET /api/v1/health: JSON no formato padrão e cabeçalhos de segurança do Helmet', async () => {
    const r = await fetch(`${base}/api/v1/health`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type') ?? '', /application\/json/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-powered-by'), null);
    assert.ok(r.headers.get('x-request-id'));
    const body = (await r.json()) as { success: boolean };
    assert.equal(body.success, true);
  });

  it('rota inexistente: 404 no formato padrão', async () => {
    const r = await fetch(`${base}/qualquer-coisa`);
    assert.equal(r.status, 404);
    assert.equal(((await r.json()) as { success: boolean }).success, false);
  });

  it('POST /api/v1/support/tickets sem login: 401 no formato padrão', async () => {
    const r = await fetch(`${base}/api/v1/support/tickets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://cursos.zinidtech.com.br' },
      body: JSON.stringify({ category: 'OTHER', subject: 'Teste', message: 'Olá' }),
    });
    assert.equal(r.status, 401);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://cursos.zinidtech.com.br');
    assert.equal(((await r.json()) as { success: boolean }).success, false);
  });

  it('JSON malformado: 400 no formato padrão', async () => {
    const r = await fetch(`${base}/api/v1/support/tickets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name": ' });
    assert.equal(r.status, 400);
    assert.equal(((await r.json()) as { meta: { code: string } }).meta.code, 'BAD_REQUEST');
  });

  it('corpo acima do limite (1 KB neste teste): 413', async () => {
    const r = await fetch(`${base}/api/v1/support/tickets`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'x'.repeat(5000) }) });
    assert.equal(r.status, 413);
  });

  it('pré-verificação CORS responde 204', async () => {
    const r = await fetch(`${base}/api/v1/support/tickets`, { method: 'OPTIONS', headers: { origin: 'https://cursos.zinidtech.com.br', 'access-control-request-method': 'POST' } });
    assert.equal(r.status, 204);
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://cursos.zinidtech.com.br');
  });

  it('Swagger UI em /api/docs/ e especificação em /api/v1/openapi.json', async () => {
    const docs = await fetch(`${base}/api/docs/`);
    assert.equal(docs.status, 200);
    assert.match(await docs.text(), /swagger/i);
    const spec = await fetch(`${base}/api/v1/openapi.json`);
    assert.equal(spec.status, 200);
  });
});
