/**
 * Template de HTML com escape automático (mesma ideia do site institucional).
 * Todo valor interpolado é escapado, exceto o que foi marcado com raw() ou produzido
 * por outro html``. Dados vindos da API nunca viram HTML ativo.
 */
const marker = Symbol('safe-html');

export interface Html {
  readonly [marker]: true;
  readonly value: string;
}

const make = (value: string): Html => ({ [marker]: true, value });

/** Marca uma string como HTML já seguro. Só para texto produzido pelo próprio código. */
export const raw = make;

export function isHtml(v: unknown): v is Html {
  return typeof v === 'object' && v !== null && marker in v;
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(v: unknown): string {
  return String(v).replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
}

function render(v: unknown): string {
  if (v === null || v === undefined || typeof v === 'boolean') return '';
  if (isHtml(v)) return v.value;
  if (Array.isArray(v)) return v.map(render).join('');
  return escapeHtml(v);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0] ?? '';
  values.forEach((v, i) => {
    out += render(v) + (strings[i + 1] ?? '');
  });
  return make(out);
}

export const toString = (h: Html): string => h.value;
