#!/usr/bin/env bash
# Teste de restauração: restaura um dump (não cifrado) num banco TEMPORÁRIO e confere o conteúdo. Um backup que nunca foi
# restaurado não é backup. Rode periodicamente (ex.: todo mês) e depois de mudanças grandes.
#
# Uso: deploy/restore-test.sh /caminho/academy-AAAAMMDDTHHMMSSZ.dump
# Variáveis (opcionais): PSQL_CMD / PG_RESTORE_CMD / CREATEDB_CMD / DROPDB_CMD para apontar para um PostgreSQL específico
# (por padrão usa os clientes do PATH com as variáveis PGHOST, PGPORT, PGUSER, PGPASSWORD). Se o dump estiver cifrado,
# decifre antes com gpg. NUNCA aponte para o banco de produção: o script cria e apaga um banco próprio.
set -euo pipefail

DUMP="${1:?uso: restore-test.sh <arquivo.dump>}"
[ -s "$DUMP" ] || { echo "arquivo inexistente ou vazio: $DUMP" >&2; exit 2; }

TMPDB="restore_test_$(date -u +%Y%m%d%H%M%S)_$$"
CREATEDB_CMD="${CREATEDB_CMD:-createdb}"
DROPDB_CMD="${DROPDB_CMD:-dropdb}"
PG_RESTORE_CMD="${PG_RESTORE_CMD:-pg_restore}"
PSQL_CMD="${PSQL_CMD:-psql}"

cleanup() { $DROPDB_CMD --if-exists "$TMPDB" > /dev/null 2>&1 || true; }
trap cleanup EXIT

$CREATEDB_CMD "$TMPDB"
$PG_RESTORE_CMD --no-owner --exit-on-error -d "$TMPDB" "$DUMP"

q() { $PSQL_CMD -X -A -t -d "$TMPDB" -c "$1"; }
TABLES="$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'")"
MIGRATIONS="$(q "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL" 2>/dev/null || echo 0)"
USERS="$(q 'SELECT count(*) FROM users')"
ORDERS="$(q 'SELECT count(*) FROM orders')"
AUDIT="$(q 'SELECT count(*) FROM audit_logs')"

echo "tabelas: $TABLES | migrações aplicadas: $MIGRATIONS | usuários: $USERS | pedidos: $ORDERS | auditoria: $AUDIT"
# 28 tabelas de negócio (+ _prisma_migrations, quando o banco foi criado pelo Prisma).
if [ "$TABLES" -lt 28 ]; then
  echo "ERRO: restauração incompleta (esperava ao menos 28 tabelas)" >&2
  exit 1
fi
echo "OK: restauração conferida (banco temporário removido)"
