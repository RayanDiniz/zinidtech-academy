/**
 * Cola entre o navegador e o resto do código: roteamento por History API, eventos e foco.
 * É propositalmente fina; as regras ficam em api.ts, pages.ts, actions.ts e nas views, que rodam no Node.
 * Este arquivo só roda no navegador e é verificado por teste em navegador real (ver docs/ACADEMY-WEB.md).
 */
import { ACTIONS, type ActionResult } from './actions.ts';
import { ApiError, createApi, type Api, type StorageLike } from './api.ts';
import type { Html } from './html.ts';
import { matchRoute } from './router.ts';
import { pageByName, ROUTES } from './pages.ts';
import { header } from './shell.ts';
import { failure, notFound, type ViewCtx } from './views-public.ts';

interface ClientConfig {
  apiUrl: string;
  siteUrl: string;
  academyUrl: string;
}

const cfg = (globalThis as any).ZT_CONFIG as ClientConfig;

function pickStorage(): StorageLike {
  try {
    const k = '__zt_probe';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return localStorage;
  } catch {
    const mem = new Map<string, string>();
    return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
  }
}

const $ = <T extends Element>(sel: string, root: ParentNode = document): T | null => root.querySelector<T>(sel);
const main = $('#main') as HTMLElement;
const headerEl = $('#site-header') as HTMLElement;

let currentPath = location.pathname;
let navToken = 0;
let timer: number | undefined;

const api: Api = createApi({
  baseUrl: cfg.apiUrl,
  fetch: (...a) => fetch(...a),
  storage: pickStorage(),
  onSession: () => paintHeader(),
});

const ctx = (): ViewCtx => ({ user: api.user(), siteUrl: cfg.siteUrl, academyUrl: cfg.academyUrl });

function paintHeader(): void {
  headerEl.innerHTML = header(api.user(), currentPath, cfg.siteUrl).value;
}

function setRobots(noindex: boolean): void {
  let m = $<HTMLMetaElement>('meta[name="robots"]');
  if (!noindex) {
    m?.remove();
    return;
  }
  if (!m) {
    m = document.createElement('meta');
    m.name = 'robots';
    document.head.append(m);
  }
  m.content = 'noindex, follow';
}

function show(view: Html, title: string, noindex = false): void {
  clearInterval(timer);
  main.removeAttribute('aria-busy');
  main.innerHTML = view.value;
  document.title = `${title} | ZinidTech Academy`;
  setRobots(noindex);
  paintHeader();
  const h1 = $<HTMLElement>('h1', main);
  if (h1) {
    h1.setAttribute('tabindex', '-1');
    h1.focus({ preventScroll: true });
  }
  window.scrollTo(0, 0);
  startTimer();
}

function startTimer(): void {
  const el = $<HTMLElement>('[data-remaining]', main);
  if (!el) return;
  let left = Number(el.dataset.remaining);
  const text = $<HTMLElement>('[data-timer-text]', el);
  const tick = (): void => {
    left -= 1;
    if (text) text.textContent = left > 0 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'tempo esgotado';
    if (left <= 0) {
      clearInterval(timer);
      void render(location.pathname + location.search, false);
    }
  };
  timer = window.setInterval(tick, 1000);
}

function go(url: string, replace = false): void {
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  void render(url, true);
}

async function render(url: string, scroll: boolean): Promise<void> {
  const token = ++navToken;
  const m = matchRoute(ROUTES, url);
  currentPath = m?.path ?? url.split('?')[0] ?? '/';
  if (!m) return show(notFound(), 'Página não encontrada', true);
  const page = pageByName(m.name)!;
  if (page.guestOnly && api.user() !== null) return go('/painel', true);
  if (page.auth && api.user() === null) return go(`/entrar?next=${encodeURIComponent(url)}`, true);
  const role = api.user()?.role ?? '';
  if (page.roles && !page.roles.includes(role)) return show(failure('Você não tem permissão para ver esta área.', false), 'Acesso negado', true);
  main.setAttribute('aria-busy', 'true');
  paintHeader();
  try {
    const data = await page.load(api, m);
    if (token !== navToken) return;
    show(page.render(data, ctx(), m), page.title(data, m), page.noindex ?? false);
    if (!scroll) window.scrollTo(0, 0);
  } catch (e) {
    if (token !== navToken) return;
    if (e instanceof ApiError) {
      if (e.code === 'SESSION_ENDED' || (e.status === 401 && page.auth)) return go(`/entrar?next=${encodeURIComponent(url)}`, true);
      if (e.status === 404) return show(notFound(), 'Página não encontrada', true);
      if (e.status === 403 && page.name !== 'dashboard') return show(failure(e.message, false), 'Acesso negado', true);
      return show(failure(e.message), 'Erro', true);
    }
    console.error(e);
    show(failure('Algo inesperado aconteceu. Tente de novo.'), 'Erro', true);
  }
}

function formValues(form: HTMLFormElement | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!form) return out;
  for (const [k, v] of new FormData(form)) if (typeof v === 'string') out[k] = v;
  return out;
}

/** Caixa de erro da ação: a do espaço reservado da página (botões fora de formulário) ou a do próprio formulário. */
const errorBox = (scope: ParentNode): HTMLElement | null => scope.querySelector<HTMLElement>('[data-form-error-slot] [data-form-error]') ?? scope.querySelector<HTMLElement>('[data-form-error]');

function clearErrors(scope: ParentNode): void {
  for (const e of scope.querySelectorAll<HTMLElement>('[data-error-for]')) e.textContent = '';
  for (const e of scope.querySelectorAll<HTMLElement>('[data-form-error]')) {
    e.textContent = '';
    e.classList.remove('ok');
  }
}

function showError(scope: ParentNode, err: unknown): void {
  const e = err instanceof ApiError ? err : new ApiError(0, 'UNKNOWN', 'Algo inesperado aconteceu. Tente de novo.');
  if (!(err instanceof ApiError)) console.error(err);
  let first: HTMLElement | null = null;
  for (const [name, msg] of Object.entries(e.fields)) {
    const slot = scope.querySelector<HTMLElement>(`[data-error-for="${CSS.escape(name)}"]`);
    if (slot) {
      slot.textContent = String(msg);
      first ??= scope.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
    }
  }
  const box = errorBox(scope);
  if (box) box.textContent = e.message;
  if (e.code === 'EMAIL_NOT_VERIFIED') scope.querySelector<HTMLElement>('[data-resend]')?.removeAttribute('hidden');
  first?.focus();
}

function apply(res: ActionResult, scope: ParentNode, form: HTMLFormElement | null): void {
  if (res.download) {
    const url = URL.createObjectURL(res.download.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.download.filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  if (res.html) return show(res.html, document.title.replace(/ \| ZinidTech Academy$/, ''));
  if (res.redirect) return go(res.redirect);
  if (res.reload) return void render(location.pathname + location.search, true);
  const box = errorBox(scope);
  if (box && (res.message || res.confirm)) {
    box.textContent = res.message ?? res.confirm ?? '';
    box.classList.toggle('ok', res.message !== undefined);
  }
  if (res.confirm) {
    if (!form) return;
    let hidden = form.querySelector<HTMLInputElement>('input[name="confirm"]');
    if (!hidden) {
      hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = 'confirm';
      form.append(hidden);
    }
    hidden.value = '1';
  }
}

async function run(name: string, el: HTMLElement, form: HTMLFormElement | null, scope: ParentNode, button?: HTMLButtonElement | null): Promise<void> {
  const action = ACTIONS[name];
  if (!action) return;
  clearErrors(scope);
  button?.setAttribute('disabled', '');
  try {
    apply(await action({ api, form: formValues(form), data: { ...el.dataset } as Record<string, string> }), scope, form);
  } catch (err) {
    if (err instanceof ApiError && (err.code === 'SESSION_ENDED' || (err.status === 401 && name !== 'login'))) return go(`/entrar?next=${encodeURIComponent(location.pathname)}`);
    showError(scope, err);
  } finally {
    button?.removeAttribute('disabled');
  }
}

document.addEventListener('submit', (ev) => {
  const form = (ev.target as HTMLElement).closest<HTMLFormElement>('form[data-form]');
  if (!form) return;
  ev.preventDefault();
  void run(form.dataset.form as string, form, form, form, form.querySelector<HTMLButtonElement>('button[type="submit"]'));
});

document.addEventListener('click', (ev) => {
  const t = ev.target as HTMLElement;
  const btn = t.closest<HTMLElement>('[data-action]');
  if (btn) {
    ev.preventDefault();
    const name = btn.dataset.action as string;
    if (name === 'reload') return void render(location.pathname + location.search, true);
    if (name === 'copy-pix') {
      const box = $<HTMLTextAreaElement>('[data-pix]');
      if (box) {
        box.select();
        void navigator.clipboard?.writeText(box.value).catch(() => document.execCommand('copy'));
        btn.textContent = 'Código copiado';
      }
      return;
    }
    const form = btn.closest('form');
    const scope = form ?? btn.closest<HTMLElement>('.buy-box, .lesson-actions, .card-body') ?? main;
    // Ação destrutiva: o primeiro clique só arma o botão e mostra o aviso; o segundo (em até 8 s) executa.
    const warn = btn.dataset.confirm;
    if (warn && btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      const original = btn.textContent;
      btn.textContent = 'Clique de novo para confirmar';
      const box = errorBox(scope);
      if (box) box.textContent = warn;
      setTimeout(() => {
        btn.removeAttribute('data-armed');
        btn.textContent = original;
      }, 8000);
      return;
    }
    return void run(name, btn, form, scope, btn as HTMLButtonElement);
  }
  const a = t.closest<HTMLAnchorElement>('a[href]');
  if (!a || ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
  if (a.target && a.target !== '_self') return;
  if (a.hasAttribute('download')) return;
  const u = new URL(a.href, location.href);
  if (u.origin !== location.origin) return;
  ev.preventDefault();
  go(u.pathname + u.search);
});

document.addEventListener('change', (ev) => {
  const input = ev.target as HTMLInputElement;
  const qid = input.dataset?.questionId;
  const form = input.closest<HTMLFormElement>('form[data-form="exam-submit"]');
  if (!qid || !form) return;
  const slot = form.querySelector<HTMLElement>(`[data-error-for="q-${CSS.escape(qid)}"]`);
  if (slot) slot.textContent = '';
  api.put(`/me/exam-attempts/${encodeURIComponent(form.dataset.attemptId as string)}/answers/${encodeURIComponent(qid)}`, { optionId: input.value }).catch((e: unknown) => {
    if (slot) slot.textContent = e instanceof ApiError ? e.message : 'Não foi possível salvar esta resposta.';
  });
});

window.addEventListener('popstate', () => void render(location.pathname + location.search, false));

void (async () => {
  await api.restore();
  paintHeader();
  await render(location.pathname + location.search, false);
})();

