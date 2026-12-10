import { html, type Html } from './html.ts';
import { brl, label, safeImage } from './format.ts';
import { enc } from './router.ts';

export interface FieldOpts {
  name: string;
  label: string;
  type?: string;
  autocomplete?: string;
  required?: boolean;
  hint?: string;
  value?: string;
  inputmode?: string;
  maxlength?: number;
  minlength?: number;
}

/** Campo de formulário com rótulo, dica e espaço para a mensagem de erro do servidor (data-error-for). */
export function field(f: FieldOpts): Html {
  const id = `f-${f.name}`;
  const described = `${f.hint ? `${id}-hint ` : ''}${id}-err`;
  return html`<div class="field">
  <label for="${id}">${f.label}${f.required ? html` <span class="req" aria-hidden="true">*</span>` : ''}</label>
  ${f.hint ? html`<p class="hint" id="${id}-hint">${f.hint}</p>` : ''}
  <input id="${id}" name="${f.name}" type="${f.type ?? 'text'}" ${f.autocomplete ? html`autocomplete="${f.autocomplete}"` : ''} ${f.required ? 'required' : ''} ${f.inputmode ? html`inputmode="${f.inputmode}"` : ''} ${f.maxlength ? html`maxlength="${f.maxlength}"` : ''} ${f.minlength ? html`minlength="${f.minlength}"` : ''} value="${f.value ?? ''}" aria-describedby="${described.trim()}">
  <p class="field-error" id="${id}-err" data-error-for="${f.name}" role="alert"></p>
</div>`;
}

export const formError = html`<p class="form-error" data-form-error role="alert"></p>`;

export function alert(kind: 'info' | 'error' | 'success' | 'warning', body: Html | string): Html {
  return html`<div class="alert alert-${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${body}</div>`;
}

export function progressBar(percent: number, label: string): Html {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  return html`<progress class="progress" max="100" value="${p}" aria-label="${label}">${p}%</progress><p class="muted small">${p}% concluído</p>`;
}

export function priceBlock(price: { amountCents: number; fullCents: number; promotional: unknown }): Html {
  if (price.amountCents === 0) return html`<span class="price">Gratuito</span>`;
  const promo = price.amountCents < price.fullCents;
  return html`<span class="price">${brl(price.amountCents)}</span>${promo ? html` <s class="muted small" aria-label="preço sem desconto">${brl(price.fullCents)}</s>` : ''}`;
}

export function thumb(url: unknown, title: string): Html {
  const src = safeImage(url);
  return src ? html`<img class="thumb" src="${src}" alt="" loading="lazy" decoding="async" width="640" height="360">` : html`<div class="thumb thumb-empty" aria-hidden="true"><span>${title.slice(0, 1).toUpperCase()}</span></div>`;
}

export function pager(meta: { page: number; totalPages: number }, hrefFor: (page: number) => string): Html {
  if (meta.totalPages <= 1) return html``;
  const prev = meta.page > 1 ? html`<a class="btn btn-secondary" href="${hrefFor(meta.page - 1)}" rel="prev">Anterior</a>` : '';
  const next = meta.page < meta.totalPages ? html`<a class="btn btn-secondary" href="${hrefFor(meta.page + 1)}" rel="next">Próxima</a>` : '';
  return html`<nav class="pager" aria-label="Paginação">${prev}<span class="muted">Página ${meta.page} de ${meta.totalPages}</span>${next}</nav>`;
}

export const qs = (params: Record<string, string | number | undefined | null>): string => {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${enc(k)}=${enc(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};

export function empty(title: string, text: string, cta?: Html): Html {
  return html`<div class="empty"><h2>${title}</h2><p class="muted">${text}</p>${cta ?? ''}</div>`;
}

export interface Option {
  value: string;
  text: string;
}

export function selectField(o: { name: string; label: string; options: Option[]; value?: string | null; required?: boolean; hint?: string; blank?: string }): Html {
  const id = `f-${o.name}`;
  return html`<div class="field"><label for="${id}">${o.label}${o.required ? html` <span class="req" aria-hidden="true">*</span>` : ''}</label>
  ${o.hint ? html`<p class="hint" id="${id}-hint">${o.hint}</p>` : ''}
  <select id="${id}" name="${o.name}" ${o.required ? 'required' : ''} aria-describedby="${o.hint ? `${id}-hint ` : ''}${id}-err">
    ${o.blank !== undefined ? html`<option value="">${o.blank}</option>` : ''}
    ${o.options.map((x) => html`<option value="${x.value}" ${x.value === (o.value ?? '') ? 'selected' : ''}>${x.text}</option>`)}
  </select><p class="field-error" id="${id}-err" data-error-for="${o.name}" role="alert"></p></div>`;
}

export function textareaField(o: { name: string; label: string; value?: string | null; rows?: number; hint?: string; required?: boolean; maxlength?: number }): Html {
  const id = `f-${o.name}`;
  return html`<div class="field"><label for="${id}">${o.label}${o.required ? html` <span class="req" aria-hidden="true">*</span>` : ''}</label>
  ${o.hint ? html`<p class="hint" id="${id}-hint">${o.hint}</p>` : ''}
  <textarea id="${id}" name="${o.name}" rows="${o.rows ?? 4}" ${o.maxlength ? html`maxlength="${o.maxlength}"` : ''} ${o.required ? 'required' : ''} aria-describedby="${o.hint ? `${id}-hint ` : ''}${id}-err">${o.value ?? ''}</textarea>
  <p class="field-error" id="${id}-err" data-error-for="${o.name}" role="alert"></p></div>`;
}

export function checkboxField(o: { name: string; label: string; checked?: boolean }): Html {
  return html`<div class="field field-check"><label><input type="checkbox" name="${o.name}" ${o.checked ? 'checked' : ''}> ${o.label}</label><p class="field-error" data-error-for="${o.name}" role="alert"></p></div>`;
}

export const badge = (text: string, kind: 'ok' | 'warn' | 'bad' | 'muted' = 'muted'): Html => html`<span class="badge badge-${kind}">${text}</span>`;

export function statusBadge(map: Record<string, string>, key: string, kinds: Record<string, 'ok' | 'warn' | 'bad' | 'muted'> = {}): Html {
  return badge(label(map, key), kinds[key] ?? 'muted');
}

export const GOOD: Record<string, 'ok' | 'warn' | 'bad' | 'muted'> = {
  PUBLISHED: 'ok', ACTIVE: 'ok', PAID: 'ok', ISSUED: 'ok', ANSWERED: 'ok', CONFIRMED: 'ok',
  PENDING: 'warn', DRAFT: 'warn', SUSPENDED: 'warn', OPEN: 'warn',
  CANCELLED: 'bad', REVOKED: 'bad', REFUNDED: 'bad', EXPIRED: 'bad', FAILED: 'bad',
};

