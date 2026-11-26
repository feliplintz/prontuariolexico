#!/bin/bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8765}"
URL="http://127.0.0.1:${PORT}"
LOG_FILE="/tmp/diccionario-server.log"

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: no se encontró Node.js en PATH."
  read -r -p "Presiona Enter para cerrar..."
  exit 1
fi

if ! curl -sf "${URL}/api/health" >/dev/null 2>&1; then
  echo "Iniciando puente local de Diccionario con Antigravity en ${URL}..."
  nohup node "${DIR}/diccionario-server.mjs" >"${LOG_FILE}" 2>&1 &
  for _ in $(seq 1 30); do
    if curl -sf "${URL}/api/health" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done
fi

if curl -sf "${URL}/api/health" >/dev/null 2>&1; then
  echo "Diccionario listo en ${URL}"
  open "${URL}"
else
  echo "No se pudo iniciar el servidor local. Revisa ${LOG_FILE}:"
  tail -n 20 "${LOG_FILE}" || true
  read -r -p "Presiona Enter para cerrar..."
  exit 1
fi
