#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22.13+ не найден. Установите его с https://nodejs.org/" >&2
  exit 1
fi
node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a<22||(a===22&&b<13)){console.error('Требуется Node.js 22.13+; установлено '+process.version);process.exit(1)}"

if [[ ! -f .env ]]; then
  cp .env.example .env
fi
if grep -q 'CHANGE_ME_GENERATE_A_RANDOM_SECRET_AT_LEAST_32_CHARACTERS' .env; then
  SECRET="$(node -p "require('node:crypto').randomBytes(48).toString('hex')")"
  sed -i.bak "s/CHANGE_ME_GENERATE_A_RANDOM_SECRET_AT_LEAST_32_CHARACTERS/${SECRET}/" .env
  rm -f .env.bak
  echo 'Created a private .env and generated SESSION_SECRET.'
fi

if [[ ! -d node_modules ]]; then
  echo 'Устанавливаю npm-зависимости…'
  npm install
fi
mkdir -p logs data uploads
set -a
# Load simple KEY=value entries generated in .env.
source .env
set +a

if ! (echo >/dev/tcp/127.0.0.1/7880) >/dev/null 2>&1; then
  LIVEKIT="$ROOT/tools/livekit-server"
  if [[ ! -x "$LIVEKIT" ]]; then LIVEKIT="$(command -v livekit-server || true)"; fi
  if [[ -n "$LIVEKIT" && -x "$LIVEKIT" ]]; then
    echo 'Запускаю локальный LiveKit Server…'
    nohup "$LIVEKIT" --config config/livekit.yaml --bind 0.0.0.0 >logs/livekit.log 2>logs/livekit-error.log &
    echo $! > logs/livekit.pid
    for i in {1..20}; do
      if (echo >/dev/tcp/127.0.0.1/7880) >/dev/null 2>&1; then break; fi
      sleep 1
    done
  else
    echo 'ПРЕДУПРЕЖДЕНИЕ: livekit-server не найден. Сайт запустится без видеокомнат.'
    echo 'Поместите бинарный файл в tools/ или установите его в PATH. См. tools/README.md.'
  fi
else
  echo 'На порту 7880 уже работает LiveKit.'
fi

if [[ "${HTTPS_ENABLED:-false}" == "true" ]]; then
  CADDY="$ROOT/tools/caddy"
  if [[ ! -x "$CADDY" ]]; then CADDY="$(command -v caddy || true)"; fi
  if [[ -z "$CADDY" || ! -x "$CADDY" ]]; then echo 'HTTPS_ENABLED=true, но Caddy не найден.' >&2; exit 1; fi
  if [[ ! -f "$ROOT/Caddyfile" ]]; then echo 'Caddyfile не найден.' >&2; exit 1; fi
  nohup "$CADDY" run --config "$ROOT/Caddyfile" --adapter caddyfile >logs/caddy.log 2>logs/caddy-error.log &
  echo $! > logs/caddy.pid
  echo "HTTPS: https://${LAN_IP:-localhost}:8443"
fi

npm run check:config
if [[ "${HTTPS_ENABLED:-false}" == "true" ]]; then
  printf '\nСайт будет доступен: https://${LAN_IP}:8443\nНажмите Ctrl+C для остановки сайта.\n\n'
else
  printf '\nСайт будет доступен: http://localhost:3000\nНажмите Ctrl+C для остановки сайта.\n\n'
fi
npm start
