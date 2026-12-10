#!/usr/bin/env node
// Converte o bloco "/*" do arquivo _headers (formato Netlify/Cloudflare, gerado pelo build da Academy) em diretivas
// `header` do Caddy, para o servidor aplicar a mesma política (CSP e demais cabeçalhos de segurança).
// Uso: node headers-to-caddy.mjs caminho/do/_headers > headers.caddy
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function convert(text) {
  const out = [];
  let inGlobal = false;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '') continue;
    if (!/^\s/.test(raw)) {
      inGlobal = raw.trim() === '/*';
      continue;
    }
    if (!inGlobal) continue;
    const i = raw.indexOf(':');
    if (i < 1) throw new Error(`linha de cabeçalho inválida: ${raw.trim()}`);
    const name = raw.slice(0, i).trim();
    const value = raw.slice(i + 1).trim();
    if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) throw new Error(`nome de cabeçalho inválido: ${name}`);
    if (/["\\\r\n{}]/.test(value)) throw new Error(`valor de cabeçalho com caracteres não permitidos: ${name}`);
    out.push(`header ${name} "${value}"`);
  }
  if (out.length === 0) throw new Error('nenhum cabeçalho encontrado no bloco "/*"');
  return out.join('\n') + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) {
    console.error('uso: node headers-to-caddy.mjs <_headers>');
    process.exit(2);
  }
  process.stdout.write(convert(readFileSync(file, 'utf8')));
}
