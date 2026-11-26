#!/usr/bin/env bash
set -euo pipefail

# Instalador rápido para desplegar Diccionario + Antigravity CLI (agy) 24/7 en un VPS Ubuntu/Debian.
# Uso en tu servidor Linux:
#   chmod +x deploy/setup-vps.sh
#   DICCIONARIO_PIN="tu-clave-secreta" ./deploy/setup-vps.sh

APP_DIR="${APP_DIR:-$HOME/diccionario}"
PORT="${PORT:-8765}"
PIN="${DICCIONARIO_PIN:-}"

if [[ -z "$PIN" ]]; then
  read -r -s -p "Define una clave personal (DICCIONARIO_PIN) para proteger tu Diccionario 24/7: " PIN
  echo ""
fi

if [[ -z "$PIN" ]]; then
  echo "Error: debes definir una clave personal antes de exponer el servidor."
  exit 1
fi

echo "1/4 Verificando Node.js..."
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js no está instalado. Instálalo primero (Node 20+ recomendado), por ejemplo:"
  echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs"
  exit 1
fi
node -v

echo "2/4 Verificando Antigravity CLI (agy)..."
export PATH="$HOME/.local/bin:$PATH"
if ! command -v agy >/dev/null 2>&1; then
  echo "Instalando Antigravity CLI..."
  curl -fsSL https://antigravity.google/cli/install.sh | bash
fi
which agy

echo "3/4 Autenticación de agy vía Remote SSH OAuth..."
echo "Si aún no iniciaste sesión en este servidor, ejecutaremos 'agy models'."
echo "Cuando pida iniciar sesión, copia la URL en el navegador de tu Mac y pega el código de vuelta."
if ! agy models >/dev/null 2>&1; then
  agy
fi

echo "4/4 Configurando servicio systemd de usuario..."
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/diccionario.service" <<EOF
[Unit]
Description=Diccionario - Puente 24/7 con Antigravity (agy)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
Environment=HOST=127.0.0.1
Environment=PORT=${PORT}
Environment=DICCIONARIO_PIN=${PIN}
Environment=DICCIONARIO_DATA_FILE=${APP_DIR}/diccionario-data.json
Environment=PATH=${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$(command -v node) ${APP_DIR}/diccionario-server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now diccionario.service
loginctl enable-linger "$USER" 2>/dev/null || true

echo ""
echo "✓ Diccionario corriendo en http://127.0.0.1:${PORT}"
echo "  Estado: systemctl --user status diccionario.service"
echo "  Logs:   journalctl --user -u diccionario.service -f"
echo ""
echo "Siguiente paso (HTTPS obligatorio para PWA en iPad/iPhone):"
echo "  - Con dominio propio: instala Caddy y usa deploy/Caddyfile"
echo "  - Sin dominio propio: usa Tailscale Serve ('tailscale serve --bg http://127.0.0.1:${PORT}') o Cloudflare Tunnel."
