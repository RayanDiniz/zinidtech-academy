/**
 * Gera src/client/policy-content.ts a partir de docs/POLITICA-PRIVACIDADE.md (fonte única do texto).
 * Uso: node scripts/gen-policy.ts          (grava o arquivo)
 *      node scripts/gen-policy.ts --check  (falha se o arquivo gerado estiver desatualizado)
 * Entende só o que a política usa: ##, parágrafos, > (ignorado), listas, tabelas, **negrito**, *itálico*, [texto](https://...).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '..', '..', '..', 'docs', 'POLITICA-PRIVACIDADE.md');
const OUT = join(here, '..', 'src', 'client', 'policy-content.ts');

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export function inline(text: string): string {
  let out = esc(text);
  out = out.replace(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g, (_m, t: string, u: string) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return out;
}

const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

export function convert(md: string): { version: string; html: string } {
  const lines = md.split(/\r?\n/);
  const version = /^Versão:\s*([^\s·]+)/m.exec(md)?.[1];
  if (!version) throw new Error('Linha "Versão: X" não encontrada na política');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (line.trim() === '' || line.startsWith('# ') || line.startsWith('>')) { i++; continue; }
    if (line.startsWith('## ')) { out.push(`<h2>${inline(line.slice(3).trim())}</h2>`); i++; continue; }
    if (line.startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').startsWith('|')) { rows.push(cells(lines[i] as string)); i++; }
      const [head, , ...body] = rows;
      if (!head) continue;
      out.push(`<div class="table-wrap"><table class="table"><thead><tr>${head.map((c) => `<th scope="col">${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const ul = /^[-*]\s+(.*)$/.exec(line);
    const ol = /^\d+\.\s+(.*)$/.exec(line);
    if (ul || ol) {
      const tag = ul ? 'ul' : 'ol';
      const items: string[] = [];
      while (i < lines.length) {
        const m = (ul ? /^[-*]\s+(.*)$/ : /^\d+\.\s+(.*)$/).exec(lines[i] ?? '');
        if (!m) break;
        items.push(`<li>${inline(m[1] as string)}</li>`);
        i++;
      }
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && !/^(#|>|\||[-*]\s|\d+\.\s)/.test(lines[i] as string)) { para.push((lines[i] as string).trim()); i++; }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return { version, html: out.join('\n') };
}

export function generate(md: string): string {
  const { version, html } = convert(md);
  return `// ARQUIVO GERADO por scripts/gen-policy.ts a partir de docs/POLITICA-PRIVACIDADE.md. Não edite à mão:\n// altere o .md e rode "npm run gen:policy -w apps/academy-web".\nexport const POLICY_VERSION = ${JSON.stringify(version)};\nexport const POLICY_HTML = ${JSON.stringify(html)};\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const next = generate(readFileSync(SRC, 'utf8'));
  if (process.argv.includes('--check')) {
    let cur = '';
    try { cur = readFileSync(OUT, 'utf8'); } catch { /* ausente */ }
    if (cur !== next) { console.error('policy-content.ts está desatualizado: rode "npm run gen:policy -w apps/academy-web".'); process.exit(1); }
  } else {
    writeFileSync(OUT, next, 'utf8');
    console.log(`policy-content.ts gerado (versão ${JSON.stringify(convert(readFileSync(SRC, 'utf8')).version)}).`);
  }
}
