#!/usr/bin/env bash
# Respaldo PostgreSQL (on-premise). Uso: ./infra/backup.sh [dir_destino]
set -euo pipefail
DEST="${1:-./backups}"
mkdir -p "$DEST"
TS="$(date +%Y%m%d-%H%M%S)"
FILE="$DEST/inventarios-$TS.sql.gz"
docker compose exec -T postgres pg_dump -U inventarios -d inventarios | gzip > "$FILE"
echo "Respaldo creado: $FILE"
echo "Restaurar: gunzip -c $FILE | docker compose exec -T postgres psql -U inventarios -d inventarios"
echo "Rollback de app: IMG_TAG=<tag-anterior> docker compose up -d api"
