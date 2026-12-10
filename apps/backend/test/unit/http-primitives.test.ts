import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { corsHeaders, preflightHeaders, toOrigin } from '../../src/http/cors.ts';
import { failure, ok } from '../../src/http/envelope.ts';
import { AppError, validationError } from '../../src/http/errors.ts';
import { paginationMeta, parsePagination, parseSort } from '../../src/http/pagination.ts';
import { FixedWindowLimiter } from '../../src/http/rate-limit.ts';
import { createLogger, redact } from '../../src/logger.ts';

describe('envelope', () => {
  it('sucesso tem o formato { success, message, data, meta }', () => {
    assert.deepEqual(ok({ a: 1 }), { success: true, message: 'Operação realizada com sucesso', data: { a: 1 }, meta: {} });
  });
  it('erro tem data nula, código e detalhes por campo', () => {
    const e = failure(validationError({ email: 'Informe seu e-mail.' }), 'rid');
    assert.equal(e.success, false);
    assert.equal(e.data, null);
    assert.deepEqual(e.meta, { code: 'VALIDATION_ERROR', errors: { email: 'Informe seu e-mail.' }, requestId: 'rid' });
  });
  it('AppError carrega status e código', () => {
    const e = new AppError(404, 'NOT_FOUND', 'x');
    assert.equal(e.status, 404);
    assert.equal(e.code, 'NOT_FOUND');
  });
});

describe('paginação', () => {
  it('usa padrões e calcula skip/take', () => {
    assert.deepEqual(parsePagination({}), { page: 1, pageSize: 20, skip: 0, take: 20 });
    assert.deepEqual(parsePagination({ page: '3', pageSize: '10' }), { page: 3, pageSize: 10, skip: 20, take: 10 });
    assert.equal(parsePagination({}, { pageSize: 50 }).pageSize, 50);
  });
  it('recusa valores inválidos com erro 422 por campo', () => {
    for (const q of [{ page: '0' }, { page: '-1' }, { page: 'abc' }, { page: '1.5' }, { pageSize: '0' }, { pageSize: '101' }]) {
      try {
        parsePagination(q);
        assert.fail(`aceitou ${JSON.stringify(q)}`);
      } catch (e) {
        assert.ok(e instanceof AppError);
        assert.equal(e.status, 422);
        assert.ok(Object.keys(e.details ?? {}).length > 0);
      }
    }
  });
  it('usa o primeiro valor se o parâmetro vier repetido', () => {
    assert.equal(parsePagination({ page: ['2', '9'] }).page, 2);
  });
  it('meta de listagem traz page, pageSize, total e totalPages', () => {
    assert.deepEqual(paginationMeta(parsePagination({ pageSize: '10' }), 25), { page: 1, pageSize: 10, total: 25, totalPages: 3 });
    assert.equal(paginationMeta(parsePagination({}), 0).totalPages, 1);
  });
  it('ordenação só aceita campos da lista permitida', () => {
    const fb = { field: 'name', direction: 'asc' } as const;
    assert.deepEqual(parseSort(undefined, ['name', 'order'], fb), fb);
    assert.deepEqual(parseSort('-order', ['name', 'order'], fb), { field: 'order', direction: 'desc' });
    assert.throws(() => parseSort('password_hash', ['name', 'order'], fb), AppError);
  });
});

describe('limitador de taxa', () => {
  it('bloqueia depois do máximo e reinicia na nova janela', () => {
    let t = 0;
    const l = new FixedWindowLimiter({ max: 2, windowMs: 1000, now: () => t });
    assert.equal(l.hit('a').allowed, true);
    assert.equal(l.hit('a').remaining, 0);
    const blocked = l.hit('a');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.retryAfterSeconds, 1);
    assert.equal(l.hit('b').allowed, true, 'outra chave não é afetada');
    t = 1000;
    assert.equal(l.hit('a').allowed, true);
  });
  it('não cresce sem limite (descarta janelas vencidas e as mais antigas)', () => {
    let t = 0;
    const l = new FixedWindowLimiter({ max: 1, windowMs: 1000, now: () => t, maxKeys: 10 });
    for (let i = 0; i < 100; i++) l.hit(`k${i}`);
    assert.ok(l.size <= 10);
    t = 5000;
    l.hit('novo');
    assert.ok(l.size <= 10);
  });
  it('recusa configuração inválida', () => {
    assert.throws(() => new FixedWindowLimiter({ max: 0, windowMs: 1000 }));
    assert.throws(() => new FixedWindowLimiter({ max: 1, windowMs: 0 }));
  });
});

describe('CORS', () => {
  const allowed = new Set(['https://zinidtech.com.br']);
  it('reflete apenas origens permitidas e nunca usa "*"', () => {
    assert.equal(corsHeaders('https://zinidtech.com.br', allowed)['Access-Control-Allow-Origin'], 'https://zinidtech.com.br');
    assert.equal(corsHeaders('https://malicioso.com', allowed)['Access-Control-Allow-Origin'], undefined);
    assert.equal(corsHeaders('https://malicioso.com', allowed)['Access-Control-Expose-Headers'], undefined, 'origem não liberada não recebe nada de CORS');
    assert.match(corsHeaders('https://zinidtech.com.br', allowed)['Access-Control-Expose-Headers'] ?? '', /Content-Disposition/);
    assert.equal(corsHeaders(undefined, allowed)['Access-Control-Allow-Origin'], undefined);
    assert.equal(corsHeaders('https://zinidtech.com.br', allowed)['Vary'], 'Origin');
    assert.equal(corsHeaders('https://zinidtech.com.br', allowed)['Access-Control-Allow-Credentials'], undefined);
  });
  it('pré-verificação só libera métodos para origem permitida', () => {
    const h = preflightHeaders('https://zinidtech.com.br', allowed, ['POST']);
    assert.equal(h['Access-Control-Allow-Methods'], 'POST, OPTIONS');
    assert.equal(preflightHeaders('https://x.com', allowed, ['POST'])['Access-Control-Allow-Methods'], undefined);
  });
  it('toOrigin normaliza e rejeita o que não é http(s)', () => {
    assert.equal(toOrigin('https://a.com/caminho?x=1'), 'https://a.com');
    assert.equal(toOrigin('javascript:alert(1)'), null);
    assert.equal(toOrigin('texto'), null);
  });
});

describe('logger', () => {
  it('remove campos com dados pessoais em qualquer nível', () => {
    const out = redact({ id: 1, email: 'a@b.com', nested: { phone: '+5511', Message: 'oi', ok: true }, list: [{ cpf: '123' }], token: 't', ip: '1.1.1.1' }) as Record<string, unknown>;
    assert.equal(out.email, '[omitido]');
    assert.equal((out.nested as Record<string, unknown>).phone, '[omitido]');
    assert.equal((out.nested as Record<string, unknown>).Message, '[omitido]');
    assert.equal((out.nested as Record<string, unknown>).ok, true);
    assert.equal(((out.list as Record<string, unknown>[])[0] as Record<string, unknown>).cpf, '[omitido]');
    assert.equal(out.token, '[omitido]');
    assert.equal(out.ip, '[omitido]');
    assert.equal(out.id, 1);
  });
  it('respeita o nível e escreve JSON de uma linha', () => {
    const lines: string[] = [];
    const log = createLogger('warn', (l) => lines.push(l));
    log.info('x');
    log.warn('aviso', { email: 'a@b.com', n: 1 });
    assert.equal(lines.length, 1);
    const parsed = JSON.parse(lines[0] as string);
    assert.equal(parsed.event, 'aviso');
    assert.equal(parsed.email, '[omitido]');
    assert.equal(parsed.n, 1);
  });
});
