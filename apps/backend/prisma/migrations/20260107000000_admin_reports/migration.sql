-- Fase 11: números do painel administrativo.
-- Só leitura (STABLE). Recebem "agora" como parâmetro, como as demais funções, para serem testadas com data fixa.
--
-- Definições (também documentadas em docs/ADMIN.md):
--   * Venda       = pedido PAID com total > 0 (pedido gratuito vira matrícula, mas não é venda nem faturamento).
--   * Faturamento = soma de total_cents dos pedidos PAID. Pedido REFUNDED não entra; aparece em "reembolsado".
--   * Não existe data de reembolso no banco: um reembolso é atribuído à data do pagamento original (paid_at).
--   * Pagamento pendente = pedido PENDING ainda dentro do prazo (expires_at no futuro).
--   * Dias e meses seguem o horário de Brasília.

CREATE OR REPLACE FUNCTION admin_dashboard(p_now timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  SELECT jsonb_build_object(
    'generatedAt', p_now,
    'students', jsonb_build_object(
      'total',  (SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'STUDENT' AND u.status <> 'DELETED'),
      'active', (SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'STUDENT' AND u.status = 'ACTIVE'),
      'newLast30Days', (SELECT count(*) FROM users u JOIN roles r ON r.id = u.role_id
                         WHERE r.code = 'STUDENT' AND u.status <> 'DELETED' AND u.created_at > p_now - interval '30 days')
    ),
    'courses', jsonb_build_object(
      'total',     (SELECT count(*) FROM courses),
      'published', (SELECT count(*) FROM courses WHERE status = 'PUBLISHED'),
      'draft',     (SELECT count(*) FROM courses WHERE status = 'DRAFT'),
      'archived',  (SELECT count(*) FROM courses WHERE status = 'ARCHIVED')
    ),
    'enrollments', jsonb_build_object(
      'total',  (SELECT count(*) FROM enrollments),
      'active', (SELECT count(*) FROM enrollments WHERE status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > p_now)),
      'newLast30Days', (SELECT count(*) FROM enrollments WHERE started_at > p_now - interval '30 days')
    ),
    'sales', jsonb_build_object(
      'paidOrders',         (SELECT count(*) FROM orders WHERE status = 'PAID' AND total_cents > 0),
      'revenueCents',       (SELECT COALESCE(sum(total_cents), 0) FROM orders WHERE status = 'PAID' AND total_cents > 0),
      'last30DaysOrders',   (SELECT count(*) FROM orders WHERE status = 'PAID' AND total_cents > 0 AND paid_at > p_now - interval '30 days'),
      'last30DaysCents',    (SELECT COALESCE(sum(total_cents), 0) FROM orders WHERE status = 'PAID' AND total_cents > 0 AND paid_at > p_now - interval '30 days'),
      'refundedOrders',     (SELECT count(*) FROM orders WHERE status = 'REFUNDED' AND total_cents > 0),
      'refundedCents',      (SELECT COALESCE(sum(total_cents), 0) FROM orders WHERE status = 'REFUNDED' AND total_cents > 0)
    ),
    'pendingPayments', jsonb_build_object(
      'orders', (SELECT count(*) FROM orders WHERE status = 'PENDING' AND expires_at > p_now),
      'cents',  (SELECT COALESCE(sum(total_cents), 0) FROM orders WHERE status = 'PENDING' AND expires_at > p_now)
    ),
    'certificates', jsonb_build_object(
      'issued',  (SELECT count(*) FROM certificates WHERE status = 'ISSUED'),
      'revoked', (SELECT count(*) FROM certificates WHERE status = 'REVOKED')
    ),
    'topCourses', COALESCE((
      SELECT jsonb_agg(t ORDER BY (t->>'sales')::int DESC, t->>'title')
        FROM (
          SELECT jsonb_build_object(
                   'courseId', c.id, 'slug', c.slug, 'title', c.title,
                   'sales', count(*), 'revenueCents', COALESCE(sum(oi.unit_price_cents), 0)) AS t
            FROM order_items oi
            JOIN orders o  ON o.id = oi.order_id AND o.status = 'PAID' AND o.total_cents > 0
            JOIN courses c ON c.id = oi.course_id
           GROUP BY c.id, c.slug, c.title
           ORDER BY count(*) DESC, c.title
           LIMIT 5
        ) s
    ), '[]'::jsonb)
  );
$$;

-- Relatório de vendas por dia ou mês. p_to é INCLUSIVO. Devolve as linhas só dos períodos que tiveram movimento,
-- mais os totais e os cursos mais vendidos do intervalo.
CREATE OR REPLACE FUNCTION admin_sales_report(p_from date, p_to date, p_group text)
RETURNS jsonb
LANGUAGE sql
STABLE
AS $$
  WITH bounds AS (
    SELECT (p_from::timestamp AT TIME ZONE 'America/Sao_Paulo') AS t0,
           ((p_to + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo') AS t1
  ),
  sold AS (
    SELECT o.*, CASE WHEN p_group = 'month'
                     THEN to_char(o.paid_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM')
                     ELSE to_char(o.paid_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') END AS period
      FROM orders o, bounds b
     WHERE o.status IN ('PAID', 'REFUNDED') AND o.total_cents > 0
       AND o.paid_at >= b.t0 AND o.paid_at < b.t1
  )
  SELECT jsonb_build_object(
    'from', p_from, 'to', p_to, 'group', p_group,
    'rows', COALESCE((
      SELECT jsonb_agg(r ORDER BY r->>'period')
        FROM (
          SELECT jsonb_build_object(
                   'period', period,
                   'paidOrders', count(*) FILTER (WHERE status = 'PAID'),
                   'revenueCents', COALESCE(sum(total_cents) FILTER (WHERE status = 'PAID'), 0),
                   'refundedOrders', count(*) FILTER (WHERE status = 'REFUNDED'),
                   'refundedCents', COALESCE(sum(total_cents) FILTER (WHERE status = 'REFUNDED'), 0)) AS r
            FROM sold GROUP BY period
        ) g
    ), '[]'::jsonb),
    'totals', jsonb_build_object(
      'paidOrders', (SELECT count(*) FROM sold WHERE status = 'PAID'),
      'revenueCents', (SELECT COALESCE(sum(total_cents), 0) FROM sold WHERE status = 'PAID'),
      'refundedOrders', (SELECT count(*) FROM sold WHERE status = 'REFUNDED'),
      'refundedCents', (SELECT COALESCE(sum(total_cents), 0) FROM sold WHERE status = 'REFUNDED')
    ),
    'topCourses', COALESCE((
      SELECT jsonb_agg(t ORDER BY (t->>'sales')::int DESC, t->>'title')
        FROM (
          SELECT jsonb_build_object('courseId', c.id, 'slug', c.slug, 'title', c.title,
                                    'sales', count(*), 'revenueCents', COALESCE(sum(oi.unit_price_cents), 0)) AS t
            FROM order_items oi
            JOIN sold s ON s.id = oi.order_id AND s.status = 'PAID'
            JOIN courses c ON c.id = oi.course_id
           GROUP BY c.id, c.slug, c.title
           ORDER BY count(*) DESC, c.title
           LIMIT 10
        ) q
    ), '[]'::jsonb)
  );
$$;
