import {
  ACCESS_LABEL, brl, CERT_STATUS, COURSE_STATUS, dateBR, dateTimeBR, ENROLLMENT_STATUS, label, LESSON_TYPES, LEVELS, ORDER_STATUS,
  PUBLISH_STATUS, reaisInput, ROLE_LABEL, SOURCE_LABEL, SUPPORT_CATEGORY, SUPPORT_STATUS, toLocalInput, USER_STATUS,
} from './format.ts';
import { html, type Html } from './html.ts';
import { enc } from './router.ts';
import { actionButton, adminLayout, badge, checkboxField, filterForm, GOOD, listPager, selectField, statusBadge, table, textareaField } from './admin-ui.ts';
import { alert, empty, field, formError } from './ui.ts';
import { thread } from './views-student.ts';

type Q = Record<string, string>;
const ids = (xs: { id: string }[]): string => xs.map((x) => x.id).join(',');
const slot = html`<div data-form-error-slot>${formError}</div>`;
const opts = (xs: { id: string; name: string }[]) => xs.map((x) => ({ value: x.id, text: x.name }));
const optsOf = (map: Record<string, string>) => Object.entries(map).map(([value, text]) => ({ value, text }));

// ---------------------------------------------------------------------------
// Painel e relatórios
// ---------------------------------------------------------------------------
const card = (title: string, big: string, lines: (string | Html)[], href?: string): Html =>
  html`<section class="stat"><h2>${title}</h2><p class="stat-big">${big}</p>${lines.map((l) => html`<p class="muted small">${l}</p>`)}${href ? html`<p class="small"><a href="${href}">Ver detalhes</a></p>` : ''}</section>`;

export function topCoursesTable(rows: any[]): Html {
  if (rows.length === 0) return html`<p class="muted">Nenhuma venda paga no período.</p>`;
  return table(['Curso', 'Vendas', 'Faturamento'], rows.map((c) => [html`<a href="/cursos/${enc(c.slug)}">${c.title}</a>`, html`${c.sales}`, html`${brl(c.revenueCents)}`]), 'Cursos mais vendidos');
}

export function dashboard(d: { dashboard: any }): Html {
  const x = d.dashboard;
  return adminLayout(
    'dashboard',
    'Painel',
    html`<div class="stats">
    ${card('Alunos', String(x.students.total), [`${x.students.active} ativos`, `${x.students.newLast30Days} novos nos últimos 30 dias`], '/admin/alunos')}
    ${card('Cursos', String(x.courses.total), [`${x.courses.published} publicados · ${x.courses.draft} em rascunho · ${x.courses.archived} arquivados`], '/admin/cursos')}
    ${card('Matrículas', String(x.enrollments.total), [`${x.enrollments.active} com acesso agora`, `${x.enrollments.newLast30Days} nos últimos 30 dias`], '/admin/matriculas')}
    ${card('Faturamento', brl(x.sales.revenueCents), [`${x.sales.paidOrders} vendas pagas`, `Reembolsado: ${brl(x.sales.refundedCents)} (${x.sales.refundedOrders})`], '/admin/relatorios')}
    ${card('Vendas em 30 dias', String(x.sales.last30DaysOrders), [brl(x.sales.last30DaysCents)], '/admin/relatorios')}
    ${card('Pagamentos pendentes', String(x.pendingPayments.orders), [`${brl(x.pendingPayments.cents)} aguardando, dentro do prazo`], '/admin/pedidos?status=PENDING')}
    ${card('Certificados', String(x.certificates.issued), [`${x.certificates.revoked} revogados`], '/admin/certificados')}
    ${card('Suporte', String(x.supportTickets.open), ['Pedidos aguardando a equipe'], '/admin/suporte?status=OPEN')}
  </div>
  <h2>Cursos mais vendidos</h2>${topCoursesTable(x.topCourses)}
  <p class="muted small">Venda é um pedido pago com valor maior que zero; matrícula gratuita não conta como venda. Faturamento soma os pedidos pagos; pedido reembolsado sai do faturamento. Pendente é pedido ainda dentro do prazo de pagamento. Atualizado em ${dateTimeBR(x.generatedAt)}.</p>`,
  );
}

const monthLabel = (p: string): string => (/^\d{4}-\d{2}$/.test(p) ? `${p.slice(5)}/${p.slice(0, 4)}` : dateBR(`${p}T12:00:00Z`));

export function report(d: { report: any | null; query: Q; error?: string | null }): Html {
  if (d.report === null) {
    const q = d.query;
    return adminLayout('reports', 'Relatório de vendas', html`${alert('error', d.error ?? 'Período inválido.')}${filterForm('/admin/relatorios', html`<div class="field"><label for="f-from">De</label><input id="f-from" type="date" name="from" value="${q.from ?? ''}"></div>
      <div class="field"><label for="f-to">Até (inclusive)</label><input id="f-to" type="date" name="to" value="${q.to ?? ''}"></div>
      ${selectField({ name: 'groupBy', label: 'Agrupar por', value: q.groupBy ?? 'day', options: [{ value: 'day', text: 'Dia' }, { value: 'month', text: 'Mês' }] })}`)}`);
  }
  const r = d.report;
  const groupBy = r.group as string;
  return adminLayout(
    'reports',
    'Relatório de vendas',
    html`${filterForm(
      '/admin/relatorios',
      html`<div class="field"><label for="f-from">De</label><input id="f-from" type="date" name="from" value="${r.from}"></div>
      <div class="field"><label for="f-to">Até (inclusive)</label><input id="f-to" type="date" name="to" value="${r.to}"></div>
      ${selectField({ name: 'groupBy', label: 'Agrupar por', value: groupBy, options: [{ value: 'day', text: 'Dia' }, { value: 'month', text: 'Mês' }] })}`,
    )}
    <p class="muted small">Datas no horário de Brasília. O banco não registra a data do reembolso: um pedido reembolsado aparece no dia do pagamento original.</p>
    ${r.rows.length === 0 ? empty('Sem vendas no período', 'Nenhum pedido pago ou reembolsado entre as datas escolhidas.') : table(
      [groupBy === 'month' ? 'Mês' : 'Dia', 'Vendas pagas', 'Faturamento', 'Reembolsos', 'Valor reembolsado'],
      [
        ...r.rows.map((x: any) => [html`${monthLabel(x.period)}`, html`${x.paidOrders}`, html`${brl(x.revenueCents)}`, html`${x.refundedOrders}`, html`${brl(x.refundedCents)}`]),
        [html`<strong>Total</strong>`, html`<strong>${r.totals.paidOrders}</strong>`, html`<strong>${brl(r.totals.revenueCents)}</strong>`, html`<strong>${r.totals.refundedOrders}</strong>`, html`<strong>${brl(r.totals.refundedCents)}</strong>`],
      ],
      'Vendas por período',
    )}
    <p class="actions">${actionButton('Baixar CSV', 'export-sales-csv', { from: r.from, to: r.to, group: groupBy }, { kind: 'primary' })}</p>${slot}
    <h2>Cursos mais vendidos no período</h2>${topCoursesTable(r.topCourses)}`,
  );
}

export function audit(d: { items: any[]; meta: any; query: Q }): Html {
  return adminLayout(
    'audit',
    'Auditoria',
    html`${filterForm('/admin/auditoria', html`<div class="field"><label for="f-action">Ação</label><input id="f-action" name="action" value="${d.query.action ?? ''}" placeholder="catalog.course_published"></div>
      <div class="field"><label for="f-entityType">Tipo</label><input id="f-entityType" name="entityType" value="${d.query.entityType ?? ''}" placeholder="course"></div>
      <div class="field"><label for="f-actorUserId">Quem agiu (ID)</label><input id="f-actorUserId" name="actorUserId" value="${d.query.actorUserId ?? ''}"></div>`)}
    <p class="muted small">Somente leitura. Os registros não guardam senha, token, CPF nem texto de mensagens.</p>
    ${d.items.length === 0 ? empty('Nenhum registro', 'Nada encontrado com esses filtros.') : table(
      ['Quando', 'Ação', 'Entidade', 'Quem', 'Detalhes'],
      d.items.map((a) => [html`${dateTimeBR(a.createdAt)}`, html`<code>${a.action}</code>`, html`${a.entityType}${a.entityId ? html`<br><span class="muted small">${a.entityId}</span>` : ''}`, html`<span class="small">${a.actorUserId ?? 'sistema'}</span>`, html`<span class="small">${Object.entries(a.metadata ?? {}).map(([k, v]) => `${k}: ${String(v)}`).join(' · ')}</span>`]),
      'Registros de auditoria',
    )}${listPager(d.meta, '/admin/auditoria', d.query)}`,
  );
}

// ---------------------------------------------------------------------------
// Educacional: cursos
// ---------------------------------------------------------------------------
export function courses(d: { items: any[]; meta: any; query: Q; categories: any[] }): Html {
  return adminLayout(
    'courses',
    'Cursos',
    html`${filterForm('/admin/cursos', html`<div class="field"><label for="f-q">Busca</label><input id="f-q" name="q" value="${d.query.q ?? ''}"></div>
      ${selectField({ name: 'status', label: 'Situação', value: d.query.status ?? '', blank: 'Todas', options: optsOf(COURSE_STATUS) })}
      ${selectField({ name: 'categoryId', label: 'Categoria', value: d.query.categoryId ?? '', blank: 'Todas', options: opts(d.categories) })}`)}
    ${d.items.length === 0 ? empty('Nenhum curso', 'Cadastre o primeiro curso.', html`<a class="btn btn-primary" href="/admin/cursos/novo">Novo curso</a>`) : table(
      ['Curso', 'Situação', 'Preço', 'Aulas', 'Categoria'],
      d.items.map((c) => [html`<a href="/admin/cursos/${enc(c.id)}">${c.title}</a>`, statusBadge(COURSE_STATUS, c.status, GOOD), html`${c.effectivePrice.amountCents === 0 ? 'Gratuito' : brl(c.effectivePrice.amountCents)}`, html`${c.lessonCount}`, html`${c.category?.name ?? '—'}`]),
      'Cursos',
    )}${listPager(d.meta, '/admin/cursos', d.query)}`,
    html`<a class="btn btn-primary" href="/admin/cursos/novo">Novo curso</a>`,
  );
}

function courseFields(c: any | null, categories: any[], instructors: any[]): Html {
  const promo = c?.promo ?? null;
  return html`${field({ name: 'title', label: 'Título', required: true, value: c?.title ?? '', maxlength: 150 })}
  ${field({ name: 'shortDescription', label: 'Resumo', required: true, value: c?.shortDescription ?? '', maxlength: 300, hint: 'Aparece nos cartões do catálogo (10 a 300 caracteres).' })}
  ${textareaField({ name: 'description', label: 'Descrição completa', value: c?.description ?? '', rows: 6, maxlength: 20000 })}
  ${selectField({ name: 'categoryId', label: 'Categoria', required: true, value: c?.category?.id ?? '', options: opts(categories), blank: 'Escolha…' })}
  ${selectField({ name: 'instructorId', label: 'Instrutor', value: c?.instructor?.id ?? '', options: opts(instructors), blank: 'Sem instrutor' })}
  ${selectField({ name: 'level', label: 'Nível', required: true, value: c?.level ?? 'BEGINNER', options: optsOf(LEVELS) })}
  ${field({ name: 'workloadHours', label: 'Carga horária (horas)', required: true, type: 'number', inputmode: 'numeric', value: c ? String(c.workloadHours) : '' })}
  ${field({ name: 'price', label: 'Preço (R$)', required: true, inputmode: 'decimal', value: c ? reaisInput(c.priceCents) : '', hint: 'Ex.: 196,99. Use 0 para curso gratuito. O valor de pedidos já feitos não muda.' })}
  <fieldset class="fieldset"><legend>Promoção (opcional)</legend>
    ${field({ name: 'promoPrice', label: 'Preço promocional (R$)', inputmode: 'decimal', value: promo ? reaisInput(promo.priceCents) : '', hint: 'Deixe em branco para não ter promoção.' })}
    <div class="field"><label for="f-promoStart">Início</label><input id="f-promoStart" type="datetime-local" name="promoStart" value="${toLocalInput(promo?.startsAt)}"><p class="field-error" data-error-for="promoStart" role="alert"></p></div>
    <div class="field"><label for="f-promoEnd">Fim</label><input id="f-promoEnd" type="datetime-local" name="promoEnd" value="${toLocalInput(promo?.endsAt)}"><p class="field-error" data-error-for="promoEnd" role="alert"></p></div>
    <p class="muted small">Horário de Brasília.</p></fieldset>
  ${selectField({ name: 'accessType', label: 'Acesso', required: true, value: c?.access?.type ?? 'LIFETIME', options: optsOf(ACCESS_LABEL) })}
  ${field({ name: 'accessDays', label: 'Dias de acesso (se temporário)', type: 'number', inputmode: 'numeric', value: c?.access?.days ? String(c.access.days) : '', hint: 'De 1 a 3650. Ignorado quando o acesso é vitalício.' })}
  ${field({ name: 'thumbnailUrl', label: 'Imagem de capa (URL https)', type: 'url', value: c?.thumbnailUrl ?? '', hint: 'Não há envio de arquivos nesta versão: informe o endereço de uma imagem.' })}`;
}

export function courseNew(d: { categories: any[]; instructors: any[] }): Html {
  return adminLayout(
    'courses',
    'Novo curso',
    html`<p><a href="/admin/cursos">&larr; Cursos</a></p>
    <form class="form" data-form="admin-course-create" novalidate>${courseFields(null, d.categories, d.instructors)}${formError}<button class="btn btn-primary" type="submit">Criar curso</button><p class="muted small">O curso nasce como rascunho. Adicione módulos e aulas e depois publique.</p></form>`,
  );
}

function lessonRow(l: any, siblings: any[], courseId: string, moduleId: string): Html {
  const i = siblings.findIndex((x) => x.id === l.id);
  return html`<li class="admin-lesson"><a href="/admin/aulas/${enc(l.id)}?curso=${enc(courseId)}">${l.title}</a>
    ${statusBadge(PUBLISH_STATUS, l.status, GOOD)} <span class="muted small">${label(LESSON_TYPES, l.type)}${l.isRequired ? '' : ' · opcional'}${l.isFreePreview ? ' · prévia grátis' : ''}</span>
    <span class="row-actions">${i > 0 ? actionButton('Subir', 'move-lesson', { moduleId, id: l.id, dir: '-1', ids: ids(siblings) }) : ''}${i < siblings.length - 1 ? actionButton('Descer', 'move-lesson', { moduleId, id: l.id, dir: '1', ids: ids(siblings) }) : ''}</span></li>`;
}

export function courseEdit(d: { course: any; categories: any[]; instructors: any[]; exam: any | null }): Html {
  const c = d.course;
  const mods = c.modules as any[];
  return adminLayout(
    'courses',
    c.title,
    html`<p><a href="/admin/cursos">&larr; Cursos</a> · ${statusBadge(COURSE_STATUS, c.status, GOOD)} · <a href="/cursos/${enc(c.slug)}">Ver na vitrine</a> <span class="muted small">(só aparece publicado)</span></p>
    <div class="actions">
      ${c.status === 'DRAFT' ? actionButton('Publicar curso', 'course-publish', { id: c.id }, { kind: 'primary' }) : ''}
      ${c.status === 'PUBLISHED' ? actionButton('Arquivar curso', 'course-archive', { id: c.id }, { confirm: 'Arquivar tira o curso da vitrine; quem já comprou mantém o acesso.' }) : ''}
      ${c.status === 'ARCHIVED' ? html`${actionButton('Republicar', 'course-publish', { id: c.id }, { kind: 'primary' })} ${actionButton('Voltar para rascunho', 'course-unarchive', { id: c.id })}` : ''}
    </div>${slot}
    <h2>Dados do curso</h2>
    <form class="form" data-form="admin-course-save" data-id="${c.id}" novalidate>${courseFields(c, d.categories, d.instructors)}${formError}<button class="btn btn-primary" type="submit">Salvar dados</button><p class="muted small">Endereço do curso: <code>${c.slug}</code> (não muda depois de criado).</p></form>
    <h2>Conteúdo</h2>
    ${mods.length === 0 ? html`<p class="muted">Ainda não há módulos. Crie o primeiro abaixo.</p>` : mods.map((m, mi) => html`<section class="module-block"><h3>${m.title}</h3>
      ${m.description ? html`<p class="muted">${m.description}</p>` : ''}
      <p class="row-actions">${mi > 0 ? actionButton('Subir módulo', 'move-module', { courseId: c.id, id: m.id, dir: '-1', ids: ids(mods) }) : ''}${mi < mods.length - 1 ? actionButton('Descer módulo', 'move-module', { courseId: c.id, id: m.id, dir: '1', ids: ids(mods) }) : ''}
      ${actionButton('Apagar módulo', 'delete-module', { id: m.id }, { kind: 'danger', confirm: 'Apaga o módulo e todas as suas aulas.' })}</p>
      <ol class="admin-lessons">${m.lessons.map((l: any) => lessonRow(l, m.lessons, c.id, m.id))}</ol>
      <form class="form inline-form" data-form="admin-lesson-add" data-module-id="${m.id}" data-course-id="${c.id}" novalidate>
        ${field({ name: 'title', label: 'Nova aula neste módulo', required: true, maxlength: 150 })}
        ${selectField({ name: 'type', label: 'Tipo', value: 'TEXT', options: optsOf(LESSON_TYPES) })}
        ${formError}<button class="btn btn-secondary btn-small" type="submit">Adicionar aula (rascunho)</button></form></section>`)}
    <form class="form inline-form" data-form="admin-module-add" data-course-id="${c.id}" novalidate>${field({ name: 'title', label: 'Novo módulo', required: true, maxlength: 150 })}${formError}<button class="btn btn-secondary btn-small" type="submit">Adicionar módulo</button></form>
    <h2>Avaliação final</h2>
    <p>${d.exam ? html`${statusBadge(PUBLISH_STATUS, d.exam.status, GOOD)} ${d.exam.questions.length} questões · nota mínima ${String(d.exam.passingGrade).replace('.', ',')}` : 'Este curso ainda não tem avaliação.'} <a class="btn btn-secondary btn-small" href="/admin/cursos/${enc(c.id)}/avaliacao">${d.exam ? 'Editar avaliação' : 'Criar avaliação'}</a></p>`,
  );
}

export function lessonEdit(d: { lesson: any; courseId: string | null }): Html {
  const l = d.lesson;
  const back = d.courseId ? `/admin/cursos/${enc(d.courseId)}` : '/admin/cursos';
  return adminLayout(
    'courses',
    `Aula: ${l.title}`,
    html`<p><a href="${back}">&larr; Voltar ao curso</a> · ${statusBadge(PUBLISH_STATUS, l.status, GOOD)}</p>
    <form class="form" data-form="admin-lesson-save" data-id="${l.id}" novalidate>
      ${field({ name: 'title', label: 'Título', required: true, value: l.title, maxlength: 150 })}
      ${textareaField({ name: 'description', label: 'Descrição curta', value: l.description ?? '', rows: 2, maxlength: 2000 })}
      ${selectField({ name: 'type', label: 'Tipo', required: true, value: l.type, options: optsOf(LESSON_TYPES) })}
      ${field({ name: 'videoRef', label: 'Referência do vídeo (aulas de vídeo)', value: l.videoRef ?? '', hint: 'Identificador privado no provedor de vídeo, nunca um link público. O provedor de vídeo ainda não foi definido: alunos não conseguem assistir nesta versão.' })}
      ${textareaField({ name: 'content', label: 'Conteúdo em texto', value: l.content ?? '', rows: 10, maxlength: 100000, hint: 'Uma linha em branco separa parágrafos. Obrigatório para publicar uma aula de texto.' })}
      ${field({ name: 'durationSeconds', label: 'Duração (segundos)', type: 'number', inputmode: 'numeric', value: l.durationSeconds ? String(l.durationSeconds) : '' })}
      ${checkboxField({ name: 'isRequired', label: 'Aula obrigatória (conta para a liberação da prova e do certificado)', checked: l.isRequired })}
      ${checkboxField({ name: 'isFreePreview', label: 'Prévia gratuita', checked: l.isFreePreview })}
      ${selectField({ name: 'status', label: 'Situação', required: true, value: l.status, options: optsOf(PUBLISH_STATUS), hint: 'Só aulas publicadas aparecem para os alunos.' })}
      ${formError}<button class="btn btn-primary" type="submit">Salvar aula</button></form>
    ${l.type === 'FILE' ? html`<h2>Anexos</h2>${l.attachments.length === 0 ? html`<p class="muted">Nenhum anexo registrado.</p>` : html`<ul>${l.attachments.map((a: any) => html`<li>${a.name} <span class="muted small">${a.mimeType} · ${a.sizeBytes} bytes</span> ${actionButton('Remover', 'delete-attachment', { id: a.id, lessonId: l.id }, { kind: 'danger', confirm: 'Remove o registro do anexo.' })}</li>`)}</ul>`}
      ${alert('info', 'Ainda não há envio de arquivos nem armazenamento definido: o anexo registra apenas o nome e a chave do arquivo, e o aluno não consegue baixá-lo nesta versão.')}
      <form class="form" data-form="admin-attachment-add" data-id="${l.id}" novalidate>${field({ name: 'name', label: 'Nome exibido', required: true })}${field({ name: 'storageKey', label: 'Chave no armazenamento', required: true })}${field({ name: 'mimeType', label: 'Tipo (ex.: application/pdf)', required: true, value: 'application/pdf' })}${field({ name: 'sizeBytes', label: 'Tamanho (bytes)', required: true, type: 'number', inputmode: 'numeric' })}${formError}<button class="btn btn-secondary" type="submit">Registrar anexo</button></form>` : ''}
    <h2>Apagar aula</h2><p class="muted small">Não é possível apagar aula com progresso de alunos (despublique) nem a última aula publicada de um curso publicado.</p>
    <p>${actionButton('Apagar aula', 'delete-lesson', { id: l.id, courseId: d.courseId ?? '' }, { kind: 'danger', confirm: 'Apaga a aula definitivamente.' })}</p>${slot}`,
  );
}

function questionBlock(q: any, exam: any): Html {
  const locked = exam.contentLocked as boolean;
  return html`<li class="admin-question"><p><strong>${q.position}.</strong> ${q.statement} <span class="muted small">(peso ${q.weight})</span></p>
    <ul class="options">${q.options.map((o: any) => html`<li>${o.isCorrect ? html`<strong>✓ ${o.text}</strong> <span class="muted small">(correta)</span>` : o.text}</li>`)}</ul>
    ${locked ? html`<p class="muted small">Questões travadas: já existem tentativas.</p>` : html`<details><summary>Editar questão</summary>${questionForm(q, exam.id)}</details> ${actionButton('Apagar questão', 'delete-question', { id: q.id }, { kind: 'danger', confirm: 'Apaga a questão.' })}`}</li>`;
}

function questionForm(q: any | null, examId: string): Html {
  const n = 4;
  const options = (q?.options ?? []) as any[];
  const correct = Math.max(0, options.findIndex((o) => o.isCorrect));
  return html`<form class="form" data-form="admin-question-save" data-exam-id="${examId}" data-question-id="${q?.id ?? ''}" novalidate>
    ${textareaField({ name: 'statement', label: 'Enunciado', required: true, value: q?.statement ?? '', rows: 3, maxlength: 2000 })}
    ${Array.from({ length: Math.max(n, options.length) }, (_, i) => html`<div class="field option-row"><label for="f-opt${i}-${q?.id ?? 'new'}">Alternativa ${i + 1}${i < 2 ? ' *' : ''}</label>
      <input id="f-opt${i}-${q?.id ?? 'new'}" name="opt${i}" value="${options[i]?.text ?? ''}" maxlength="500"> <label class="inline"><input type="radio" name="correct" value="${i}" ${i === correct ? 'checked' : ''}> correta</label></div>`)}
    <p class="field-error" data-error-for="options" role="alert"></p>
    ${field({ name: 'weight', label: 'Peso', value: q ? String(q.weight) : '1', inputmode: 'decimal' })}
    ${formError}<button class="btn btn-secondary btn-small" type="submit">${q ? 'Salvar questão' : 'Adicionar questão'}</button></form>`;
}

export function examEdit(d: { course: any; exam: any | null }): Html {
  const c = d.course;
  const e = d.exam;
  const back = html`<p><a href="/admin/cursos/${enc(c.id)}">&larr; ${c.title}</a></p>`;
  if (!e) {
    return adminLayout('courses', 'Avaliação final', html`${back}<p>Este curso ainda não tem avaliação.</p>
      <form class="form" data-form="admin-exam-create" data-course-id="${c.id}" novalidate>${examFields(null)}${formError}<button class="btn btn-primary" type="submit">Criar avaliação</button></form>`);
  }
  return adminLayout(
    'courses',
    'Avaliação final',
    html`${back}<p>${statusBadge(PUBLISH_STATUS, e.status, GOOD)} ${e.attemptCount} tentativas feitas</p>
    ${e.contentLocked ? alert('info', 'Já existem tentativas: nota mínima, tempo limite e questões não podem mais mudar.') : ''}
    <div class="actions">${e.status === 'DRAFT' ? actionButton('Publicar avaliação', 'exam-publish', { id: e.id, courseId: c.id }, { kind: 'primary' }) : actionButton('Voltar para rascunho', 'exam-unpublish', { id: e.id, courseId: c.id })}</div>${slot}
    ${e.status === 'DRAFT' && e.publishProblems.length ? alert('warning', html`Para publicar: ${e.publishProblems.join(' ')}`) : ''}
    <h2>Configuração</h2>
    <form class="form" data-form="admin-exam-save" data-id="${e.id}" novalidate>${examFields(e)}${formError}<button class="btn btn-primary" type="submit">Salvar</button></form>
    <h2>Questões (${e.questions.length})</h2>
    ${e.questions.length === 0 ? html`<p class="muted">Nenhuma questão ainda.</p>` : html`<ol class="admin-questions">${e.questions.map((q: any) => questionBlock(q, e))}</ol>`}
    ${e.contentLocked ? '' : html`<h3>Nova questão</h3>${questionForm(null, e.id)}`}`,
  );
}

function examFields(e: any | null): Html {
  return html`${field({ name: 'title', label: 'Título', required: true, value: e?.title ?? 'Avaliação final', maxlength: 150 })}
  ${textareaField({ name: 'description', label: 'Instruções para o aluno', value: e?.description ?? '', rows: 3 })}
  ${field({ name: 'passingGrade', label: 'Nota mínima (0 a 10)', value: e ? String(e.passingGrade).replace('.', ',') : '7', inputmode: 'decimal' })}
  ${field({ name: 'maxAttempts', label: 'Máximo de tentativas', type: 'number', inputmode: 'numeric', value: e ? (e.maxAttempts === null ? '' : String(e.maxAttempts)) : '3', hint: 'Em branco = ilimitado.' })}
  ${field({ name: 'timeLimitMinutes', label: 'Tempo limite (minutos)', type: 'number', inputmode: 'numeric', value: e?.timeLimitMinutes ? String(e.timeLimitMinutes) : '', hint: 'Em branco = sem limite.' })}`;
}

// ---------------------------------------------------------------------------
// Educacional: categorias, instrutores
// ---------------------------------------------------------------------------
export function categories(d: { items: any[] }): Html {
  return adminLayout(
    'categories',
    'Categorias',
    html`<p class="muted small">Categoria inativa some do filtro da vitrine; os cursos dela continuam existindo.</p>
    ${d.items.map((c) => html`<details class="admin-item"><summary>${c.name} ${c.isActive ? '' : badge('Inativa', 'warn')} <span class="muted small">/${c.slug}</span></summary>
      <form class="form" data-form="admin-category-save" data-id="${c.id}" novalidate>${field({ name: 'name', label: 'Nome', required: true, value: c.name })}${textareaField({ name: 'description', label: 'Descrição', value: c.description ?? '', rows: 2 })}${field({ name: 'sortOrder', label: 'Ordem', type: 'number', value: String(c.sortOrder) })}${checkboxField({ name: 'isActive', label: 'Ativa', checked: c.isActive })}${formError}<button class="btn btn-secondary btn-small" type="submit">Salvar</button></form></details>`)}
    <h2>Nova categoria</h2>
    <form class="form" data-form="admin-category-create" novalidate>${field({ name: 'name', label: 'Nome', required: true })}${textareaField({ name: 'description', label: 'Descrição', rows: 2 })}${field({ name: 'sortOrder', label: 'Ordem', type: 'number', value: '0' })}${formError}<button class="btn btn-primary" type="submit">Criar categoria</button></form>`,
  );
}

export function instructors(d: { items: any[] }): Html {
  return adminLayout(
    'instructors',
    'Instrutores',
    html`${d.items.map((i) => html`<details class="admin-item"><summary>${i.name}</summary>
      <form class="form" data-form="admin-instructor-save" data-id="${i.id}" novalidate>${field({ name: 'name', label: 'Nome', required: true, value: i.name })}${textareaField({ name: 'bio', label: 'Mini currículo', value: i.bio ?? '', rows: 3 })}${field({ name: 'photoUrl', label: 'Foto (URL https)', type: 'url', value: i.photoUrl ?? '' })}${formError}<button class="btn btn-secondary btn-small" type="submit">Salvar</button></form></details>`)}
    ${d.items.length === 0 ? html`<p class="muted">Nenhum instrutor cadastrado.</p>` : ''}
    <h2>Novo instrutor</h2>
    <form class="form" data-form="admin-instructor-create" novalidate>${field({ name: 'name', label: 'Nome', required: true })}${textareaField({ name: 'bio', label: 'Mini currículo', rows: 3 })}${field({ name: 'photoUrl', label: 'Foto (URL https)', type: 'url' })}${formError}<button class="btn btn-primary" type="submit">Criar instrutor</button></form>`,
  );
}

// ---------------------------------------------------------------------------
// Educacional: pedidos, matrículas, certificados, usuários
// ---------------------------------------------------------------------------
export function orders(d: { items: any[]; meta: any; query: Q }): Html {
  return adminLayout(
    'orders',
    'Pedidos',
    html`${filterForm('/admin/pedidos', html`${selectField({ name: 'status', label: 'Situação', value: d.query.status ?? '', blank: 'Todas', options: optsOf(ORDER_STATUS) })}<div class="field"><label for="f-userId">Comprador (ID)</label><input id="f-userId" name="userId" value="${d.query.userId ?? ''}"></div>`)}
    ${d.items.length === 0 ? empty('Nenhum pedido', 'Nada encontrado com esses filtros.') : table(
      ['Pedido', 'Cursos', 'Valor', 'Situação', 'Criado em'],
      d.items.map((o) => [html`<a href="/admin/pedidos/${enc(o.id)}">${o.id.slice(0, 8)}</a>`, html`${o.items.map((i: any) => i.title).join(', ')}`, html`${o.totalCents === 0 ? 'Gratuito' : brl(o.totalCents)}`, statusBadge(ORDER_STATUS, o.status, GOOD), html`${dateBR(o.createdAt)}`]),
      'Pedidos',
    )}${listPager(d.meta, '/admin/pedidos', d.query)}`,
  );
}

export function orderDetail(d: { order: any }): Html {
  const o = d.order;
  return adminLayout(
    'orders',
    `Pedido ${o.id.slice(0, 8)}`,
    html`<p><a href="/admin/pedidos">&larr; Pedidos</a> · ${statusBadge(ORDER_STATUS, o.status, GOOD)}</p>
    <dl class="facts"><div><dt>Valor</dt><dd>${o.totalCents === 0 ? 'Gratuito' : brl(o.totalCents)}</dd></div><div><dt>Criado</dt><dd>${dateTimeBR(o.createdAt)}</dd></div><div><dt>Pago em</dt><dd>${dateTimeBR(o.paidAt)}</dd></div><div><dt>Comprador</dt><dd><a href="/admin/matriculas?userId=${enc(o.userId)}">${o.userId}</a></dd></div></dl>
    <h2>Itens</h2><ul>${o.items.map((i: any) => html`<li>${i.title} — ${i.unitPriceCents === 0 ? 'Gratuito' : brl(i.unitPriceCents)}</li>`)}</ul>
    <h2>Pagamentos</h2>${o.payments.length === 0 ? html`<p class="muted">Nenhum pagamento gerado.</p>` : table(['Forma', 'Situação', 'Valor', 'Provedor', 'Pago em'], o.payments.map((p: any) => [html`${p.method}`, html`${p.status}`, html`${brl(p.amountCents)}`, html`${p.provider}`, html`${dateTimeBR(p.paidAt)}`]), 'Pagamentos do pedido')}
    ${o.status === 'PENDING' ? html`<p>${actionButton('Cancelar pedido', 'admin-order-cancel', { id: o.id }, { kind: 'danger', confirm: 'Cancela o pedido e seus pagamentos pendentes.' })}</p>${slot}` : ''}
    ${o.status === 'PAID' && o.totalCents > 0 ? html`<h2>Reembolso</h2>${alert('warning', 'Este botão registra o reembolso total no sistema (o pedido vira Reembolsado e as matrículas dele são canceladas). Ele não devolve dinheiro: devolva o valor pelo banco antes.')}
      <form class="form" data-form="admin-order-refund" data-id="${o.id}" novalidate>${field({ name: 'reason', label: 'Motivo (3 a 200 caracteres)', maxlength: 200 })}${formError}<button class="btn btn-danger" type="submit">Registrar reembolso total</button></form>` : ''}`,
  );
}

export function enrollments(d: { items: any[]; meta: any; query: Q; courses: any[] }): Html {
  return adminLayout(
    'enrollments',
    'Matrículas',
    html`${filterForm('/admin/matriculas', html`${selectField({ name: 'status', label: 'Situação', value: d.query.status ?? '', blank: 'Todas', options: optsOf(ENROLLMENT_STATUS) })}${selectField({ name: 'source', label: 'Origem', value: d.query.source ?? '', blank: 'Todas', options: optsOf(SOURCE_LABEL) })}${selectField({ name: 'courseId', label: 'Curso', value: d.query.courseId ?? '', blank: 'Todos', options: d.courses.map((c) => ({ value: c.id, text: c.title })) })}<div class="field"><label for="f-userId">Aluno (ID)</label><input id="f-userId" name="userId" value="${d.query.userId ?? ''}"></div>`)}
    ${d.items.length === 0 ? empty('Nenhuma matrícula', 'Nada encontrado com esses filtros.') : table(
      ['Curso', 'Aluno', 'Origem', 'Situação', 'Acesso até', 'Ações'],
      d.items.map((e) => [html`${e.courseTitle}`, html`<a href="/admin/matriculas?userId=${enc(e.userId)}" title="${e.userId}">${e.userId.slice(0, 8)}</a>`, html`${label(SOURCE_LABEL, e.source)}`, html`${statusBadge(ENROLLMENT_STATUS, e.status, GOOD)}${e.status === 'ACTIVE' && !e.hasAccess ? badge('Vencida pela data', 'bad') : ''}`, html`${e.expiresAt ? dateBR(e.expiresAt) : 'Vitalício'}`,
        html`${e.status === 'ACTIVE' ? actionButton('Suspender', 'enrollment-status', { id: e.id, status: 'SUSPENDED' }) : ''}${e.status === 'SUSPENDED' ? actionButton('Reativar', 'enrollment-status', { id: e.id, status: 'ACTIVE' }) : ''}${e.status === 'ACTIVE' || e.status === 'SUSPENDED' ? actionButton('Cancelar', 'enrollment-status', { id: e.id, status: 'CANCELLED' }, { kind: 'danger', confirm: 'Cancelar é definitivo: para voltar, libere uma nova matrícula.' }) : ''}`]),
      'Matrículas',
    )}${slot}${listPager(d.meta, '/admin/matriculas', d.query)}
    <h2>Liberar curso sem pagamento</h2>
    <form class="form" data-form="admin-enrollment-grant" novalidate>
      ${field({ name: 'userId', label: 'ID do aluno', required: true, value: d.query.userId ?? '', hint: 'Copie o ID na tela de alunos.' })}
      ${selectField({ name: 'courseId', label: 'Curso', required: true, blank: 'Escolha…', options: d.courses.map((c) => ({ value: c.id, text: c.title })) })}
      ${selectField({ name: 'accessType', label: 'Acesso', blank: 'Padrão do curso', options: optsOf(ACCESS_LABEL) })}
      ${field({ name: 'accessDays', label: 'Dias (se temporário)', type: 'number', inputmode: 'numeric', hint: 'Ex.: 30, 90, 180, 365.' })}
      ${formError}<button class="btn btn-primary" type="submit">Liberar matrícula</button><p class="muted small">Fica registrada na auditoria.</p></form>`,
  );
}

export function certificates(d: { items: any[]; meta: any; query: Q }): Html {
  return adminLayout(
    'certificates',
    'Certificados',
    html`${filterForm('/admin/certificados', html`${selectField({ name: 'status', label: 'Situação', value: d.query.status ?? '', blank: 'Todos', options: optsOf(CERT_STATUS) })}<div class="field"><label for="f-code">Código</label><input id="f-code" name="code" value="${d.query.code ?? ''}" placeholder="ZT-XXXX-XXXX-XXXX"></div>`)}
    ${d.items.length === 0 ? empty('Nenhum certificado', 'Nada encontrado com esses filtros.') : html`<ul class="admin-list">${d.items.map((c) => html`<li class="card"><div class="card-body"><h3>${c.courseTitle} ${statusBadge(CERT_STATUS, c.status, GOOD)}</h3>
      <p class="muted small">${c.holderName} · código <strong>${c.code}</strong> · emitido em ${dateBR(c.issuedAt)}${c.status === 'REVOKED' ? ` · revogado em ${dateBR(c.revokedAt)}: ${c.revokedReason ?? ''}` : ''}</p>
      <p class="actions">${actionButton('Baixar PDF', 'admin-cert-pdf', { id: c.id, code: c.code })} <a class="btn btn-secondary btn-small" href="/validar/${enc(c.code)}">Página de validação</a></p>
      ${c.status === 'ISSUED' ? html`<details><summary>Revogar</summary><form class="form" data-form="admin-cert-revoke" data-id="${c.id}" novalidate>${field({ name: 'reason', label: 'Motivo (3 a 200 caracteres)', required: true, maxlength: 200, hint: 'A página pública de validação passa a mostrar o certificado como revogado.' })}${formError}<button class="btn btn-danger btn-small" type="submit">Revogar certificado</button></form></details>` : ''}</div></li>`)}</ul>${slot}`}
    ${listPager(d.meta, '/admin/certificados', d.query)}`,
  );
}

export function users(d: { items: any[]; meta: any; query: Q; me: { id: string; role: string } }): Html {
  const superAdmin = d.me.role === 'SUPER_ADMIN';
  return adminLayout(
    'users',
    'Alunos e usuários',
    html`${filterForm('/admin/alunos', html`<div class="field"><label for="f-q">Nome ou e-mail</label><input id="f-q" name="q" value="${d.query.q ?? ''}"></div>${selectField({ name: 'role', label: 'Papel', value: d.query.role ?? '', blank: 'Todos', options: optsOf(ROLE_LABEL) })}${selectField({ name: 'status', label: 'Situação', value: d.query.status ?? '', blank: 'Todas', options: optsOf(USER_STATUS) })}`)}
    <p class="muted small">CPF nunca aparece aqui. ADMIN gerencia instrutores e alunos; só SUPER_ADMIN gerencia administradores e altera papéis. Ninguém altera a própria conta por esta tela.</p>
    ${d.items.length === 0 ? empty('Nenhum usuário', 'Nada encontrado com esses filtros.') : table(
      ['Nome', 'E-mail', 'Papel', 'Situação', 'Último acesso', 'Ações'],
      d.items.map((u) => [html`${u.name}<br><span class="muted small">ID ${u.id}</span>`, html`${u.email}`, html`${label(ROLE_LABEL, u.role)}`, statusBadge(USER_STATUS, u.status, GOOD), html`${dateBR(u.lastLoginAt)}`,
        u.id === d.me.id ? html`<span class="muted small">Você</span>` : html`${u.status === 'ACTIVE' ? actionButton('Suspender', 'user-status', { id: u.id, status: 'SUSPENDED' }, { confirm: 'Suspender encerra todas as sessões da pessoa.' }) : ''}${u.status === 'SUSPENDED' ? actionButton('Reativar', 'user-status', { id: u.id, status: 'ACTIVE' }) : ''}
          <a class="btn btn-secondary btn-small" href="/admin/matriculas?userId=${enc(u.id)}">Matrículas</a>
          ${superAdmin ? html`<form class="inline-form" data-form="user-role" data-id="${u.id}">${selectField({ name: 'role', label: 'Papel', value: u.role, options: optsOf(ROLE_LABEL) })}<button class="btn btn-secondary btn-small" type="submit">Mudar papel</button><p class="form-error" data-form-error role="alert"></p></form>` : ''}`]),
      'Usuários',
    )}${slot}${listPager(d.meta, '/admin/alunos', d.query)}`,
  );
}

// ---------------------------------------------------------------------------
// Suporte ao aluno
// ---------------------------------------------------------------------------
export function supportList(d: { items: any[]; meta: any; query: Q }): Html {
  return adminLayout(
    'support',
    'Suporte ao aluno',
    html`${filterForm('/admin/suporte', html`${selectField({ name: 'status', label: 'Situação', value: d.query.status ?? '', blank: 'Todas', options: optsOf(SUPPORT_STATUS) })}${selectField({ name: 'category', label: 'Assunto', value: d.query.category ?? '', blank: 'Todos', options: optsOf(SUPPORT_CATEGORY) })}`)}
    <p class="muted small">Os pedidos trazem dados pessoais do aluno. Use apenas para atender o pedido.</p>
    ${d.items.length === 0 ? empty('Nenhum pedido', 'Nada encontrado com esse filtro.') : table(
      ['Pedido', 'Aluno', 'Assunto', 'Situação', 'Última mensagem'],
      d.items.map((t) => [html`<a href="/admin/suporte/${enc(t.id)}">${t.subject}</a>`, html`${t.student.name ?? '—'}<br><span class="muted small">${t.student.email ?? ''}</span>`, html`${label(SUPPORT_CATEGORY, t.category)}`, statusBadge(SUPPORT_STATUS, t.status, GOOD), html`${dateTimeBR(t.lastMessageAt)}`]),
      'Pedidos de suporte',
    )}${listPager(d.meta, '/admin/suporte', d.query)}`,
  );
}

export function supportTicket(d: { ticket: any }): Html {
  const t = d.ticket;
  return adminLayout(
    'support',
    t.subject,
    html`<p><a href="/admin/suporte">&larr; Suporte</a> · ${statusBadge(SUPPORT_STATUS, t.status, GOOD)}</p>
    <p class="muted">${label(SUPPORT_CATEGORY, t.category)} · aberto em ${dateTimeBR(t.createdAt)} · ${t.student.name ?? '—'} (${t.student.email ?? 'sem e-mail'})</p>
    ${thread(t.messages, 'Equipe', 'Aluno')}
    ${t.status === 'CLOSED'
      ? html`<p class="muted">Pedido encerrado em ${dateTimeBR(t.closedAt)}. Reabra para responder.</p><p>${actionButton('Reabrir pedido', 'admin-support-status', { id: t.id, status: 'OPEN' }, { kind: 'primary' })}</p>`
      : html`<h2>Responder ao aluno</h2>
        <form class="form" data-form="admin-support-reply" data-id="${t.id}" novalidate>${textareaField({ name: 'message', label: 'Resposta', required: true, rows: 5, maxlength: 4000, hint: 'O aluno vê a resposta ao abrir o Suporte na Academy. Esta versão não envia aviso por e-mail ao aluno.' })}
        ${formError}<button class="btn btn-primary" type="submit">Enviar resposta</button></form>
        <p>${actionButton('Encerrar pedido', 'admin-support-status', { id: t.id, status: 'CLOSED' }, { confirm: 'Clique de novo para encerrar o pedido' })}</p>`}
    ${slot}`,
  );
}
