import type { SessionUser } from './api.ts';
import { dateBR, duration, hours, label, LEVELS, LESSON_TYPES, plural } from './format.ts';
import { html, raw, type Html } from './html.ts';
import { POLICY_HTML } from './policy-content.ts';
import { enc } from './router.ts';
import { alert, empty, field, formError, pager, priceBlock, qs, thumb } from './ui.ts';

export interface ViewCtx {
  user: SessionUser | null;
  siteUrl: string;
  academyUrl: string;
}

export function courseCard(c: any): Html {
  return html`<article class="card course-card">
  <a class="card-media" href="/cursos/${enc(c.slug)}" tabindex="-1" aria-hidden="true">${thumb(c.thumbnailUrl, c.title)}</a>
  <div class="card-body">
    <p class="eyebrow">${c.category?.name ?? 'Curso'}</p>
    <h3><a href="/cursos/${enc(c.slug)}">${c.title}</a></h3>
    <p class="muted">${c.shortDescription}</p>
    <ul class="meta-list"><li>${hours(c.workloadHours)}</li><li>${label(LEVELS, c.level)}</li>${c.lessonCount ? html`<li>${plural(c.lessonCount, 'aula', 'aulas')}</li>` : ''}</ul>
    <p class="card-price">${priceBlock(c.price)}</p>
  </div>
</article>`;
}

export function home(d: { courses: any[] }): Html {
  return html`<section class="hero"><div class="container">
  <p class="eyebrow">ZinidTech Academy</p>
  <h1>Cursos livres de capacitação profissional</h1>
  <p class="lead">Estude no seu ritmo, acompanhe seu progresso e, ao concluir, receba um certificado com código e QR Code que qualquer pessoa pode validar.</p>
  <p class="actions"><a class="btn btn-primary" href="/cursos">Ver cursos</a> <a class="btn btn-secondary" href="/validar">Validar um certificado</a></p>
</div></section>
<section class="section"><div class="container">
  <h2>Como funciona</h2>
  <ol class="steps">
    <li><strong>Escolha um curso</strong><span class="muted">Veja o programa completo antes de comprar.</span></li>
    <li><strong>Estude</strong><span class="muted">As aulas ficam na sua área do aluno, com o progresso salvo.</span></li>
    <li><strong>Faça a avaliação</strong><span class="muted">Libera com 80% das aulas obrigatórias concluídas. A aprovação exige nota 7,0 ou mais.</span></li>
    <li><strong>Receba o certificado</strong><span class="muted">PDF com QR Code e página pública de validação.</span></li>
  </ol>
</div></section>
<section class="section"><div class="container">
  <h2>Cursos</h2>
  ${d.courses.length === 0 ? empty('Os cursos estão chegando', 'Ainda não há cursos publicados. Volte em breve.') : html`<div class="grid">${d.courses.map(courseCard)}</div><p class="actions"><a class="btn btn-secondary" href="/cursos">Ver todos os cursos</a></p>`}
</div></section>
`;
}

export function catalog(d: { items: any[]; meta: any; categories: any[] }, query: Record<string, string>): Html {
  const sel = (v: string, cur: string | undefined) => (v === (cur ?? '') ? 'selected' : '');
  const hrefFor = (page: number) => `/cursos${qs({ ...query, page })}`;
  return html`<div class="container section">
  <h1>Cursos</h1>
  <form class="filters" data-form="catalog-filter" role="search" aria-label="Filtrar cursos">
    <div class="field"><label for="q">Buscar</label><input id="q" name="q" type="search" value="${query.q ?? ''}" maxlength="100"></div>
    <div class="field"><label for="category">Categoria</label><select id="category" name="category"><option value="">Todas</option>${d.categories.map((c) => html`<option value="${c.slug}" ${sel(c.slug, query.category)}>${c.name}</option>`)}</select></div>
    <div class="field"><label for="level">Nível</label><select id="level" name="level"><option value="">Todos</option>${Object.entries(LEVELS).map(([k, v]) => html`<option value="${k}" ${sel(k, query.level)}>${v}</option>`)}</select></div>
    <div class="field"><label for="sort">Ordenar</label><select id="sort" name="sort">
      <option value="" ${sel('', query.sort)}>Mais recentes</option><option value="title" ${sel('title', query.sort)}>Nome (A-Z)</option><option value="price" ${sel('price', query.sort)}>Menor preço</option><option value="-price" ${sel('-price', query.sort)}>Maior preço</option></select></div>
    <button class="btn btn-primary" type="submit">Filtrar</button>
  </form>
  <p class="muted" aria-live="polite">${d.meta.total} ${d.meta.total === 1 ? 'curso encontrado' : 'cursos encontrados'}</p>
  ${d.items.length === 0 ? empty('Nenhum curso encontrado', 'Tente outros filtros ou limpe a busca.', html`<a class="btn btn-secondary" href="/cursos">Limpar filtros</a>`) : html`<div class="grid">${d.items.map(courseCard)}</div>`}
  ${pager(d.meta, hrefFor)}
</div>`;
}

export function courseDetail(d: { course: any; enrolled: boolean }, ctx: ViewCtx): Html {
  const c = d.course;
  const lessons = (c.modules as any[]).reduce((n, m) => n + m.lessons.length, 0);
  const cta = d.enrolled
    ? html`<a class="btn btn-primary" href="/painel/cursos/${enc(c.slug)}">Ir para o curso</a>`
    : html`<button class="btn btn-primary" type="button" data-action="buy" data-course-id="${c.id}" data-course-slug="${c.slug}">${c.price.amountCents === 0 ? 'Matricular-se gratuitamente' : 'Comprar curso'}</button>`;
  return html`<div class="container section course-detail">
  <div class="course-main">
    <p class="eyebrow">${c.category?.name ?? 'Curso'}</p>
    <h1>${c.title}</h1>
    <p class="lead">${c.shortDescription}</p>
    <ul class="meta-list"><li>${hours(c.workloadHours)} de carga horária</li><li>${label(LEVELS, c.level)}</li><li>${plural(lessons, 'aula', 'aulas')}</li>${c.durationSeconds ? html`<li>${duration(c.durationSeconds)} de conteúdo</li>` : ''}</ul>
    ${c.instructor ? html`<p><strong>Instrutor:</strong> ${c.instructor.name}</p>${c.instructor.bio ? html`<p class="muted">${c.instructor.bio}</p>` : ''}` : ''}
    ${c.description ? html`<h2>Sobre o curso</h2>${paragraphs(c.description)}` : ''}
    <h2>Programa</h2>
    ${(c.modules as any[]).length === 0 ? html`<p class="muted">O programa será publicado em breve.</p>` : (c.modules as any[]).map((m) => html`<details class="module" open>
      <summary>${m.title} <span class="muted small">(${plural(m.lessons.length, 'aula', 'aulas')})</span></summary>
      ${m.description ? html`<p class="muted">${m.description}</p>` : ''}
      <ul class="lesson-list">${(m.lessons as any[]).map((l) => html`<li><span>${l.title}</span><span class="muted small">${label(LESSON_TYPES, l.type)}${l.durationSeconds ? ` · ${duration(l.durationSeconds)}` : ''}${l.isRequired ? '' : ' · opcional'}</span></li>`)}</ul></details>`)}
  </div>
  <aside class="buy-box" aria-label="Compra">
    <p class="buy-price">${priceBlock(c.price)}</p>
    <p class="muted small">${c.access.type === 'LIFETIME' ? 'Acesso vitalício.' : `Acesso por ${c.access.days} dias.`}</p>
    ${cta}
    <div data-form-error-slot>${formError}</div>
    <p class="muted small">Curso livre de capacitação. O certificado é emitido ao concluir pelo menos 80% das aulas obrigatórias e ser aprovado na avaliação com nota 7,0 ou mais. Não equivale a diploma reconhecido pelo MEC.</p>
    ${ctx.user ? '' : html`<p class="muted small">Para comprar você entra ou cria sua conta.</p>`}
  </aside>
</div>`;
}

/** Texto simples em parágrafos (linhas em branco separam). Nunca interpreta HTML. */
export function paragraphs(text: string): Html {
  return html`${text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => html`<p>${p}</p>`)}`;
}

const authPage = (title: string, intro: Html | string, body: Html): Html => html`<div class="container narrow section"><h1>${title}</h1><p class="muted">${intro}</p>${body}</div>`;

export function login(d: { next: string; verified?: boolean; reset?: boolean }): Html {
  return authPage('Entrar', 'Acesse sua área do aluno.', html`
  ${d.verified ? alert('success', 'E-mail confirmado. Agora é só entrar.') : ''}
  ${d.reset ? alert('success', 'Senha alterada. Entre com a nova senha.') : ''}
  <form data-form="login" novalidate>
    <input type="hidden" name="next" value="${d.next}">
    ${field({ name: 'email', label: 'E-mail', type: 'email', autocomplete: 'email', required: true })}
    ${field({ name: 'password', label: 'Senha', type: 'password', autocomplete: 'current-password', required: true })}
    ${formError}
    <div data-resend hidden>${alert('warning', html`Confirme seu e-mail para entrar. <button class="link-button" type="button" data-action="resend-verification">Reenviar e-mail de confirmação</button>`)}</div>
    <button class="btn btn-primary" type="submit">Entrar</button>
  </form>
  <p><a href="/esqueci-senha">Esqueci minha senha</a></p>
  <p>Ainda não tem conta? <a href="/cadastrar${d.next !== '/painel' ? qs({ next: d.next }) : ''}">Criar conta</a></p>`);
}

export function register(d: { next: string }): Html {
  return authPage('Criar conta', 'Leva um minuto. Você confirma o e-mail e já pode entrar.', html`
  <form data-form="register" novalidate>
    <input type="hidden" name="next" value="${d.next}">
    ${field({ name: 'name', label: 'Nome completo', autocomplete: 'name', required: true, maxlength: 120 })}
    ${field({ name: 'email', label: 'E-mail', type: 'email', autocomplete: 'email', required: true })}
    ${field({ name: 'cpf', label: 'CPF', autocomplete: 'off', inputmode: 'numeric', required: true, hint: 'Usado para identificar o titular do certificado e evitar contas duplicadas. Nunca aparece na validação pública.', maxlength: 14 })}
    ${field({ name: 'password', label: 'Senha', type: 'password', autocomplete: 'new-password', required: true, minlength: 10, hint: 'No mínimo 10 caracteres, não só números e sem senhas comuns.' })}
    <div class="field check"><input id="f-consent" name="consent" type="checkbox" required aria-describedby="f-consent-err"><label for="f-consent">Li e aceito a <a href="/privacidade" target="_blank" rel="noopener">política de privacidade</a> da ZinidTech.</label>
      <p class="field-error" id="f-consent-err" data-error-for="consent" role="alert"></p></div>
    ${formError}
    <button class="btn btn-primary" type="submit">Criar conta</button>
  </form>
  <p>Já tem conta? <a href="/entrar${d.next !== '/painel' ? qs({ next: d.next }) : ''}">Entrar</a></p>`);
}

export const registered = (email: string): Html => authPage('Confira seu e-mail', html`Enviamos um link de confirmação para <strong>${email}</strong>. O link vale por tempo limitado.`, html`
  <p class="muted">Não chegou? Veja a caixa de spam ou peça um novo envio (1 por minuto).</p>
  <p><button class="btn btn-secondary" type="button" data-action="resend-verification" data-email="${email}">Reenviar e-mail de confirmação</button></p>
  <div data-form-error-slot>${formError}</div><p><a href="/entrar">Ir para o login</a></p>`);

export const verifyEmail = (d: { ok: boolean; message: string }): Html =>
  authPage('Confirmação de e-mail', '', d.ok ? html`${alert('success', d.message)}<p><a class="btn btn-primary" href="/entrar">Entrar</a></p>` : html`${alert('error', d.message)}<p class="muted">Peça um novo link na tela de login.</p><p><a class="btn btn-secondary" href="/entrar">Ir para o login</a></p>`);

export const forgot = (): Html => authPage('Recuperar senha', 'Informe o e-mail da conta. Se ele existir, enviaremos um link válido por 30 minutos.', html`
  <form data-form="forgot" novalidate>${field({ name: 'email', label: 'E-mail', type: 'email', autocomplete: 'email', required: true })}${formError}<button class="btn btn-primary" type="submit">Enviar link</button></form>
  <p><a href="/entrar">Voltar ao login</a></p>`);

export const reset = (d: { token: string }): Html =>
  d.token === ''
    ? authPage('Redefinir senha', '', html`${alert('error', 'Link inválido. Peça um novo link de recuperação.')}<p><a href="/esqueci-senha">Recuperar senha</a></p>`)
    : authPage('Redefinir senha', 'Escolha uma senha nova. Você será desconectado dos outros dispositivos.', html`
  <form data-form="reset" novalidate><input type="hidden" name="token" value="${d.token}">
  ${field({ name: 'password', label: 'Nova senha', type: 'password', autocomplete: 'new-password', required: true, minlength: 10, hint: 'No mínimo 10 caracteres.' })}${formError}<button class="btn btn-primary" type="submit">Salvar senha</button></form>`);

export function validate(d: { code: string | null; result: any | null; notFound: boolean }): Html {
  const form = html`<form class="inline-form" data-form="validate" role="search"><div class="field"><label for="code">Código do certificado</label><input id="code" name="code" value="${d.code ?? ''}" placeholder="ZT-XXXX-XXXX-XXXX" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" required></div><button class="btn btn-primary" type="submit">Validar</button></form>`;
  let result: Html = html``;
  if (d.notFound) result = html`<div class="verdict verdict-bad" role="status"><h2>Certificado inexistente</h2><p>Nenhum certificado da ZinidTech Academy tem este código. Confira se digitou corretamente.</p></div>`;
  if (d.result) {
    const r = d.result;
    const ok = r.status === 'VALID';
    result = html`<div class="verdict ${ok ? 'verdict-ok' : 'verdict-warn'}" role="status">
    <h2>${ok ? 'Certificado autêntico e válido' : 'Certificado autêntico, porém revogado'}</h2>
    ${ok ? '' : html`<p>Este certificado foi revogado em ${dateBR(r.revokedAt)} e não tem mais validade.</p>`}
    <dl class="facts"><div><dt>Código</dt><dd>${r.code}</dd></div><div><dt>Nome</dt><dd>${r.holderName}</dd></div><div><dt>Curso</dt><dd>${r.courseTitle}</dd></div><div><dt>Carga horária</dt><dd>${hours(r.workloadHours)}</dd></div><div><dt>Conclusão</dt><dd>${dateBR(r.completedAt)}</dd></div><div><dt>Emissão</dt><dd>${dateBR(r.issuedAt)}</dd></div><div><dt>Emitido por</dt><dd>${r.issuer}</dd></div></dl>
    ${r.notice ? html`<p class="muted small">${r.notice}</p>` : ''}</div>`;
  }
  return html`<div class="container narrow section"><h1>Validar certificado</h1><p class="muted">Digite o código impresso no certificado ou leia o QR Code. A validação é pública e não mostra CPF nem e-mail.</p>${form}${result}</div>`;
}

/** Texto vindo de docs/POLITICA-PRIVACIDADE.md (gerado por scripts/gen-policy.ts); HTML produzido pelo próprio código, com escape. */
export const privacyPolicy = (): Html => html`<div class="container narrow section policy"><h1>Política de Privacidade da ZinidTech Academy</h1>${raw(POLICY_HTML)}</div>`;

export const notFound = (): Html => html`<div class="container narrow section"><h1>Página não encontrada</h1><p class="muted">O endereço não existe ou mudou.</p><p><a class="btn btn-primary" href="/cursos">Ver cursos</a></p></div>`;

export const failure = (message: string, retry = true): Html => html`<div class="container narrow section"><h1>Não foi possível carregar</h1>${alert('error', message)}${retry ? html`<p><button class="btn btn-secondary" type="button" data-action="reload">Tentar de novo</button></p>` : ''}</div>`;

