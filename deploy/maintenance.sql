-- Manutenção periódica do banco da Academy (rodar por cron, ex.: diariamente; ver docs/DEPLOYMENT.md):
--   docker compose -f deploy/docker-compose.prod.yml exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f - < deploy/maintenance.sql
-- Remove só o que não tem mais utilidade nem valor de auditoria. NÃO toca em audit_logs (imutável), pedidos, pagamentos,
-- eventos de webhook, certificados, matrículas, mensagens de suporte nem usuários.
BEGIN;

-- Tokens de confirmação de e-mail e de redefinição de senha: vencidos ou usados há mais de 30 dias.
DELETE FROM auth_tokens
 WHERE (expires_at < now() - interval '30 days')
    OR (used_at IS NOT NULL AND used_at < now() - interval '30 days');

-- Sessões (refresh tokens) vencidas ou revogadas há mais de 30 dias.
DELETE FROM user_sessions
 WHERE (expires_at < now() - interval '30 days')
    OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '30 days');

COMMIT;
