import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, postgresAvailable, type TestDb } from './helpers.ts';
import { fixtures } from './fixtures.ts';

const skip = postgresAvailable() ? false : 'PostgreSQL indisponível; testes de banco de pedidos e pagamentos não executados';
const T0 = '2026-03-01 12:00:00+00';
const at = (min: number): string => `'${T0}'::timestamptz + interval '${min} minutes'`;
const day = (d: number): string => `'${T0}'::timestamptz + interval '${d} days'`;

describe('banco: pedidos, pagamentos e matrículas (migração 0005)', { skip }, () => {
  let db: TestDb;
  let fx: ReturnType<typeof fixtures>;
  before(() => {
    db = createTestDb();
    fx = fixtures(db);
  });
  after(() => db?.drop());

  let n = 0;
  const course = (over: { access?: 'LIFETIME' | 'TEMPORARY'; days?: number; published?: boolean } = {}): string => {
    const c = fx.course({ ...(over.access ? { access: over.access } : {}), ...(over.days !== undefined ? { days: over.days } : {}) });
    if (over.published !== false) db.run(`update courses set status = 'PUBLISHED', published_at = now() where id = '${c}'`);
    return c;
  };
  const arr = (xs: string[]): string => `array[${xs.map((x) => `'${x}'`).join(',')}]::uuid[]`;
  const txt = (xs: string[]): string => `array[${xs.map((x) => `'${x}'`).join(',')}]::text[]`;
  const ints = (xs: number[]): string => `array[${xs.join(',')}]::integer[]`;
  /** Cria pedido pela função. Devolve outcome|order|course. */
  const create = (user: string, courses: string[], prices: number[], t = 0, ttlMin = 60): { outcome: string; order: string; course: string } => {
    const [outcome = '', order = '', course = ''] =
      db.rows(`select outcome, order_id, course_id from order_create('${user}', ${arr(courses)}, ${txt(courses.map((_, i) => `Curso ${++n}-${i}`))}, ${ints(prices)}, ${at(t)}, ${at(t + ttlMin)})`)[0] ?? [];
    return { outcome, order, course };
  };
  const register = (order: string, user: string, pid: string, amount: number, over: { provider?: string; method?: string; t?: number } = {}): { outcome: string; payment: string } => {
    const [outcome = '', payment = ''] =
      db.rows(`select outcome, payment_id from payment_register('${order}', '${user}', '${over.provider ?? 'INTER'}', '${pid}', '${over.method ?? 'PIX'}', ${amount}, '{"pixCopyPaste":"000201..."}'::jsonb, ${at((over.t ?? 0) + 30)}, ${at(over.t ?? 0)})`)[0] ?? [];
    return { outcome, payment };
  };
  const apply = (pid: string, status: string, amount: number, t = 5, provider = 'INTER'): string =>
    db.scalar(`select payment_apply('${provider}', '${pid}', '${status}', ${amount}, ${at(t)}, ${at(t)})`);
  const orderState = (order: string): string => db.rows(`select status, (paid_at is not null)::text, (expires_at is not null)::text from orders where id = '${order}'`)[0]?.join('|') ?? '';
  const enrollments = (user: string): string[][] => db.rows(`select course_id, status, source, access_type from enrollments where user_id = '${user}' order by created_at, id`);
  /** As fábricas de matrícula criam um pedido pendente por trás; aqui ele vira pago, como seria de verdade. */
  const settle = (user: string): void => void db.run(`update orders set status = 'PAID', paid_at = now() where user_id = '${user}'`);
  /** Aluno com pedido pendente de um curso de R$ 100,00. */
  const pending = (over: Parameters<typeof course>[0] = {}) => {
    const user = fx.user();
    const c = course(over);
    const o = create(user, [c], [10000]);
    assert.equal(o.outcome, 'created');
    return { user, c, order: o.order };
  };

  describe('criar pedido', () => {
    it('cria pedido pendente com itens (foto do título e do preço), total e validade', () => {
      const user = fx.user();
      const [a, b] = [course(), course()];
      const o = create(user, [a, b], [10000, 4990]);
      assert.equal(o.outcome, 'created');
      assert.equal(orderState(o.order), 'PENDING|false|true');
      assert.equal(db.scalar(`select total_cents from orders where id = '${o.order}'`), '14990');
      assert.equal(db.rows(`select course_id, unit_price_cents from order_items where order_id = '${o.order}' order by unit_price_cents`).map((r) => r.join(':')).join(','), `${b}:4990,${a}:10000`);
      assert.match(db.scalar(`select title_snapshot from order_items where order_id = '${o.order}' and course_id = '${a}'`), /^Curso /);
      assert.equal(db.scalar(`select count(*) from enrollments where user_id = '${user}'`), '0', 'pedido pendente não matricula');
    });

    it('total zero: já nasce pago e matriculado', () => {
      const user = fx.user();
      const c = course();
      const o = create(user, [c], [0]);
      assert.equal(o.outcome, 'paid_free');
      assert.equal(orderState(o.order), 'PAID|true|false');
      assert.deepEqual(enrollments(user), [[c, 'ACTIVE', 'PAYMENT', 'LIFETIME']]);
      assert.equal(db.scalar(`select count(*) from enrollments e join order_items i on i.id = e.order_item_id where i.order_id = '${o.order}'`), '1');
    });

    it('recusa dados inválidos sem gravar nada', () => {
      const user = fx.user();
      const c = course();
      assert.equal(create(user, [], []).outcome, 'invalid');
      assert.equal(db.scalar(`select outcome from order_create('${user}', ${arr([c, c])}, ${txt(['a', 'b'])}, ${ints([1, 1])}, ${at(0)}, ${at(60)})`), 'invalid', 'curso repetido');
      assert.equal(db.scalar(`select outcome from order_create('${user}', ${arr([c])}, ${txt(['a', 'b'])}, ${ints([1])}, ${at(0)}, ${at(60)})`), 'invalid', 'listas de tamanhos diferentes');
      assert.equal(create(user, [c], [-1]).outcome, 'invalid', 'preço negativo');
      assert.equal(create(fx.user(), [c], [100]).outcome, 'created');
      const inactive = db.scalar(`insert into users (role_id, name, email, status) values ('${fx.roleId()}', 'Pessoa Pendente', 'pend${++n}@example.com', 'PENDING') returning id`);
      assert.equal(create(inactive, [c], [100]).outcome, 'no_user', 'usuário sem confirmação não compra');
      assert.equal(create('00000000-0000-4000-8000-000000000000', [c], [100]).outcome, 'no_user');
      assert.equal(db.scalar(`select count(*) from orders where user_id in ('${user}', '${inactive}')`), '0');
    });

    it('recusa curso fora da vitrine; um curso inválido derruba o pedido inteiro', () => {
      const user = fx.user();
      const ok = course();
      const draft = course({ published: false });
      const r = create(user, [ok, draft], [100, 100]);
      assert.deepEqual([r.outcome, r.course], ['unavailable', draft]);
      assert.equal(db.scalar(`select count(*) from orders where user_id = '${user}'`), '0');
      assert.equal(create(user, ['00000000-0000-4000-8000-000000000000'], [100]).outcome, 'unavailable');
    });

    it('recusa quem já tem matrícula em aberto (ativa ou suspensa), mas não quem teve cancelada ou vencida', () => {
      const user = fx.user();
      const [c1, c2, c3] = [course(), course(), course()];
      fx.enrollment(user, c1, 'ACTIVE');
      fx.enrollment(user, c2, 'SUSPENDED');
      fx.enrollment(user, c3, 'CANCELLED');
      settle(user);
      assert.deepEqual([create(user, [c1], [100]).outcome, create(user, [c2], [100]).outcome], ['already_enrolled', 'already_enrolled']);
      assert.equal(create(user, [c3], [100]).outcome, 'created');
    });

    it('matrícula ativa já vencida pela data não bloqueia a recompra e é marcada como vencida', () => {
      const user = fx.user();
      const c = course({ access: 'TEMPORARY', days: 30 });
      const { itemId } = fx.order(user, c);
      db.run(`insert into enrollments (user_id, course_id, order_item_id, source, status, access_type, started_at, expires_at)
              values ('${user}', '${c}', '${itemId}', 'PAYMENT', 'ACTIVE', 'TEMPORARY', '${T0}'::timestamptz - interval '40 days', '${T0}'::timestamptz - interval '10 days')`);
      settle(user);
      assert.equal(create(user, [c], [100]).outcome, 'created');
      assert.equal(db.scalar(`select status from enrollments where user_id = '${user}'`), 'EXPIRED');
    });

    it('um pedido pendente por usuário e curso; o vencido libera', () => {
      const { user, c, order } = pending();
      const again = create(user, [c], [10000], 10);
      assert.deepEqual([again.outcome, again.order, again.course], ['pending_exists', order, c]);
      const other = create(fx.user(), [c], [10000]);
      assert.equal(other.outcome, 'created', 'outro usuário pode');
      const later = create(user, [c], [10000], 61); // o primeiro venceu aos 60 minutos
      assert.equal(later.outcome, 'created');
      assert.equal(orderState(order).split('|')[0], 'EXPIRED');
    });
  });

  describe('registrar pagamento', () => {
    it('registra a cobrança do gateway no pedido do dono; guarda as instruções', () => {
      const { user, order } = pending();
      const r = register(order, user, 'inter_1', 10000);
      assert.equal(r.outcome, 'created');
      assert.equal(db.rows(`select provider, method, status, amount_cents, payment_data->>'pixCopyPaste' from payments where id = '${r.payment}'`)[0]?.join('|'), 'INTER|PIX|PENDING|10000|000201...');
    });

    it('recusa: pedido de outro usuário, valor diferente do total, pedido cancelado ou vencido', () => {
      const { user, order } = pending();
      assert.equal(register(order, fx.user(), 'x1', 10000).outcome, 'no_order');
      assert.equal(register(order, user, 'x2', 9999).outcome, 'amount_mismatch');
      assert.equal(register(order, user, 'x3', 10000, { t: 61 }).outcome, 'not_payable', 'depois da validade');
      const p2 = pending();
      assert.equal(db.scalar(`select order_cancel('${p2.order}', '${p2.user}', ${at(1)})`), 'ok');
      assert.equal(register(p2.order, p2.user, 'x4', 10000).outcome, 'not_payable');
      assert.equal(db.scalar(`select count(*) from payments where provider_payment_id in ('x1','x2','x3','x4')`), '0');
    });

    it('um pagamento pendente por pedido; depois que falha, abre outro', () => {
      const { user, order } = pending();
      const first = register(order, user, 'p1', 10000);
      const dup = register(order, user, 'p2', 10000);
      assert.deepEqual([dup.outcome, dup.payment], ['pending_exists', first.payment]);
      assert.equal(apply('p1', 'FAILED', 10000), 'applied');
      assert.equal(register(order, user, 'p2', 10000, { method: 'BOLETO' }).outcome, 'created');
    });
  });

  describe('confirmação (aplicar o estado do gateway)', () => {
    it('pagamento confirmado: pedido pago, matrícula criada com origem PAYMENT e vitalícia', () => {
      const { user, c, order } = pending();
      register(order, user, 'pay_1', 10000);
      assert.equal(apply('pay_1', 'CONFIRMED', 10000), 'applied');
      assert.equal(orderState(order), 'PAID|true|false');
      assert.deepEqual(enrollments(user), [[c, 'ACTIVE', 'PAYMENT', 'LIFETIME']]);
      assert.equal(db.scalar(`select expires_at is null from enrollments where user_id = '${user}'`), 't');
      assert.equal(db.rows(`select status, paid_at is not null from payments where provider_payment_id = 'pay_1'`)[0]?.join('|'), 'CONFIRMED|t');
      assert.equal(db.scalar(`select order_item_id is not null from enrollments where user_id = '${user}'`), 't');
    });

    it('curso temporário: o prazo conta da confirmação, não da compra', () => {
      const { user, order } = pending({ access: 'TEMPORARY', days: 90 });
      register(order, user, 'pay_t', 10000);
      apply('pay_t', 'CONFIRMED', 10000, 120);
      assert.equal(db.scalar(`select access_type from enrollments where user_id = '${user}'`), 'TEMPORARY');
      assert.equal(db.scalar(`select expires_at = started_at + interval '90 days' from enrollments where user_id = '${user}'`), 't');
      assert.equal(db.scalar(`select started_at = ${at(120)} from enrollments where user_id = '${user}'`), 't');
    });

    it('vários cursos no pedido: uma matrícula por curso', () => {
      const user = fx.user();
      const [a, b] = [course(), course({ access: 'TEMPORARY', days: 30 })];
      const o = create(user, [a, b], [100, 200]);
      register(o.order, user, 'pay_m', 300);
      apply('pay_m', 'CONFIRMED', 300);
      assert.deepEqual(enrollments(user).map((r) => r[0]).sort(), [a, b].sort());
    });

    it('confirmar de novo (webhook repetido) não duplica nada', () => {
      const { user, order } = pending();
      register(order, user, 'pay_i', 10000);
      assert.equal(apply('pay_i', 'CONFIRMED', 10000), 'applied');
      assert.equal(apply('pay_i', 'CONFIRMED', 10000, 9), 'unchanged');
      assert.equal(enrollments(user).length, 1);
      assert.equal(db.scalar(`select paid_at = ${at(5)} from orders where id = '${order}'`), 't', 'a data do primeiro pagamento fica');
    });

    it('valor diferente do cobrado: não confirma, não matricula, nada muda', () => {
      const { user, order } = pending();
      register(order, user, 'pay_v', 10000);
      assert.equal(apply('pay_v', 'CONFIRMED', 9000), 'amount_mismatch');
      assert.equal(orderState(order).split('|')[0], 'PENDING');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_v'`), 'PENDING');
      assert.equal(enrollments(user).length, 0);
    });

    it('pagamento desconhecido; estado inválido recusado', () => {
      assert.equal(apply('nao_existe', 'CONFIRMED', 1), 'unknown_payment');
      const { user, order } = pending();
      register(order, user, 'pay_z', 10000);
      const r = db.run(`select payment_apply('INTER', 'pay_z', 'PENDING', 10000, ${at(1)}, ${at(1)})`);
      assert.equal(r.ok, false);
      assert.match(r.stderr, /payment_invalid_status/);
    });

    it('pagamento tardio de pedido vencido ainda matricula (o dinheiro entrou)', () => {
      const { user, c, order } = pending();
      register(order, user, 'pay_l', 10000);
      db.run(`select orders_expire_stale('${user}', ${at(90)})`);
      assert.equal(orderState(order).split('|')[0], 'EXPIRED');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_l'`), 'CANCELLED');
      assert.equal(apply('pay_l', 'CONFIRMED', 10000, 95), 'applied');
      assert.equal(orderState(order).split('|')[0], 'PAID');
      assert.deepEqual(enrollments(user).map((r) => r[0]), [c]);
    });

    it('pagamento de pedido cancelado fica confirmado para reembolso manual, sem matricular', () => {
      const { user, order } = pending();
      register(order, user, 'pay_c', 10000);
      db.run(`select order_cancel('${order}', '${user}', ${at(1)})`);
      assert.equal(apply('pay_c', 'CONFIRMED', 10000, 3), 'order_cancelled');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_c'`), 'CONFIRMED');
      assert.equal(orderState(order).split('|')[0], 'CANCELLED');
      assert.equal(enrollments(user).length, 0);
    });

    it('segundo pagamento do mesmo pedido: confirmado e sinalizado como duplicado', () => {
      const { user, order } = pending();
      register(order, user, 'pay_d1', 10000);
      db.run(`update payments set status = 'CANCELLED' where provider_payment_id = 'pay_d1'`);
      register(order, user, 'pay_d2', 10000, { method: 'BOLETO' });
      assert.equal(apply('pay_d2', 'CONFIRMED', 10000, 4), 'applied');
      assert.equal(apply('pay_d1', 'CONFIRMED', 10000, 6), 'duplicate_payment');
      assert.equal(enrollments(user).length, 1);
    });

    it('falha e cancelamento só valem para pagamento pendente', () => {
      const a = pending();
      register(a.order, a.user, 'pay_f', 10000);
      assert.equal(apply('pay_f', 'FAILED', 10000), 'applied');
      assert.equal(apply('pay_f', 'FAILED', 10000), 'unchanged');
      assert.equal(orderState(a.order).split('|')[0], 'PENDING', 'o pedido segue pendente: pode tentar outro meio');
      const b = pending();
      register(b.order, b.user, 'pay_ok', 10000);
      apply('pay_ok', 'CONFIRMED', 10000);
      assert.equal(apply('pay_ok', 'CANCELLED', 10000, 8), 'unchanged');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_ok'`), 'CONFIRMED');
    });

    it('estorno informado pelo gateway: pagamento e pedido reembolsados, matrícula cancelada', () => {
      const { user, order } = pending();
      register(order, user, 'pay_r', 10000);
      assert.equal(apply('pay_r', 'REFUNDED', 10000), 'unchanged', 'não estorna o que nunca foi confirmado');
      apply('pay_r', 'CONFIRMED', 10000);
      assert.equal(apply('pay_r', 'REFUNDED', 10000, 20), 'applied');
      assert.equal(orderState(order).split('|')[0], 'REFUNDED');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_r'`), 'REFUNDED');
      assert.deepEqual(enrollments(user).map((r) => r[1]), ['CANCELLED']);
    });

    it('10 confirmações simultâneas do mesmo pagamento: uma aplica, as outras não mudam nada', async () => {
      const { user, order } = pending();
      register(order, user, 'pay_cc', 10000);
      const rs = await Promise.all(Array.from({ length: 10 }, () => db.runAsync(`select payment_apply('INTER', 'pay_cc', 'CONFIRMED', 10000, ${at(5)}, ${at(5)})`)));
      assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? '');
      const out = rs.map((r) => r.stdout.trim());
      assert.equal(out.filter((x) => x === 'applied').length, 1);
      assert.equal(out.filter((x) => x === 'unchanged').length, 9);
      assert.equal(enrollments(user).length, 1);
    });

    it('confirmação e liberação administrativa ao mesmo tempo: sem erro e uma só matrícula aberta', async () => {
      const admin = fx.user({ role: 'ADMIN' });
      for (let i = 0; i < 5; i++) {
        const { user, c, order } = pending();
        register(order, user, `pay_ra${i}`, 10000);
        const rs = await Promise.all([
          db.runAsync(`select payment_apply('INTER', 'pay_ra${i}', 'CONFIRMED', 10000, ${at(5)}, ${at(5)})`),
          db.runAsync(`select outcome from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(5)})`),
        ]);
        assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? '');
        assert.equal(db.scalar(`select count(*) from enrollments where user_id = '${user}' and status in ('ACTIVE','SUSPENDED')`), '1');
      }
    });
  });

  describe('cancelar e reembolsar', () => {
    it('cancelar: só o dono (ou a administração), só pendente; cancela os pagamentos pendentes', () => {
      const { user, order } = pending();
      register(order, user, 'pay_x', 10000);
      assert.equal(db.scalar(`select order_cancel('${order}', '${fx.user()}', ${at(1)})`), 'not_found');
      assert.equal(db.scalar(`select order_cancel('${order}', '${user}', ${at(1)})`), 'ok');
      assert.equal(orderState(order).split('|')[0], 'CANCELLED');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_x'`), 'CANCELLED');
      assert.equal(db.scalar(`select order_cancel('${order}', '${user}', ${at(2)})`), 'not_pending');
      const b = pending();
      assert.equal(db.scalar(`select order_cancel('${b.order}', null, ${at(1)})`), 'ok', 'administração');
      assert.equal(db.scalar(`select order_cancel('00000000-0000-4000-8000-000000000000', null, ${at(1)})`), 'not_found');
    });

    it('depois de cancelar o pedido, o curso pode ser pedido de novo', () => {
      const { user, c, order } = pending();
      db.run(`select order_cancel('${order}', '${user}', ${at(1)})`);
      assert.equal(create(user, [c], [10000], 2).outcome, 'created');
    });

    it('reembolso: só pedido pago; pagamento e pedido reembolsados e matrículas canceladas; permite recomprar', () => {
      const { user, c, order } = pending();
      assert.equal(db.scalar(`select order_refund('${order}', ${at(1)})`), 'not_paid');
      register(order, user, 'pay_rf', 10000);
      apply('pay_rf', 'CONFIRMED', 10000);
      assert.equal(db.scalar(`select order_refund('${order}', ${at(30)})`), 'ok');
      assert.equal(orderState(order).split('|')[0], 'REFUNDED');
      assert.equal(db.scalar(`select status from payments where provider_payment_id = 'pay_rf'`), 'REFUNDED');
      assert.equal(db.rows(`select status, cancelled_at is not null from enrollments where user_id = '${user}'`)[0]?.join('|'), 'CANCELLED|t');
      assert.equal(db.scalar(`select order_refund('${order}', ${at(31)})`), 'not_paid', 'não reembolsa duas vezes');
      assert.equal(db.scalar(`select order_refund('00000000-0000-4000-8000-000000000000', ${at(31)})`), 'not_found');
      assert.equal(create(user, [c], [10000], 40).outcome, 'created');
    });
  });

  describe('webhooks', () => {
    it('o mesmo evento do mesmo provedor só é gravado uma vez; reprocessa o não concluído', () => {
      const rec = (id: string, provider = 'INTER'): string => db.scalar(`select webhook_record('${provider}', '${id}', 'PIX', '{"a":1}'::jsonb)`);
      assert.equal(rec('evt_1'), 'new');
      assert.equal(rec('evt_1'), 'retry', 'recebido mas não concluído: reprocessa');
      assert.equal(rec('evt_1', 'ASAAS'), 'new', 'ids de provedores diferentes não colidem');
      const { user, order } = pending();
      register(order, user, 'pay_w', 10000);
      db.run(`select webhook_finish('INTER', 'evt_1', 'PROCESSED', null, 'pay_w', ${at(5)})`);
      assert.equal(rec('evt_1'), 'done');
      assert.equal(db.rows(`select status, processed_at is not null, payment_id is not null, signature_valid from payment_webhook_events where provider = 'INTER' and provider_event_id = 'evt_1'`)[0]?.join('|'), 'PROCESSED|t|t|t');
      db.run(`select webhook_finish('INTER', 'evt_2', 'FAILED', 'x', 'pay_w', ${at(5)})`);
      assert.equal(rec('evt_2'), 'new');
      db.run(`select webhook_finish('INTER', 'evt_2', 'FAILED', 'amount_mismatch', 'pay_w', ${at(6)})`);
      assert.equal(rec('evt_2'), 'retry', 'falhou: uma nova entrega reprocessa');
      db.run(`select webhook_finish('INTER', 'evt_2', 'IGNORED', null, 'nao_existe', ${at(7)})`);
      assert.equal(rec('evt_2'), 'done');
      assert.equal(db.scalar(`select payment_id is null from payment_webhook_events where provider_event_id = 'evt_2'`), 't');
    });

    it('20 entregas simultâneas do mesmo evento gravam uma linha e uma só é "nova"', async () => {
      const rs = await Promise.all(Array.from({ length: 20 }, () => db.runAsync(`select webhook_record('INTER', 'evt_conc', 'PIX', '{}'::jsonb)`)));
      assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? '');
      assert.equal(rs.filter((r) => r.stdout.trim() === 'new').length, 1);
      assert.equal(db.scalar(`select count(*) from payment_webhook_events where provider_event_id = 'evt_conc'`), '1');
    });
  });

  describe('matrícula administrativa', () => {
    it('libera com o padrão do curso, registrando quem liberou; não duplica', () => {
      const admin = fx.user({ role: 'ADMIN' });
      const user = fx.user();
      const c = course({ access: 'TEMPORARY', days: 90 });
      const r = db.rows(`select outcome, enrollment_id from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(0)})`)[0] ?? [];
      assert.equal(r[0], 'created');
      assert.equal(db.rows(`select source, granted_by_id = '${admin}', order_item_id is null, access_type, expires_at = started_at + interval '90 days' from enrollments where id = '${r[1]}'`)[0]?.join('|'), 'ADMIN|t|t|TEMPORARY|t');
      assert.equal(db.scalar(`select outcome from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(1)})`), 'already_enrolled');
    });

    it('prazo personalizado e vitalício podem sobrescrever o curso; temporário exige prazo', () => {
      const admin = fx.user({ role: 'ADMIN' });
      const c = course();
      const u1 = fx.user();
      db.run(`select * from enrollment_admin_grant('${u1}', '${c}', '${admin}', 'TEMPORARY', 45, ${at(0)})`);
      assert.equal(db.scalar(`select expires_at = started_at + interval '45 days' from enrollments where user_id = '${u1}'`), 't');
      const r = db.run(`select * from enrollment_admin_grant('${fx.user()}', '${c}', '${admin}', 'TEMPORARY', null, ${at(0)})`);
      assert.equal(r.ok, false);
      assert.match(r.stderr, /enrollment_missing_days/);
      const t = course({ access: 'TEMPORARY', days: 30 });
      const u2 = fx.user();
      db.run(`select * from enrollment_admin_grant('${u2}', '${t}', '${admin}', 'LIFETIME', null, ${at(0)})`);
      assert.equal(db.scalar(`select expires_at is null from enrollments where user_id = '${u2}'`), 't');
    });

    it('usuário ou curso inexistente; liberar em curso em rascunho é permitido', () => {
      const admin = fx.user({ role: 'ADMIN' });
      const z = '00000000-0000-4000-8000-000000000000';
      assert.equal(db.scalar(`select outcome from enrollment_admin_grant('${z}', '${course()}', '${admin}', null, null, ${at(0)})`), 'no_user');
      assert.equal(db.scalar(`select outcome from enrollment_admin_grant('${fx.user()}', '${z}', '${admin}', null, null, ${at(0)})`), 'no_course');
      assert.equal(db.scalar(`select outcome from enrollment_admin_grant('${fx.user()}', '${course({ published: false })}', '${admin}', null, null, ${at(0)})`), 'created');
    });

    it('5 liberações simultâneas do mesmo aluno e curso criam uma matrícula', async () => {
      const admin = fx.user({ role: 'ADMIN' });
      const user = fx.user();
      const c = course();
      const rs = await Promise.all(Array.from({ length: 5 }, () => db.runAsync(`select outcome from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(0)})`)));
      assert.ok(rs.every((r) => r.ok), rs.find((r) => !r.ok)?.stderr ?? '');
      assert.equal(rs.filter((r) => r.stdout.trim() === 'created').length, 1);
      assert.equal(enrollments(user).length, 1);
    });

    it('suspender, reativar e cancelar; cancelada e vencida são definitivas', () => {
      const admin = fx.user({ role: 'ADMIN' });
      const user = fx.user();
      const c = course();
      const id = db.scalar(`select enrollment_id from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(0)})`);
      const set = (s: string, t = 1): string => db.scalar(`select enrollment_set_status('${id}', '${s}', ${at(t)})`);
      assert.equal(set('ACTIVE'), 'invalid_transition');
      assert.equal(set('SUSPENDED'), 'ok');
      assert.equal(db.scalar(`select outcome from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(2)})`), 'already_enrolled', 'suspensa ainda ocupa a vaga');
      assert.equal(set('ACTIVE', 3), 'ok');
      assert.equal(set('CANCELLED', 4), 'ok');
      assert.equal(db.scalar(`select cancelled_at = ${at(4)} from enrollments where id = '${id}'`), 't');
      assert.equal(set('ACTIVE', 5), 'invalid_transition');
      assert.equal(set('EXPIRED', 5), 'invalid_transition');
      assert.equal(db.scalar(`select enrollment_set_status('00000000-0000-4000-8000-000000000000', 'ACTIVE', ${at(5)})`), 'not_found');
      assert.equal(db.scalar(`select outcome from enrollment_admin_grant('${user}', '${c}', '${admin}', null, null, ${at(6)})`), 'created', 'depois de cancelada, libera-se outra');
      void day;
    });
  });
});
