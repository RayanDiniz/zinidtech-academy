import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { data, errs, req, setup, who } from '../helpers/api.ts';

const opts = (correct: number) => Array.from({ length: 3 }, (_, i) => ({ text: `Alternativa ${i + 1}`, isCorrect: i === correct }));

/** Curso com 5 aulas obrigatórias, avaliação de 3 questões publicada e aluno matriculado (origem ADMIN, salvo `source`). */
async function fixture(over: { source?: 'ADMIN' | 'PAYMENT'; completed?: number; exam?: boolean } = {}) {
  const s = await setup();
  const { h, A, S, student } = s;
  const c = await s.course({ title: 'Projetista FTTH', workloadHours: 40 });
  const m = await s.mod(c.id);
  const lessons: string[] = [];
  for (let i = 0; i < 5; i++) lessons.push(await s.lesson(m, { title: `Aula ${i + 1}` }));
  await s.publish(c.id);
  h.store.enroll(student.id, c.id, { source: over.source ?? 'ADMIN' });
  for (const l of lessons.slice(0, over.completed ?? 5)) assert.equal((await req(h, 'POST', `/me/lessons/${l}/complete`, undefined, S)).status, 200);
  let examId = '';
  if (over.exam !== false) {
    examId = data(await req(h, 'POST', `/admin/courses/${c.id}/exam`, { title: 'Avaliação final' }, A)).id;
    for (let i = 0; i < 3; i++) assert.equal((await req(h, 'POST', `/admin/exams/${examId}/questions`, { statement: `Pergunta ${i}?`, options: opts(i % 3) }, A)).status, 201);
    assert.equal((await req(h, 'POST', `/admin/exams/${examId}/publish`, undefined, A)).status, 200);
  }
  const take = async (rights: number) => {
    const st = await req(h, 'POST', `/me/courses/${c.slug}/exam/attempts`, undefined, S);
    const id = data(st).id as string;
    const full = data(await req(h, 'GET', `/admin/courses/${c.id}/exam`, undefined, A)).questions as any[];
    for (const [i, q] of full.entries()) {
      const o = i < rights ? q.options.find((x: any) => x.isCorrect) : q.options.find((x: any) => !x.isCorrect);
      assert.equal((await req(h, 'PUT', `/me/exam-attempts/${id}/answers/${q.id}`, { optionId: o.id }, S)).status, 200);
    }
    assert.equal((await req(h, 'POST', `/me/exam-attempts/${id}/submit`, undefined, S)).status, 200);
  };
  const issue = () => req(h, 'POST', '/me/certificates', { courseId: c.id }, S);
  return { ...s, c, lessons, take, issue };
}

describe('emissão do certificado', () => {
  it('exige login: 401 sem token em todas as rotas autenticadas', async () => {
    const { h } = await setup();
    const id = '00000000-0000-4000-8000-000000000001';
    for (const [m, p, b] of [['POST', '/me/certificates', { courseId: id }], ['GET', '/me/certificates'], ['GET', `/me/certificates/${id}`], ['GET', `/me/certificates/${id}/pdf`]] as const) {
      assert.equal((await req(h, m, p, b)).status, 401, `${m} ${p}`);
    }
  });

  it('emite (201) com tudo cumprido; repetir devolve o mesmo (200)', async () => {
    const f = await fixture();
    await f.take(3);
    const r = await f.issue();
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const cert = data(r);
    assert.match(cert.code, /^ZT-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    assert.equal(cert.courseTitle, 'Projetista FTTH');
    assert.equal(cert.workloadHours, 40);
    assert.equal(cert.status, 'ISSUED');
    const again = await f.issue();
    assert.equal(again.status, 200);
    assert.equal(data(again).id, cert.id);
    assert.equal(f.h.certStore.certs.length, 1);
  });

  it('409 com requirement=progress abaixo de 80%; com 4 de 5 (80%) emite', async () => {
    const low = await fixture({ completed: 3 });
    const r = await low.issue();
    assert.equal(r.status, 409);
    assert.equal(errs(r).requirement, 'progress');
    const ok = await fixture({ completed: 4 });
    await ok.take(3);
    assert.equal((await ok.issue()).status, 201);
  });

  it('409 requirement=exam sem avaliação publicada ou sem nota de aprovação', async () => {
    const none = await fixture({ exam: false });
    assert.equal(errs(await none.issue()).requirement, 'exam');
    const failed = await fixture();
    await failed.take(0);
    const r = await failed.issue();
    assert.equal(r.status, 409);
    assert.equal(errs(r).requirement, 'exam');
    await failed.take(3);
    assert.equal((await failed.issue()).status, 201, 'nova tentativa aprovada libera');
  });

  it('409 requirement=payment quando a matrícula veio de compra sem pedido pago', async () => {
    const f = await fixture({ source: 'PAYMENT' });
    await f.take(3);
    const r = await f.issue();
    assert.equal(r.status, 409);
    assert.equal(errs(r).requirement, 'payment');
  });

  it('403 sem matrícula ativa, 404 curso inexistente, 422 corpo inválido', async () => {
    const { h, S, c, A } = await fixture();
    const other = await who(h, 'STUDENT', 'outro@exemplo.com.br');
    assert.equal((await req(h, 'POST', '/me/certificates', { courseId: c.id }, other.token)).status, 403);
    assert.equal((await req(h, 'POST', '/me/certificates', { courseId: '00000000-0000-4000-8000-000000000009' }, S)).status, 404);
    assert.equal((await req(h, 'POST', '/me/certificates', { courseId: 'x' }, S)).status, 422);
    assert.equal((await req(h, 'POST', '/me/certificates', {}, S)).status, 422);
    void A;
  });
});

describe('consulta e PDF', () => {
  it('lista e detalha só os meus; de outra pessoa é 404', async () => {
    const f = await fixture();
    await f.take(3);
    const cert = data(await f.issue());
    const list = data(await req(f.h, 'GET', '/me/certificates', undefined, f.S));
    assert.equal(list.length, 1);
    assert.equal(data(await req(f.h, 'GET', `/me/certificates/${cert.id}`, undefined, f.S)).code, cert.code);
    const other = await who(f.h, 'STUDENT', 'outro@exemplo.com.br');
    assert.equal(data(await req(f.h, 'GET', '/me/certificates', undefined, other.token)).length, 0);
    assert.equal((await req(f.h, 'GET', `/me/certificates/${cert.id}`, undefined, other.token)).status, 404);
    assert.equal((await req(f.h, 'GET', `/me/certificates/${cert.id}/pdf`, undefined, other.token)).status, 404);
  });

  it('PDF: application/pdf, anexo com o código no nome, bytes %PDF', async () => {
    const f = await fixture();
    await f.take(3);
    const cert = data(await f.issue());
    const r = await req(f.h, 'GET', `/me/certificates/${cert.id}/pdf`, undefined, f.S);
    assert.equal(r.status, 200);
    assert.equal(r.file?.contentType, 'application/pdf');
    assert.equal(Buffer.from(r.file?.data ?? []).subarray(0, 5).toString(), '%PDF-');
    assert.match(String(r.headers['Content-Disposition']), new RegExp(`attachment; filename="certificado-${cert.code}.pdf"`));
  });
});

describe('validação pública', () => {
  it('autêntico: sem login, sem CPF, e-mail, userId nem motivo; maiúsculas/minúsculas tanto faz', async () => {
    const f = await fixture();
    await f.take(3);
    const cert = data(await f.issue());
    const r = await req(f.h, 'GET', `/certificates/verify/${cert.code.toLowerCase()}`);
    assert.equal(r.status, 200);
    const d = data(r);
    assert.equal(d.authentic, true);
    assert.equal(d.status, 'VALID');
    assert.equal(d.holderName, 'Pessoa STUDENT');
    assert.equal(d.courseTitle, 'Projetista FTTH');
    assert.equal(d.workloadHours, 40);
    const json = JSON.stringify(r.body);
    for (const bad of ['aluno@exemplo', 'cpf', 'userId', 'revokedReason', f.student.id]) assert.ok(!json.toLowerCase().includes(bad.toLowerCase()), `vazou: ${bad}`);
  });

  it('inexistente e malformado dão o mesmo 404', async () => {
    const { h } = await setup();
    const a = await req(h, 'GET', '/certificates/verify/ZT-AAAA-BBBB-CCCC');
    const b = await req(h, 'GET', '/certificates/verify/lixo%20qualquer');
    assert.equal(a.status, 404);
    assert.equal(b.status, 404);
    assert.equal(a.body?.message, 'Certificado inexistente.');
    assert.equal(b.body?.message, a.body?.message);
  });
});

describe('administração', () => {
  it('só administradores: 401 sem token e 403 para aluno', async () => {
    const { h, S } = await setup();
    const id = '00000000-0000-4000-8000-000000000001';
    for (const [m, p, b] of [['GET', '/admin/certificates'], ['GET', `/admin/certificates/${id}`], ['GET', `/admin/certificates/${id}/pdf`], ['POST', `/admin/certificates/${id}/revoke`, { reason: 'Motivo' }]] as const) {
      assert.equal((await req(h, m, p, b)).status, 401, `${m} ${p}`);
      assert.equal((await req(h, m, p, b, S)).status, 403, `${m} ${p}`);
    }
  });

  it('lista com filtros, detalha com motivo e baixa o PDF', async () => {
    const f = await fixture();
    await f.take(3);
    const cert = data(await f.issue());
    const list = await req(f.h, 'GET', '/admin/certificates', undefined, f.A);
    assert.equal(data(list).length, 1);
    assert.equal(data(await req(f.h, 'GET', `/admin/certificates?code=${cert.code}`, undefined, f.A)).length, 1);
    assert.equal(data(await req(f.h, 'GET', '/admin/certificates?status=REVOKED', undefined, f.A)).length, 0);
    assert.equal((await req(f.h, 'GET', '/admin/certificates?status=XX', undefined, f.A)).status, 422);
    assert.equal(data(await req(f.h, 'GET', `/admin/certificates/${cert.id}`, undefined, f.A)).id, cert.id);
    assert.equal((await req(f.h, 'GET', `/admin/certificates/${cert.id}/pdf`, undefined, f.A)).file?.contentType, 'application/pdf');
  });

  it('revoga com motivo: auditoria, página pública REVOKED, PDF 409, reemissão devolve o mesmo, segunda revogação 409', async () => {
    const f = await fixture();
    await f.take(3);
    const cert = data(await f.issue());
    const path = `/admin/certificates/${cert.id}/revoke`;
    assert.equal((await req(f.h, 'POST', path, { reason: 'ab' }, f.A)).status, 422);
    assert.equal((await req(f.h, 'POST', path, {}, f.A)).status, 422);
    const r = await req(f.h, 'POST', path, { reason: 'Fraude na avaliação comprovada' }, f.A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(data(r).status, 'REVOKED');
    assert.ok(f.h.audit.entries.some((e: any) => e.action === 'certificates.revoked'), 'auditoria da revogação');
    const pub = data(await req(f.h, 'GET', `/certificates/verify/${cert.code}`));
    assert.equal(pub.authentic, true);
    assert.equal(pub.status, 'REVOKED');
    assert.ok(!JSON.stringify(pub).includes('Fraude'), 'motivo não é público');
    assert.equal((await req(f.h, 'GET', `/me/certificates/${cert.id}/pdf`, undefined, f.S)).status, 409);
    assert.equal((await req(f.h, 'GET', `/admin/certificates/${cert.id}/pdf`, undefined, f.A)).status, 409);
    const again = await f.issue();
    assert.equal(again.status, 200);
    assert.equal(data(again).id, cert.id);
    assert.equal(data(again).status, 'REVOKED');
    assert.equal((await req(f.h, 'POST', path, { reason: 'De novo' }, f.A)).status, 409);
    assert.equal((await req(f.h, 'POST', `/admin/certificates/00000000-0000-4000-8000-000000000001/revoke`, { reason: 'Motivo' }, f.A)).status, 404);
  });
});
