import { brl, dateBR, dateTimeBR, duration, hours, label, LESSON_TYPES, ORDER_STATUS, PAYMENT_STATUS, SUPPORT_CATEGORY, SUPPORT_STATUS } from './format.ts';
import { html, type Html } from './html.ts';
import { enc } from './router.ts';
import { alert, empty, field, formError, GOOD, progressBar, selectField, statusBadge, textareaField, thumb } from './ui.ts';
import { paragraphs } from './views-public.ts';

const EXAM_REASONS: Record<string, string> = {
  NOT_ELIGIBLE: 'A avaliação libera quando você conclui pelo menos 80% das aulas obrigatórias.',
  NO_ATTEMPTS_LEFT: 'Você usou todas as tentativas desta avaliação.',
};

export function dashboard(d: { courses: any[] }): Html {
  return html`<div class="container section"><h1>Meus cursos</h1>
  ${d.courses.length === 0 ? empty('Você ainda não tem cursos', 'Escolha um curso no catálogo para começar.', html`<a class="btn btn-primary" href="/cursos">Ver cursos</a>`) : html`<div class="grid">${d.courses.map((e) => html`<article class="card"><a class="card-media" href="/painel/cursos/${enc(e.course.slug)}" tabindex="-1" aria-hidden="true">${thumb(e.course.thumbnailUrl, e.course.title)}</a>
    <div class="card-body"><h3><a href="/painel/cursos/${enc(e.course.slug)}">${e.course.title}</a></h3>
    <p class="muted small">${hours(e.course.workloadHours)} · ${e.access.expiresAt ? `acesso até ${dateBR(e.access.expiresAt)}` : 'acesso vitalício'}</p>
    ${progressBar(e.progress.percent, `Progresso em ${e.course.title}`)}
    <p class="muted small">${e.progress.eligibleForExam ? 'Avaliação liberada.' : `A avaliação libera com ${e.progress.requiredPercent}% das aulas obrigatórias.`}</p>
    <a class="btn btn-secondary" href="/painel/cursos/${enc(e.course.slug)}">${e.progress.percent > 0 ? 'Continuar' : 'Começar'}</a></div></article>`)}</div>`}</div>`;
}

export function courseOutline(d: any): Html {
  const slug = enc(d.course.slug);
  const resume = d.resumeLessonId as string | null;
  return html`<div class="container section"><p><a href="/painel">&larr; Meus cursos</a></p>
  <h1>${d.course.title}</h1>
  ${progressBar(d.progress.percent, `Progresso em ${d.course.title}`)}
  <p class="actions">
    ${resume ? html`<a class="btn btn-primary" href="/painel/cursos/${slug}/aulas/${enc(resume)}">${d.progress.percent > 0 ? 'Continuar de onde parou' : 'Começar'}</a>` : ''}
    <a class="btn ${d.progress.eligibleForExam ? 'btn-primary' : 'btn-secondary'}" href="/painel/cursos/${slug}/avaliacao">Avaliação final</a>
    <a class="btn btn-secondary" href="/painel/certificados">Certificados</a></p>
  ${d.modules.map((m: any) => html`<section class="module-block"><h2>${m.title}</h2>${m.description ? html`<p class="muted">${m.description}</p>` : ''}
    <ol class="lesson-list lesson-list-linked">${m.lessons.map((l: any) => html`<li class="${l.completed ? 'done' : ''}"><a href="/painel/cursos/${slug}/aulas/${enc(l.id)}"><span class="check" aria-hidden="true">${l.completed ? '✓' : '○'}</span><span>${l.title}</span></a>
      <span class="muted small">${l.completed ? html`<span class="sr-only">Concluída. </span>` : ''}${label(LESSON_TYPES, l.type)}${l.durationSeconds ? ` · ${duration(l.durationSeconds)}` : ''}${l.isRequired ? '' : ' · opcional'}</span></li>`)}</ol></section>`)}</div>`;
}

export function lesson(d: { lesson: any; slug: string }): Html {
  const l = d.lesson;
  const slug = enc(d.slug);
  const nav = (x: any, text: string, rel: string) => (x ? html`<a class="btn btn-secondary" rel="${rel}" href="/painel/cursos/${slug}/aulas/${enc(x.id)}">${text}: ${x.title}</a>` : '');
  return html`<div class="container section lesson"><p><a href="/painel/cursos/${slug}">&larr; Voltar ao curso</a> · <span class="muted">${l.module.title}</span></p>
  <h1>${l.title}</h1>
  <p class="muted small">${label(LESSON_TYPES, l.type)}${l.durationSeconds ? ` · ${duration(l.durationSeconds)}` : ''}${l.isRequired ? '' : ' · aula opcional'}</p>
  ${l.description ? html`<p class="lead">${l.description}</p>` : ''}
  ${l.hasVideo ? alert('info', 'O vídeo desta aula ainda não está disponível nesta versão da plataforma. A reprodução de vídeo será ligada quando o provedor de vídeo for definido.') : ''}
  ${l.content ? html`<div class="lesson-content">${paragraphs(l.content)}</div>` : ''}
  ${l.attachments.length ? html`<h2>Materiais</h2><ul>${l.attachments.map((a: any) => html`<li>${a.name} <span class="muted small">(download ainda não disponível)</span></li>`)}</ul>` : ''}
  <div class="lesson-actions" data-lesson-id="${l.id}" data-course-slug="${d.slug}">
    ${l.completed ? html`<p class="done-note" role="status">✓ Aula concluída</p><button class="btn btn-secondary" type="button" data-action="reopen-lesson" data-id="${l.id}">Reabrir aula</button>` : html`<button class="btn btn-primary" type="button" data-action="complete-lesson" data-id="${l.id}">Marcar como concluída</button>`}
    <div data-form-error-slot>${formError}</div>
  </div>
  <div class="progress-box">${progressBar(l.progress.percent, 'Progresso no curso')}${l.progress.eligibleForExam ? html`<p><a class="btn btn-primary" href="/painel/cursos/${slug}/avaliacao">Fazer a avaliação final</a></p>` : html`<p class="muted small">A avaliação final libera com ${l.progress.requiredPercent}% das aulas obrigatórias.</p>`}</div>
  <nav class="lesson-nav" aria-label="Navegação entre aulas">${nav(l.previous, 'Anterior', 'prev')}${nav(l.next, 'Próxima', 'next')}</nav></div>`;
}

export function exam(d: { slug: string; overview: any; attempt: any | null }): Html {
  const o = d.overview;
  const slug = enc(d.slug);
  const back = html`<p><a href="/painel/cursos/${slug}">&larr; Voltar ao curso</a></p>`;
  const a = d.attempt;
  if (a && a.status === 'IN_PROGRESS') {
    return html`<div class="container section">${back}<h1>${a.examTitle}</h1>
    <p class="muted">Tentativa ${a.number}. Nota mínima para aprovação: ${String(a.passingGrade).replace('.', ',')}. Suas respostas são salvas assim que você escolhe.</p>
    ${a.remainingSeconds !== null ? html`<p class="timer" role="timer" data-remaining="${a.remainingSeconds}">Tempo restante: <strong data-timer-text>${duration(a.remainingSeconds) || 'menos de 1 min'}</strong></p>` : ''}
    <form data-form="exam-submit" data-attempt-id="${a.id}" data-course-slug="${d.slug}" data-total="${a.questions.length}">
      ${a.questions.map((q: any) => html`<fieldset class="question"><legend><span class="muted">Questão ${q.number}.</span> ${q.statement}</legend>
        ${q.options.map((op: any) => html`<label class="option"><input type="radio" name="q-${q.id}" value="${op.id}" data-question-id="${q.id}" ${a.answers?.[q.id] === op.id ? 'checked' : ''}><span>${op.text}</span></label>`)}
        <p class="field-error" data-error-for="q-${q.id}" role="alert"></p></fieldset>`)}
      ${formError}<button class="btn btn-primary" type="submit">Enviar avaliação</button>
      <p class="muted small">Depois de enviar, não dá para alterar as respostas.</p></form></div>`;
  }
  const result = a && a.status === 'SUBMITTED' ? a.result : null;
  return html`<div class="container section">${back}<h1>${o.exam.title}</h1>
  ${o.exam.description ? html`<p class="lead">${o.exam.description}</p>` : ''}
  ${result ? html`<div class="verdict ${result.passed ? 'verdict-ok' : 'verdict-bad'}" role="status"><h2>${result.passed ? 'Aprovado' : 'Não foi dessa vez'}</h2>
    <p>Nota <strong>${String(result.grade).replace('.', ',')}</strong> (${result.correctCount} de ${result.totalQuestions} questões certas). Nota mínima: ${String(result.passingGrade).replace('.', ',')}.${result.timedOut ? ' O tempo acabou antes do envio.' : ''}</p>
    ${result.passed ? html`<p><a class="btn btn-primary" href="/painel/certificados">Emitir meu certificado</a></p>` : ''}</div>` : ''}
  <dl class="facts"><div><dt>Questões</dt><dd>${o.exam.questionCount}</dd></div><div><dt>Nota mínima</dt><dd>${String(o.exam.passingGrade).replace('.', ',')}</dd></div>
    <div><dt>Tentativas</dt><dd>${o.attemptsUsed} usadas${o.attemptsLeft === null ? ' (sem limite)' : ` · ${o.attemptsLeft} restantes`}</dd></div>
    <div><dt>Tempo</dt><dd>${o.exam.timeLimitMinutes ? `${o.exam.timeLimitMinutes} min` : 'sem limite'}</dd></div>
    ${o.bestGrade !== null ? html`<div><dt>Melhor nota</dt><dd>${String(o.bestGrade).replace('.', ',')}</dd></div>` : ''}</dl>
  ${o.canStart ? html`<button class="btn btn-primary" type="button" data-action="start-exam" data-course-slug="${d.slug}">${o.attemptsUsed > 0 ? 'Fazer nova tentativa' : 'Iniciar avaliação'}</button><div data-form-error-slot>${formError}</div>` : alert('info', EXAM_REASONS[o.reason as string] ?? 'A avaliação não está disponível no momento.')}
  ${o.attempts.length ? html`<h2>Histórico</h2><ul class="history">${o.attempts.map((t: any) => html`<li>Tentativa ${t.number}: ${t.status === 'SUBMITTED' ? html`nota ${String(t.grade).replace('.', ',')} · ${t.passed ? 'aprovado' : 'reprovado'}` : label({ IN_PROGRESS: 'em andamento', EXPIRED: 'tempo esgotado' }, t.status)} <span class="muted small">${dateTimeBR(t.submittedAt ?? t.startedAt)}</span></li>`)}</ul>` : ''}</div>`;
}

export function certificates(d: { certificates: any[]; courses: any[] }): Html {
  const have = new Set(d.certificates.map((c) => c.courseId));
  const pending = d.courses.filter((c) => !have.has(c.courseId));
  return html`<div class="container section"><h1>Certificados</h1>
  ${d.certificates.length === 0 ? '' : html`<ul class="cert-list">${d.certificates.map((c) => html`<li class="card cert"><div class="card-body"><h3>${c.courseTitle}</h3>
    <p class="muted small">${hours(c.workloadHours)} · emitido em ${dateBR(c.issuedAt)} · código <strong>${c.code}</strong></p>
    ${c.status === 'REVOKED' ? alert('warning', `Este certificado foi revogado em ${dateBR(c.revokedAt)}.`) : html`<p class="actions"><button class="btn btn-primary" type="button" data-action="download-cert" data-id="${c.id}" data-code="${c.code}">Baixar PDF</button> <a class="btn btn-secondary" href="/validar/${enc(c.code)}">Página de validação</a></p>`}</div></li>`)}</ul>`}
  ${pending.length === 0 && d.certificates.length === 0 ? empty('Nenhum certificado ainda', 'Conclua um curso e passe na avaliação para emitir o seu.', html`<a class="btn btn-primary" href="/painel">Meus cursos</a>`) : ''}
  ${pending.length ? html`<h2>Emitir certificado</h2><p class="muted">O certificado só é emitido quando todas as condições são cumpridas: pagamento confirmado, matrícula válida, 80% das aulas obrigatórias, avaliação feita e nota 7,0 ou mais. O servidor confere tudo.</p>
    <ul class="cert-list">${pending.map((c) => html`<li class="card cert"><div class="card-body"><h3>${c.course.title}</h3><p class="muted small">Progresso: ${c.progress.percent}%</p><button class="btn btn-secondary" type="button" data-action="issue-cert" data-course-id="${c.courseId}">Emitir certificado</button><div data-form-error-slot>${formError}</div></div></li>`)}</ul>` : ''}</div>`;
}

export function orders(d: { orders: any[] }): Html {
  return html`<div class="container section"><h1>Minhas compras</h1>
  ${d.orders.length === 0 ? empty('Nenhuma compra ainda', 'Seus pedidos aparecem aqui.', html`<a class="btn btn-primary" href="/cursos">Ver cursos</a>`) : html`<ul class="order-list">${d.orders.map((o) => html`<li class="card"><div class="card-body"><h3><a href="/painel/pedidos/${enc(o.id)}">${o.items.map((i: any) => i.title).join(', ')}</a></h3>
    <p class="muted small">${dateBR(o.createdAt)} · ${o.totalCents === 0 ? 'Gratuito' : brl(o.totalCents)} · <strong>${label(ORDER_STATUS, o.status)}</strong></p></div></li>`)}</ul>`}</div>`;
}

export function order(d: { order: any }): Html {
  const o = d.order;
  const payment = (o.payments as any[]).find((p) => p.status === 'PENDING') ?? null;
  return html`<div class="container section"><p><a href="/painel/pedidos">&larr; Minhas compras</a></p><h1>Pedido</h1>
  <p><strong>${label(ORDER_STATUS, o.status)}</strong> · ${o.totalCents === 0 ? 'Gratuito' : brl(o.totalCents)} · criado em ${dateBR(o.createdAt)}</p>
  <ul>${o.items.map((i: any) => html`<li>${i.title} — ${i.unitPriceCents === 0 ? 'Gratuito' : brl(i.unitPriceCents)}</li>`)}</ul>
  ${o.status === 'PAID' ? html`${alert('success', 'Pagamento confirmado. Seu acesso está liberado.')}<p><a class="btn btn-primary" href="/painel">Ir para meus cursos</a></p>` : ''}
  ${o.status === 'PENDING' ? html`<p class="muted small">Este pedido vale até ${dateTimeBR(o.expiresAt)}.</p>
    ${payment && payment.instructions?.pixCopyPaste ? html`<h2>Pague com PIX</h2><p>Valor: <strong>${brl(payment.amountCents)}</strong>. Copie o código abaixo e use a opção PIX Copia e Cola no app do seu banco.</p>
      <textarea class="pix-code" readonly rows="4" aria-label="Código PIX Copia e Cola" data-pix>${payment.instructions.pixCopyPaste}</textarea>
      <p class="actions"><button class="btn btn-primary" type="button" data-action="copy-pix">Copiar código</button> <button class="btn btn-secondary" type="button" data-action="reload">Já paguei, atualizar</button></p>
      <p class="muted small">A confirmação chega do banco automaticamente; pode levar alguns instantes.</p>` : html`<button class="btn btn-primary" type="button" data-action="pay-pix" data-order-id="${o.id}">Gerar PIX</button>`}
    <p><button class="btn btn-secondary" type="button" data-action="cancel-order" data-order-id="${o.id}">Cancelar pedido</button></p><div data-form-error-slot>${formError}</div>` : ''}
  ${['CANCELLED', 'EXPIRED', 'REFUNDED'].includes(o.status) ? alert('info', `Pedido ${label(ORDER_STATUS, o.status).toLowerCase()}. Para comprar de novo, volte ao catálogo.`) : ''}
  ${(o.payments as any[]).length ? html`<h2>Pagamentos</h2><ul class="history">${(o.payments as any[]).map((p) => html`<li>${p.method} · ${brl(p.amountCents)} · ${label(PAYMENT_STATUS, p.status)} <span class="muted small">${dateTimeBR(p.createdAt)}</span></li>`)}</ul>` : ''}</div>`;
}

export function profile(d: { me: any }): Html {
  const m = d.me;
  return html`<div class="container narrow section"><h1>Meu perfil</h1>
  <dl class="facts"><div><dt>E-mail</dt><dd>${m.email}${m.emailVerified ? '' : ' (não confirmado)'}</dd></div><div><dt>CPF</dt><dd>${m.cpfMasked ?? '—'}</dd></div><div><dt>Conta criada em</dt><dd>${dateBR(m.createdAt)}</dd></div></dl>
  <h2>Dados pessoais</h2>
  <form data-form="profile" novalidate>${field({ name: 'name', label: 'Nome', autocomplete: 'name', required: true, value: m.name, maxlength: 120 })}${field({ name: 'phone', label: 'Telefone com DDD', type: 'tel', autocomplete: 'tel', value: m.phone ?? '', inputmode: 'tel' })}${formError}<button class="btn btn-primary" type="submit">Salvar</button></form>
  <h2>Trocar senha</h2>
  <form data-form="change-password" novalidate>${field({ name: 'currentPassword', label: 'Senha atual', type: 'password', autocomplete: 'current-password', required: true })}${field({ name: 'newPassword', label: 'Nova senha', type: 'password', autocomplete: 'new-password', required: true, minlength: 10 })}${formError}<button class="btn btn-primary" type="submit">Trocar senha</button></form>
  <h2>Sessões</h2><p class="muted">Sai de todos os dispositivos, inclusive deste.</p><button class="btn btn-secondary" type="button" data-action="logout-all">Sair de todos os dispositivos</button></div>`;
}

// ---------------------------------------------------------------------------
// Suporte ao aluno
// ---------------------------------------------------------------------------
const CATEGORY_OPTIONS = Object.entries(SUPPORT_CATEGORY).map(([value, text]) => ({ value, text }));
const THREAD_LABEL = { student: 'Você', staff: 'Equipe ZinidTech' };

export function supportList(d: { items: any[]; meta: any }): Html {
  return html`<div class="container section"><h1>Suporte</h1>
  <p class="lead">Fale com a equipe da ZinidTech Academy. Você acompanha as respostas nesta página.</p>
  ${alert('info', 'Ainda não enviamos aviso por e-mail quando a equipe responde: volte a esta página para ver o andamento. Não escreva senhas, dados de cartão nem documentos na mensagem.')}
  <h2>Novo pedido</h2>
  <form class="form" data-form="support-open" novalidate>
    ${selectField({ name: 'category', label: 'Assunto', required: true, options: CATEGORY_OPTIONS, blank: 'Escolha o assunto', hint: 'Para pedidos sobre seus dados pessoais (acesso, correção, exclusão), escolha "Dados pessoais (LGPD)".' })}
    ${field({ name: 'subject', label: 'Resumo do pedido', required: true, maxlength: 120, hint: 'De 3 a 120 caracteres.' })}
    ${textareaField({ name: 'message', label: 'Mensagem', required: true, rows: 6, maxlength: 4000, hint: 'Conte o que aconteceu. Se for sobre um pagamento, informe o número ou a data do pedido.' })}
    ${formError}<button class="btn btn-primary" type="submit">Enviar pedido</button></form>
  <h2>Meus pedidos</h2>
  ${d.items.length === 0 ? empty('Nenhum pedido ainda', 'Quando você enviar um pedido, ele aparece aqui.') : html`<ul class="admin-list">${d.items.map((t) => html`<li class="card"><div class="card-body"><h3><a href="/painel/suporte/${enc(t.id)}">${t.subject}</a></h3>
    <p class="muted small">${label(SUPPORT_CATEGORY, t.category)} · última mensagem em ${dateTimeBR(t.lastMessageAt)}</p><p>${statusBadge(SUPPORT_STATUS, t.status, GOOD)}</p></div></li>`)}</ul>`}</div>`;
}

export function thread(messages: any[], staffLabel: string, studentLabel: string): Html {
  return html`<ol class="support-thread">${messages.map((m) => html`<li class="support-msg ${m.fromStaff ? 'from-staff' : 'from-student'}"><p class="muted small"><strong>${m.fromStaff ? staffLabel : studentLabel}</strong> · ${dateTimeBR(m.createdAt)}</p><p class="message-text">${m.body}</p></li>`)}</ol>`;
}

export function supportTicket(d: { ticket: any }): Html {
  const t = d.ticket;
  return html`<div class="container section"><p><a href="/painel/suporte">&larr; Suporte</a></p>
  <h1>${t.subject}</h1>
  <p class="muted">${label(SUPPORT_CATEGORY, t.category)} · aberto em ${dateTimeBR(t.createdAt)} · ${statusBadge(SUPPORT_STATUS, t.status, GOOD)}</p>
  ${thread(t.messages, THREAD_LABEL.staff, THREAD_LABEL.student)}
  ${t.status === 'CLOSED'
    ? alert('info', 'Este pedido foi encerrado. Se precisar de mais alguma coisa, abra um novo pedido.')
    : html`<h2>Responder</h2><form class="form" data-form="support-reply" data-id="${t.id}" novalidate>
      ${textareaField({ name: 'message', label: 'Sua mensagem', required: true, rows: 5, maxlength: 4000 })}
      ${formError}<button class="btn btn-primary" type="submit">Enviar mensagem</button></form>`}</div>`;
}
