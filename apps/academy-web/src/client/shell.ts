import type { SessionUser } from './api.ts';
import { html, type Html } from './html.ts';

const link = (href: string, text: string, path: string, match: (p: string) => boolean): Html => html`<li><a href="${href}" ${match(path) ? 'aria-current="page"' : ''}>${text}</a></li>`;

/** Cabeçalho: muda com o estado de login. Recebe o caminho atual para marcar o item ativo. */
export function header(user: SessionUser | null, path: string, siteUrl: string): Html {
  const first = user ? user.name.split(' ')[0] : '';
  return html`<div class="container header-inner">
  <a class="brand" href="/" aria-label="ZinidTech Academy, página inicial"><img src="/brand/logo-academy-horizontal-dark.svg" alt="ZinidTech Academy" height="32"></a>
  <nav aria-label="Principal"><ul class="nav">
    ${link('/cursos', 'Cursos', path, (p) => p === '/cursos' || p.startsWith('/cursos/'))}
    ${link('/validar', 'Validar certificado', path, (p) => p.startsWith('/validar'))}
    ${user
      ? html`${link('/painel', 'Meus cursos', path, (p) => p === '/painel' || p.startsWith('/painel/cursos'))}${link('/painel/certificados', 'Certificados', path, (p) => p === '/painel/certificados')}${link('/painel/pedidos', 'Compras', path, (p) => p.startsWith('/painel/pedidos'))}${link('/painel/suporte', 'Suporte', path, (p) => p.startsWith('/painel/suporte'))}${link('/painel/perfil', first ?? 'Perfil', path, (p) => p === '/painel/perfil')}${user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' ? link('/admin', 'Administração', path, (p) => p === '/admin' || p.startsWith('/admin/')) : ''}<li><button class="link-button" type="button" data-action="logout">Sair</button></li>`
      : html`${link('/entrar', 'Entrar', path, (p) => p === '/entrar')}<li><a class="btn btn-primary btn-small" href="/cadastrar">Criar conta</a></li>`}
    <li><a class="nav-site" href="${siteUrl}">ZinidTech</a></li>
  </ul></nav>
</div>`;
}
