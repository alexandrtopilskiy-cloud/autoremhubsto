#!/usr/bin/env bash
# Run from the repository root under the deployment lock.
set -euo pipefail

if ! configured=$(
  docker compose config --environment |
    awk 'BEGIN {ready = 0} /^ENCRYPTION_SECRET=./ {ready = 1} END {print ready}'
); then
  echo "!! не удалось прочитать конфигурацию Compose; серверный секрет не изменён" >&2
  exit 0
fi
if [[ "$configured" == 1 ]]; then
  echo "== секрет интеграций уже настроен"
  exit 0
fi

if ! saved=$(docker compose exec -T db psql -X -U sto -d sto -Atq -v ON_ERROR_STOP=1   -c 'SELECT EXISTS (SELECT 1 FROM "Integration")'); then
  echo "!! не удалось проверить наличие ключей интеграций; серверный секрет не изменён" >&2
  exit 0
fi
if [[ "$saved" != f ]]; then
  echo "!! в базе есть ключи интеграций; задайте прежний ENCRYPTION_SECRET в серверном .env" >&2
  exit 0
fi

secret=$(openssl rand -hex 32)
umask 077
if [[ -f .env ]]; then
  chmod 600 .env
fi
printf '\nENCRYPTION_SECRET=%s\n' "$secret" >> .env
unset secret
echo "== секрет интеграций создан на сервере"
