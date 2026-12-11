import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { z } from 'zod';
import { validate } from '../../src/http/validate.ts';

describe('validate: mensagens em português por campo (Zod 4)', () => {
  const schema = z
    .object({
      a: z.string().min(3), c: z.string().max(2), b: z.enum(['x', 'y']), id: z.string().uuid(),
      n: z.number().max(5), m: z.number().min(2), arr: z.array(z.string()).min(1), u: z.string().url(), req: z.string(),
    })
    .strict();

  it('traduz cada tipo de erro e aponta o campo', () => {
    let details: Record<string, string> | undefined;
    try {
      validate(schema, { a: 'a', c: 'long', b: 'z', id: 'nope', n: 9, m: 1, arr: [], u: 'x', extra: 1 });
    } catch (e) {
      details = (e as { details?: Record<string, string> }).details;
    }
    assert.deepEqual(details, {
      a: 'Informe ao menos 3 caracteres.',
      c: 'Use no máximo 2 caracteres.',
      b: 'Use um destes valores: x, y.',
      id: 'Identificador inválido.',
      n: 'O valor máximo é 5.',
      m: 'O valor mínimo é 2.',
      arr: 'Informe ao menos 1 item(ns).',
      u: 'Informe uma URL válida.',
      req: 'Campo obrigatório.',
      extra: 'Campo não reconhecido.',
    });
  });

  it('devolve o valor tipado quando está tudo certo', () => {
    const v = validate(schema, { a: 'abc', c: 'ab', b: 'x', id: '3929d3eb-f1a9-416e-b9ad-b5f2184d71f4', n: 1, m: 3, arr: ['k'], u: 'https://exemplo.com', req: 'ok' });
    assert.equal(v.b, 'x');
  });
});
