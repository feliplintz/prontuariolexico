# Llevar Diccionario al iPad / iPhone (Offline hoy + 24/7 con AGY)

Este proyecto soporta **dos modos complementarios** usando la misma PWA instalable en Safari (*Compartir → Añadir a pantalla de inicio*), con la misma estética editorial y sin depender de Tailwind CDN.

---

## Modo A: En tu iPad HOY MISMO (100 % offline, lejos del Mac, gratis)

### 1. Generar el paquete estático con tus palabras actuales
Desde la carpeta `prontuarioApp` en tu Mac:

```bash
node build-static.mjs
```

Esto genera la carpeta `dist/` con:
- `index.html` (incluyendo **todas tus palabras, ediciones, orden y favoritos ★** de `diccionario-data.json`, sin incluir claves privadas),
- `styles.css` (20 KB local, sin CDN),
- `manifest.webmanifest`, `sw.js` (Service Worker offline) e íconos editoriales para iOS/iPadOS.

### 2. Publicarlo con HTTPS (ejemplo rápido en GitHub Pages)
Puedes subir el contenido de `dist/` a cualquier hosting estático HTTPS (GitHub Pages, Cloudflare Pages, Netlify):
- En el **iPad / iPhone**, abre la URL en **Safari** → pulsa **Compartir** → **Añadir a pantalla de inicio**.
- Abre el ícono **Diccionario**: funciona en **modo avión / lejos del Mac** con todas tus palabras, búsqueda sin tildes, copiado de 1 toque, favoritos ★, edición, borrado, reordenamiento y creación manual.
- Cuando quieras mover tus palabras entre Mac y iPad, usa **⚙ → Respaldo → Exportar .json / Importar .json**.

### Bonus: Abrir en el iPad en tu Wi-Fi local (usando `agy` de tu Mac)
```bash
DICCIONARIO_PIN="1234" node diccionario-server.mjs --lan
```
Abre en Safari del iPad la URL `http://<IP-de-tu-Mac>:8765` que aparece en la consola.

---

## Modo B: Sitio web privado 24/7 con Gemini vía `agy` (sin depender de tu Mac)

Gracias al **Remote SSH OAuth Flow** oficial de Antigravity CLI (`agy`), puedes correr `diccionario-server.mjs` + `agy` 24/7 en cualquier **VPS Linux** (por ejemplo, **Oracle Cloud Always Free** gratis o un VPS de ~\$4/mes en Hetzner / DigitalOcean).

### Pasos en tu VPS Linux (Ubuntu / Debian)

1. **Copia la carpeta del proyecto** al servidor (sin `dist/`):
   ```bash
   scp -r prontuario_jur_dico.html diccionario-server.mjs styles.css manifest.webmanifest sw.js assets diccionario-data.json deploy usuario@TU_VPS:~/diccionario
   ```
2. **Conéctate por SSH y ejecuta el instalador**:
   ```bash
   ssh usuario@TU_VPS
   cd ~/diccionario
   chmod +x deploy/setup-vps.sh
   ./deploy/setup-vps.sh
   ```
   - El script instala `agy` (`curl -fsSL https://antigravity.google/cli/install.sh | bash`).
   - Al autenticarte por primera vez por SSH, `agy` detectará SSH y te mostrará una **URL OAuth**: ábrela en el navegador de tu Mac, inicia sesión con tu cuenta de Google/Antigravity y pega el código de vuelta en la terminal SSH.
   - El servicio `systemd` (`diccionario.service`) queda corriendo 24/7 protegido por tu `DICCIONARIO_PIN` (cookie `HttpOnly` + límite de intentos).
3. **Activa HTTPS** (obligatorio para que el Service Worker offline funcione en Safari iOS/iPadOS):
   - **Con dominio propio**: instala [Caddy](https://caddyserver.com/), edita `deploy/Caddyfile` con tu dominio y recarga Caddy (certificado Let's Encrypt automático).
   - **Sin dominio propio (100 % privado)**: instala Tailscale en el VPS y en tu iPad/iPhone, y corre en el VPS:
     ```bash
     tailscale serve --bg http://127.0.0.1:8765
     ```
     Obtendrás una URL privada `https://<tu-vps>.<tailnet>.ts.net` con HTTPS válido automático.
4. **Instala la PWA en tu iPad / iPhone**:
   - Abre tu URL HTTPS en Safari → **Compartir → Añadir a pantalla de inicio**.
   - Ingresa tu PIN una sola vez → elige tu modelo en **⚙ Antigravity** (ej. `Gemini 3.8 Flash (Low)`).
   - **Con señal**: consultas rápidas a Gemini vía `agy` 24/7 + sincronización automática en `diccionario-data.json` entre Mac, iPad y iPhone.
   - **Sin señal / modo avión**: abre al instante desde el Service Worker con todas tus palabras locales; si editas algo offline, se sincroniza automáticamente al recuperar conexión.
