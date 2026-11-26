#!/bin/bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "Verificando cambios en Diccionario..."
if [[ -z "$(git status --porcelain)" ]]; then
  echo "No hay cambios nuevos para publicar."
  read -r -p "Presiona Enter para cerrar..."
  exit 0
fi

git add -A
git commit -m "Actualizar diccionario ($(date '+%Y-%m-%d %H:%M'))"
git push origin main

echo ""
echo "✓ Cambios subidos. En ~20 segundos se actualizará en:"
echo "  https://feliplintz.github.io/prontuariolexico/"
read -r -p "Presiona Enter para cerrar..."
