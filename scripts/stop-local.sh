#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_FILE="$ROOT/logs/livekit.pid"
if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    echo 'Локальный LiveKit остановлен.'
  else
    echo 'Процесс LiveKit уже остановлен.'
  fi
  rm -f "$PID_FILE"
else
  echo 'PID-файл LiveKit не найден. Если сервер запускался вручную, остановите его отдельно.'
fi

CADDY_PID_FILE="$ROOT/logs/caddy.pid"
if [[ -f "$CADDY_PID_FILE" ]]; then
  PID="$(cat "$CADDY_PID_FILE")"
  if kill -0 "$PID" 2>/dev/null; then kill "$PID"; echo 'Caddy HTTPS proxy stopped.'; fi
  rm -f "$CADDY_PID_FILE"
fi
