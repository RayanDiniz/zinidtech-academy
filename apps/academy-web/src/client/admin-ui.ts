import { escapeHtml, html, raw, type Html } from './html.ts';
import { dateBR, label } from './format.ts';
import { enc } from './router.ts';
import { pager, qs } from './ui.ts';

/** Papéis que enxergam a área administrativa (o servidor confere de novo em cada chamada). */
export const ADMIN_ROLES: readonly string[] = ['ADMIN', 'SUPER_ADMIN'];

interface NavItem {
  key: string;
  href: string;
  text: string;
}
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Geral',
    items: [
      { key: 'dashboard', href: '/admin', text: 'Painel' },
      { key: 'reports', href: '/admin/relatorios', text: 'Relatórios' },
      { key: 'audit', href: '/admin/auditoria', text: 'Auditoria' },
    ],
  },
  {
    group: 'Educacional (Academy)',
    items: [
      { key: 'courses', href: '/admin/cursos', text: 'Cursos' },
      { key: 'categories', href: '/admin/categorias', text: 'Categorias' },
      { key: 'instructors', href: '/admin/instrutores', text: 'Instrutores' },
      { key: 'orders', href: '/admin/pedidos', text: 'Pedidos' },
      { key: 'enrollments', href: '/admin/matriculas', text: 'Matrículas' },
      { key: 'certificates', href: '/admin/certificados', text: 'Certificados' },
      { key: 'users', href: '/admin/alunos', text: 'Alunos e usuários' },
    ],
  },
  {
    group: 'Atendimento',
    items: [{ key: 'support', href: '/admin/suporte', text: 'Suporte ao aluno' }],
  },
];

/** Moldura de todas as telas administrativas, com o menu lateral. */
export function adminLayout(active: string, title: string, body: Html, actions?: Html): Html {
  return html`<div class="container section admin">
  <aside class="admin-nav" aria-label="Administração">
    ${NAV.map((g) => html`<h2 class="admin-nav-title">${g.group}</h2><ul>${g.items.map((i) => html`<li><a href="${i.href}" ${i.key === active ? 'aria-current="page"' : ''}>${i.text}</a></li>`)}</ul>`)}
  </aside>
  <div class="admin-main">
    <div class="admin-head"><h1>${title}</h1>${actions ? html`<div class="actions">${actions}</div>` : ''}</div>
    ${body}
  </div></div>`;
}

export function table(headers: string[], rows: Html[][], caption: string): Html {
  return html`<div class="table-wrap"><table class="table"><caption class="sr-only">${caption}</caption>
  <thead><tr>${headers.map((h) => html`<th scope="col">${h}</th>`)}</tr></thead>
  <tbody>${rows.map((r) => html`<tr>${r.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody></table></div>`;
}

export { badge, checkboxField, GOOD, selectField, statusBadge, textareaField, type Option } from './ui.ts';

/** Botão de ação. Com `confirm`, o primeiro clique só arma o botão e o segundo executa (ver app.ts). */
export function actionButton(text: string, action: string, data: Record<string, string>, o: { kind?: 'primary' | 'secondary' | 'danger'; confirm?: string } = {}): Html {
  const attrs = Object.entries(data)
    .map(([k, v]) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${escapeHtml(v)}"`)
    .join(' ');
  return html`<button class="btn btn-${o.kind ?? 'secondary'} btn-small" type="button" data-action="${action}" ${o.confirm ? html`data-confirm="${o.confirm}"` : ''} ${raw(attrs)}>${text}</button>`;
}

/** Formulário de filtro da lista: manda para `base` com os filtros na URL. */
export function filterForm(base: string, controls: Html): Html {
  return html`<form class="filters" data-form="admin-filter" data-base="${base}" role="search">${controls}<button class="btn btn-secondary btn-small" type="submit">Filtrar</button><p class="form-error" data-form-error role="alert"></p></form>`;
}

export const listPager = (meta: { page: number; totalPages: number } | undefined, base: string, query: Record<string, string>): Html =>
  meta ? pager(meta, (p) => `${base}${qs({ ...query, page: p })}`) : html``;

export const idLink = (path: string, id: string, text: string): Html => html`<a href="${path}/${enc(id)}">${text}</a>`;
export const when = (iso: string | null | undefined): string => dateBR(iso);
export const shortId = (id: string): string => id.slice(0, 8);
