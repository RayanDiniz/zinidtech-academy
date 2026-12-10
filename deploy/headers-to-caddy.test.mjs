import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convert } from './headers-to-caddy.mjs';

const sample = `/*\n  Content-Security-Policy: default-src 'none'; script-src 'self'; connect-src 'self' https://api.exemplo.com\n  X-Content-Type-Options: nosniff\n  X-Frame-Options: DENY\n\n/assets/*\n  Cache-Control: no-cache\n`;

test('converte só o bloco global', () => {
  const r = convert(sample);
  assert.equal(r, `header Content-Security-Policy "default-src 'none'; script-src 'self'; connect-src 'self' https://api.exemplo.com"\nheader X-Content-Type-Options "nosniff"\nheader X-Frame-Options "DENY"\n`);
  assert.equal(r.includes('Cache-Control'), false);
});
test('recusa entrada sem cabeçalhos ou com caracteres que quebrariam o Caddyfile', () => {
  assert.throws(() => convert('/assets/*\n  Cache-Control: no-cache\n'), /nenhum/);
  assert.throws(() => convert('/*\n  X-A: valor "aspas"\n'), /não permitidos/);
  assert.throws(() => convert('/*\n  X-A: valor } injetado\n'), /não permitidos/);
  assert.throws(() => convert('/*\n  Nome Ruim: x\n'), /inválido/);
});
