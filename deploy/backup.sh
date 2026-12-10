#!/usr/bin/env bash
# Backup do banco da Academy: gera um dump (formato custom do pg_dump), confere se ele é legível, aplica retenção e
# (opcional) envia uma cópia para fora do servidor. Use no cron do servidor (ver docs/DEPLOYMENT.md).
#
# Variáveis (todas opcionais):
#   BACKUP_DIR            pasta dos backups (padrão /var/backups/zinidtech-academy)
#   RETENTION_DAYS        quantos dias manter localmente (padrão 14)
#   GPG_RECIPIENT         se definido, cifra o dump com a chave pública desse destinatário (recomendado antes de enviar para fora)
#   OFFSITE_CMD           comando que recebe o caminho do arquivo final como $1 e o envia para fora do servidor
#                         (ex.: 'rclone copy "$1" remoto:zinidtech-backups/'). Se falhar, o script termina com erro.
#   DUMP_CMD              comando que escreve o dump em stdout (padrão: pg_dump dentro do container "postgres" do compose de produção)
#   COMPOSE_FILE          arquivo do compose (padrão deploy/docker-compose.prod.yml)
#   ENV_FILE              .env usado pelo compose (padrão: .env na raiz do repositório). O compose lê variáveis do .env
#                         da pasta do arquivo compose (deploy/), por isso o --env-file é sempre passado explicitamente.
# Nunca coloque senhas neste arquivo.
set -euo pipefail
umask 077

BACKUP_DIR="${BACKUP_DIR:-/var/backups/zinidtech-academy}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"
HERE="$(cd "$(dirname "$0")" && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$HERE/docker-compose.prod.yml}"
ENV_FILE="${ENV_FILE:-$HERE/../.env}"

if ! [[ "$RETENTION_DAYS" =~ ^[0-9]+$ ]] || [ "$RETENTION_DAYS" -lt 1 ]; then
  echo "RETENTION_DAYS inválido: $RETENTION_DAYS" >&2
  exit 2
fi

mkdir -p "$BACKUP_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/academy-$STAMP.dump"
TMP="$OUT.partial"
trap 'rm -f "$TMP"' EXIT

if [ -n "${DUMP_CMD:-}" ]; then
  bash -c "$DUMP_CMD" > "$TMP"
else
  # O usuário e o banco vêm das variáveis do próprio container (POSTGRES_USER / POSTGRES_DB).
  docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" exec -T postgres \
    sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner' > "$TMP"
fi

# Um dump vazio ou ilegível não conta como backup.
if [ ! -s "$TMP" ] || ! pg_restore --list "$TMP" > /dev/null 2>&1; then
  echo "ERRO: o dump gerado está vazio ou não é legível; backup NÃO realizado" >&2
  exit 1
fi
mv "$TMP" "$OUT"
FINAL="$OUT"

if [ -n "${GPG_RECIPIENT:-}" ]; then
  gpg --batch --yes --trust-model always --encrypt --recipient "$GPG_RECIPIENT" --output "$OUT.gpg" "$OUT"
  # Mantém só a versão cifrada.
  rm -f "$OUT"
  FINAL="$OUT.gpg"
fi

if [ -n "${OFFSITE_CMD:-}" ]; then
  bash -c "$OFFSITE_CMD" _ "$FINAL" || { echo "ERRO: envio para fora do servidor falhou: o backup local existe em $FINAL" >&2; exit 1; }
fi

# Retenção local (só arquivos deste script).
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'academy-*.dump' -o -name 'academy-*.dump.gpg' \) -mtime +"$RETENTION_DAYS" -delete

echo "OK: $FINAL ($(du -h "$FINAL" | cut -f1))"
