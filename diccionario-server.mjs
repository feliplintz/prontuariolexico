#!/usr/bin/env node
import { spawn, execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LAN_FLAG = process.argv.includes('--lan');
const HOST = process.env.HOST || (LAN_FLAG ? '0.0.0.0' : '127.0.0.1');
const PORT = Number(process.env.PORT || 8765);
const DICCIONARIO_PIN = String(process.env.DICCIONARIO_PIN || '').trim();
const SESSION_COOKIE_NAME = 'diccionario_session';
const SESSION_SECRET = process.env.DICCIONARIO_SESSION_SECRET ||
  (DICCIONARIO_PIN
    ? crypto.createHash('sha256').update(`diccionario-pin-v1:${DICCIONARIO_PIN}`).digest('hex')
    : '');
const HTML_FILE = path.join(__dirname, 'prontuario_jur_dico.html');
const DATA_FILE = process.env.DICCIONARIO_DATA_FILE
  ? path.resolve(process.env.DICCIONARIO_DATA_FILE)
  : path.join(__dirname, 'diccionario-data.json');
const ISOLATED_CWD = path.join(os.tmpdir(), 'diccionario-agy-cwd');

const STATIC_ASSETS = new Map([
  ['/styles.css', { file: path.join(__dirname, 'styles.css'), type: 'text/css; charset=utf-8', cache: 'public, max-age=3600' }],
  ['/manifest.webmanifest', { file: path.join(__dirname, 'manifest.webmanifest'), type: 'application/manifest+json; charset=utf-8', cache: 'public, max-age=3600' }],
  ['/sw.js', { file: path.join(__dirname, 'sw.js'), type: 'application/javascript; charset=utf-8', cache: 'no-cache', swHeader: true }],
  ['/assets/icon.svg', { file: path.join(__dirname, 'assets', 'icon.svg'), type: 'image/svg+xml', cache: 'public, max-age=86400' }],
  ['/assets/icon-180.png', { file: path.join(__dirname, 'assets', 'icon-180.png'), type: 'image/png', cache: 'public, max-age=86400' }],
  ['/assets/icon-192.png', { file: path.join(__dirname, 'assets', 'icon-192.png'), type: 'image/png', cache: 'public, max-age=86400' }],
  ['/assets/icon-512.png', { file: path.join(__dirname, 'assets', 'icon-512.png'), type: 'image/png', cache: 'public, max-age=86400' }]
]);

const TURN_TIMEOUT_MS = 35000;
const MAX_TURNS_PER_WORKER = 20;
const IDLE_RECYCLE_MS = 25 * 60 * 1000;
const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

// Asegurar PATH completo aunque se lance desde Finder / launchd
const EXTRA_BIN_DIRS = [
  path.join(os.homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin'
];

function buildExtendedPath() {
  const current = (process.env.PATH || '').split(':').filter(Boolean);
  const merged = [...EXTRA_BIN_DIRS, ...current];
  return Array.from(new Set(merged)).join(':');
}

function resolveAgyBinary() {
  if (process.env.AGY_BIN && fs.existsSync(process.env.AGY_BIN)) {
    return process.env.AGY_BIN;
  }
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy'
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return 'agy';
}

const AGY_BIN = resolveAgyBinary();
const EXTENDED_ENV = {
  ...process.env,
  PATH: buildExtendedPath(),
  NO_COLOR: '1'
};

// =========================================================================
// UTILIDADES DE TEXTO Y PARSEO JSON DEFENSIVO
// =========================================================================
function stripAnsi(str) {
  return String(str || '').replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g, '');
}

function normalizeKey(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[.,;:!?¡¿]+$/g, '')
    .replace(/\s+/g, ' ');
}

function capitalizeFirst(str) {
  const clean = String(str || '').trim();
  if (!clean) return '';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function deduplicateStrings(arr) {
  const seen = new Set();
  const result = [];
  for (const entry of arr) {
    if (typeof entry !== 'string') continue;
    const clean = entry
      .trim()
      .replace(/^[-•*\d.)\s]+/, '')
      .replace(/[.;,]+$/g, '')
      .replace(/^["«']+|["»']+$/g, '')
      .replace(/[.;,]+$/g, '')
      .trim();
    const key = normalizeKey(clean);
    if (clean && !seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }
  return result;
}

function extractBalancedJsonBlocks(text) {
  const blocks = [];
  for (let start = 0; start < text.length; start++) {
    const openCh = text[start];
    if (openCh !== '{' && openCh !== '[') continue;
    const closeCh = openCh === '{' ? '}' : ']';

    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
      } else {
        if (ch === '"') {
          inString = true;
        } else if (ch === openCh) {
          depth++;
        } else if (ch === closeCh) {
          depth--;
          if (depth === 0) {
            blocks.push(text.slice(start, i + 1));
            break;
          }
        }
      }
    }
  }
  return blocks;
}

function parseDefensiveJSON(rawText) {
  const fence = '```';
  const text = String(rawText || '').trim();
  if (!text) throw new Error('Respuesta vacía de Antigravity');

  const candidates = [];
  if (text.includes(fence)) {
    const fenceRegex = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
    let match;
    while ((match = fenceRegex.exec(text)) !== null) {
      if (match[1] && match[1].trim()) candidates.push(match[1].trim());
    }
    const stripped = text
      .replace(/```(?:json)?\s*/gi, '')
      .replace(/\s*```/g, '')
      .trim();
    if (stripped) candidates.push(stripped);
  } else {
    candidates.push(text);
  }

  for (const cand of candidates) {
    try {
      return JSON.parse(cand);
    } catch (_) {
      // continuar con extracción balanceada
    }
  }

  let fallbackParsed = null;
  for (const cand of candidates) {
    for (const block of extractBalancedJsonBlocks(cand)) {
      try {
        const parsed = JSON.parse(block);
        if (
          parsed &&
          typeof parsed === 'object' &&
          (Array.isArray(parsed) ||
            'synonyms' in parsed ||
            'sinonimos' in parsed ||
            'sinónimos' in parsed ||
            'equivalencias' in parsed ||
            'expression' in parsed)
        ) {
          return parsed;
        }
        if (fallbackParsed === null) fallbackParsed = parsed;
      } catch (_) {
        // probar siguiente bloque
      }
    }
  }

  if (fallbackParsed !== null) return fallbackParsed;
  throw new Error('Respuesta de Antigravity con formato inválido');
}

function extractSynonymsList(parsed) {
  if (Array.isArray(parsed)) return deduplicateStrings(parsed);
  if (!parsed || typeof parsed !== 'object') return [];

  for (const key of ['synonyms', 'sinonimos', 'sinónimos', 'equivalencias', 'alternativas', 'options', 'items']) {
    if (Array.isArray(parsed[key])) return deduplicateStrings(parsed[key]);
  }

  const arrays = Object.values(parsed).filter(
    v => Array.isArray(v) && v.some(el => typeof el === 'string')
  );
  if (arrays.length === 1) return deduplicateStrings(arrays[0]);
  return [];
}

// =========================================================================
// LISTADO Y ORDENAMIENTO DE MODELOS DE ANTIGRAVITY (`agy models`)
// =========================================================================
let cachedModels = null;
let cachedModelsAt = 0;

function rankAgyModel(id) {
  const lower = id.toLowerCase();
  const isOrchestrator = lower.includes('orchestrator');
  const isFlash = lower.includes('flash');
  const isLow = lower.endsWith('-low') || lower.includes('-low-');
  const isMedium = lower.endsWith('-medium') || lower.includes('-medium-');
  const isGemini = lower.startsWith('gemini-');

  let tier = 5;
  if (isOrchestrator) tier = 6;
  else if (isFlash && isLow) tier = 0;
  else if (isFlash && isMedium) tier = 1;
  else if (isGemini && isLow) tier = 2;
  else if (isLow) tier = 3;
  else if (isMedium) tier = 4;

  return { tier, isGemini: isGemini ? 0 : 1 };
}

function parseAgyModelsOutput(raw) {
  const clean = stripAnsi(raw).replace(/\r/g, '\n');
  const lines = clean.split('\n');
  const seen = new Set();
  const models = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('Fetching available models')) continue;
    const match = trimmed.match(/^([a-z0-9][a-z0-9._-]{2,})(?:\t+|\s{2,})(.+)$/i);
    if (!match) continue;
    const id = match[1].trim();
    const label = match[2].trim();
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, label });
  }

  models.sort((a, b) => {
    const ra = rankAgyModel(a.id);
    const rb = rankAgyModel(b.id);
    if (ra.tier !== rb.tier) return ra.tier - rb.tier;
    if (ra.isGemini !== rb.isGemini) return ra.isGemini - rb.isGemini;
    return a.id.localeCompare(b.id);
  });

  return models;
}

function listAgyModels(forceRefresh = false) {
  if (!forceRefresh && cachedModels && Date.now() - cachedModelsAt < MODELS_CACHE_TTL_MS) {
    return Promise.resolve(cachedModels);
  }

  return new Promise((resolve, reject) => {
    execFile(
      AGY_BIN,
      ['models'],
      { env: EXTENDED_ENV, timeout: 15000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stripAnsi(stderr || err.message || '').trim();
          reject(new Error(detail || 'No se pudo ejecutar agy models'));
          return;
        }
        const parsed = parseAgyModelsOutput(stdout || stderr);
        if (parsed.length === 0) {
          reject(new Error('No se encontraron modelos disponibles en Antigravity'));
          return;
        }
        cachedModels = parsed;
        cachedModelsAt = Date.now();
        resolve(parsed);
      }
    );
  });
}

// =========================================================================
// WORKER PERSISTENTE `agy --input-format stream-json --output-format stream-json`
// =========================================================================
class AgyStreamWorker {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.model = null;
    this.turns = 0;
    this.idleTimer = null;
    this.stderrTail = '';
    this.activeTurn = null;
    this.queue = [];
    this.processing = false;
  }

  ensureIsolatedCwd() {
    fs.mkdirSync(ISOLATED_CWD, { recursive: true });
  }

  isWarmFor(model) {
    return Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null && this.model === model);
  }

  touchIdleTimer() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.activeTurn && this.queue.length === 0) {
        this.dispose('idle');
      }
    }, IDLE_RECYCLE_MS);
    this.idleTimer.unref?.();
  }

  dispose(reason = 'reset') {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const proc = this.proc;
    this.proc = null;
    this.model = null;
    this.turns = 0;

    if (this.rl) {
      try {
        this.rl.close();
      } catch (_) {}
      this.rl = null;
    }

    if (proc && proc.exitCode === null) {
      try {
        proc.stdin.end();
      } catch (_) {}
      try {
        proc.kill('SIGTERM');
      } catch (_) {}
      const killTimer = setTimeout(() => {
        if (proc.exitCode === null) {
          try {
            proc.kill('SIGKILL');
          } catch (_) {}
        }
      }, 1000);
      killTimer.unref?.();
    }

    if (this.activeTurn) {
      const turn = this.activeTurn;
      this.activeTurn = null;
      clearTimeout(turn.timer);
      if (turn.onAbort && turn.signal) {
        turn.signal.removeEventListener('abort', turn.onAbort);
      }
      const err = new Error(reason === 'aborted' ? 'Solicitud cancelada' : `Worker reiniciado (${reason})`);
      err.code = reason === 'aborted' ? 'ABORTED' : 'WORKER_CLOSED';
      turn.reject(err);
    }
  }

  spawnForModel(model) {
    this.dispose('switch');
    this.ensureIsolatedCwd();
    this.stderrTail = '';
    this.model = model;
    this.turns = 0;

    const args = [
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--model', model,
      '--mode', 'plan',
      '--disable-slash-commands'
    ];

    const proc = spawn(AGY_BIN, args, {
      cwd: ISOLATED_CWD,
      env: EXTENDED_ENV,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    this.proc = proc;
    this.rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });

    proc.stderr.on('data', chunk => {
      const text = stripAnsi(chunk.toString('utf8'));
      this.stderrTail = (this.stderrTail + text).slice(-1500);
    });

    this.rl.on('line', line => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (_) {
        return;
      }

      if (msg.event === 'result' && this.activeTurn) {
        const turn = this.activeTurn;
        this.activeTurn = null;
        clearTimeout(turn.timer);
        if (turn.onAbort && turn.signal) {
          turn.signal.removeEventListener('abort', turn.onAbort);
        }

        const res = msg.result || {};
        this.turns++;
        this.touchIdleTimer();

        if (res.status && res.status !== 'SUCCESS') {
          const errMsg = res.error || `Antigravity respondió con estado ${res.status}`;
          turn.reject(new Error(errMsg));
        } else {
          turn.resolve({
            response: String(res.response || '').trim(),
            durationMs: Math.round(Date.now() - turn.startedAt),
            turns: this.turns
          });
        }

        if (this.turns >= MAX_TURNS_PER_WORKER) {
          this.dispose('recycle');
        }
      }
    });

    proc.on('error', err => {
      if (this.proc === proc) {
        const active = this.activeTurn;
        this.activeTurn = null;
        if (active) {
          clearTimeout(active.timer);
          if (active.onAbort && active.signal) {
            active.signal.removeEventListener('abort', active.onAbort);
          }
          active.reject(new Error(`No se pudo iniciar agy: ${err.message}`));
        }
        this.dispose('spawn_error');
      }
    });

    proc.on('exit', (code, sig) => {
      if (this.proc === proc) {
        const tail = this.stderrTail.trim();
        const active = this.activeTurn;
        this.activeTurn = null;
        this.proc = null;
        this.model = null;
        this.turns = 0;
        if (active) {
          clearTimeout(active.timer);
          if (active.onAbort && active.signal) {
            active.signal.removeEventListener('abort', active.onAbort);
          }
          const detail = tail.includes('authentication required')
            ? 'Sesión de Antigravity expirada. Ejecuta "agy" en la terminal para iniciar sesión.'
            : tail || `El proceso agy finalizó inesperadamente (código ${code ?? sig})`;
          active.reject(new Error(detail));
        }
      }
    });

    this.touchIdleTimer();
  }

  warmup(model) {
    if (!model) return;
    if (this.activeTurn || this.queue.length > 0) return;
    if (!this.isWarmFor(model)) {
      this.spawnForModel(model);
    }
  }

  ask(prompt, model, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        const abortErr = new Error('Solicitud cancelada');
        abortErr.code = 'ABORTED';
        reject(abortErr);
        return;
      }

      const job = { prompt, model, signal, resolve, reject, cancelled: false };

      if (signal) {
        job.onQueueAbort = () => {
          job.cancelled = true;
          const idx = this.queue.indexOf(job);
          if (idx !== -1) {
            this.queue.splice(idx, 1);
            const abortErr = new Error('Solicitud cancelada');
            abortErr.code = 'ABORTED';
            reject(abortErr);
          }
        };
        signal.addEventListener('abort', job.onQueueAbort, { once: true });
      }

      this.queue.push(job);
      this.drainQueue();
    });
  }

  async drainQueue() {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.queue.length > 0) {
        const job = this.queue.shift();
        if (job.signal && job.onQueueAbort) {
          job.signal.removeEventListener('abort', job.onQueueAbort);
        }
        if (job.cancelled || (job.signal && job.signal.aborted)) {
          const abortErr = new Error('Solicitud cancelada');
          abortErr.code = 'ABORTED';
          job.reject(abortErr);
          continue;
        }

        try {
          const res = await this.executeSingleTurn(job);
          job.resolve(res);
        } catch (err) {
          job.reject(err);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  executeSingleTurn(job) {
    return new Promise((resolve, reject) => {
      if (!this.isWarmFor(job.model)) {
        this.spawnForModel(job.model);
      }

      const startedAt = Date.now();
      const timer = setTimeout(() => {
        if (this.activeTurn && this.activeTurn.startedAt === startedAt) {
          const err = new Error(`Tiempo de espera agotado (${Math.round(TURN_TIMEOUT_MS / 1000)} s)`);
          err.code = 'TIMEOUT';
          const turn = this.activeTurn;
          this.activeTurn = null;
          if (turn.onAbort && turn.signal) {
            turn.signal.removeEventListener('abort', turn.onAbort);
          }
          this.dispose('timeout');
          turn.reject(err);
        }
      }, TURN_TIMEOUT_MS);

      const onAbort = () => {
        if (this.activeTurn && this.activeTurn.startedAt === startedAt) {
          this.dispose('aborted');
        }
      };

      if (job.signal) {
        job.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.activeTurn = { resolve, reject, timer, startedAt, signal: job.signal, onAbort };

      const envelope = JSON.stringify({
        event: 'user',
        message: { content: job.prompt }
      });

      try {
        this.proc.stdin.write(envelope + '\n');
      } catch (writeErr) {
        clearTimeout(timer);
        if (job.signal) job.signal.removeEventListener('abort', onAbort);
        this.activeTurn = null;
        this.dispose('write_error');
        reject(new Error('Error enviando consulta a Antigravity'));
      }
    });
  }
}

const worker = new AgyStreamWorker();

// =========================================================================
// CONSTRUCCIÓN DE PROMPTS (IDÉNTICOS A LA LÓGICA EDITORIAL DEL DICCIONARIO)
// =========================================================================
function buildPromptForRequest(body) {
  const mode = body.mode;
  const noToolsPreamble =
    'NO uses ninguna herramienta ni leas archivos. Responde directamente en un único bloque JSON válido, sin explicaciones ni texto adicional.\n\n';

  if (mode === 'expr') {
    const expr = String(body.expression || '').trim();
    if (!expr) throw new Error('Escribe una expresión.');
    return {
      prompt:
        noToolsPreamble +
        'Eres un lexicógrafo jurídico experto en español formal, forense y doctrinal.\n' +
        `Expresión típica: "${expr}".\n` +
        'Devuelve EXCLUSIVAMENTE un objeto JSON válido con la estructura exacta {"synonyms":["...", ...]}.\n' +
        'Incluye entre 8 y 10 equivalencias breves en español formal y jurídico, directamente sustituibles, sin frases largas ni explicaciones.',
      fallbackExpression: capitalizeFirst(expr)
    };
  }

  if (mode === 'idea') {
    const idea = String(body.idea || '').trim();
    if (!idea) throw new Error('Describe la relación lógica o matiz.');
    return {
      prompt:
        noToolsPreamble +
        'Eres un especialista en retórica jurídica, redacción forense y conectores discursivos en español.\n' +
        'REGLA ESTRICTA: NUNCA redactes ni desarrolles la idea del usuario.\n' +
        `Relación lógica o matiz descrito por el usuario:\n"""${idea}"""\n\n` +
        'Devuelve EXCLUSIVAMENTE un objeto JSON válido con la estructura exacta {"expression":"...","synonyms":["...", ...]}.\n' +
        '- "expression": conector o locución breve reutilizable (1 a 4 palabras máximo) con mayúscula inicial.\n' +
        '- "synonyms": 8 a 10 equivalencias formales o jurídicas breves que cumplan esa misma función.',
      fallbackExpression: ''
    };
  }

  if (mode === 'more') {
    const expr = String(body.expression || '').trim();
    const existing = Array.isArray(body.existingSynonyms) ? body.existingSynonyms : [];
    if (!expr) throw new Error('Expresión inválida.');
    return {
      prompt:
        noToolsPreamble +
        'Eres un lexicógrafo jurídico en español formal, forense y doctrinal.\n' +
        `Expresión típica: "${expr}".\n` +
        `Equivalencias ya existentes (PROHIBIDO repetirlas): ${JSON.stringify(existing)}.\n` +
        'Devuelve EXCLUSIVAMENTE un objeto JSON válido {"synonyms":["...", ...]} con 5 a 7 equivalencias formales/jurídicas NUEVAS y breves.',
      fallbackExpression: capitalizeFirst(expr)
    };
  }

  throw new Error('Modo de consulta no soportado.');
}

// =========================================================================
// PERSISTENCIA ATÓMICA EN DISCO (`diccionario-data.json`)
// =========================================================================
function readPersistedState() {
  try {
    if (!fs.existsSync(DATA_FILE)) return null;
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    if (!raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (err) {
    console.error('[Diccionario] Error leyendo diccionario-data.json:', err.message);
    return null;
  }
}

function writePersistedState(stateObj) {
  const payload = {
    version: 2,
    updatedAt: new Date().toISOString(),
    customItems: Array.isArray(stateObj.customItems) ? stateObj.customItems : [],
    presetOverrides:
      stateObj.presetOverrides && typeof stateObj.presetOverrides === 'object' && !Array.isArray(stateObj.presetOverrides)
        ? stateObj.presetOverrides
        : {},
    favorites: Array.isArray(stateObj.favorites) ? stateObj.favorites : [],
    expressionOrder: Array.isArray(stateObj.expressionOrder)
      ? stateObj.expressionOrder.filter(id => typeof id === 'string' && id.trim())
      : [],
    deletedPresetIds: Array.isArray(stateObj.deletedPresetIds)
      ? stateObj.deletedPresetIds.filter(id => typeof id === 'string' && id.trim())
      : [],
    selectedModel: typeof stateObj.selectedModel === 'string' ? stateObj.selectedModel.trim() : ''
  };

  const tmpFile = `${DATA_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
  return payload;
}

// =========================================================================
// AUTENTICACIÓN OPCIONAL POR PIN (SOLO SI DICCIONARIO_PIN ESTÁ DEFINIDO)
// =========================================================================
const authFailTracker = new Map();
const AUTH_WINDOW_MS = 5 * 60 * 1000;
const AUTH_MAX_FAILS = 10;

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function makeSessionToken() {
  return crypto.createHmac('sha256', SESSION_SECRET).update('diccionario-auth-ok').digest('hex');
}

function parseCookies(cookieHeader) {
  const map = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  }
  return map;
}

function isRequestAuthenticated(req) {
  if (!DICCIONARIO_PIN) return true;
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return false;
  return timingSafeEqualStr(token, makeSessionToken());
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function isRateLimited(ip) {
  const now = Date.now();
  const entry = authFailTracker.get(ip);
  if (!entry) return false;
  if (now - entry.firstAt > AUTH_WINDOW_MS) {
    authFailTracker.delete(ip);
    return false;
  }
  return entry.count >= AUTH_MAX_FAILS;
}

function recordAuthFailure(ip) {
  const now = Date.now();
  const entry = authFailTracker.get(ip);
  if (!entry || now - entry.firstAt > AUTH_WINDOW_MS) {
    authFailTracker.set(ip, { count: 1, firstAt: now });
  } else {
    entry.count++;
  }
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const list of Object.values(nets)) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        out.push(iface.address);
      }
    }
  }
  return out;
}

// =========================================================================
// SERVIDOR HTTP (LOCAL, LAN O VPS 24/7)
// =========================================================================
function sendJson(res, status, data, extraHeaders = {}) {
  if (res.writableEnded) return;
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Cuerpo de solicitud demasiado grande'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error('JSON de solicitud inválido'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${HOST}:${PORT}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/prontuario_jur_dico.html' || pathname === '/index.html')) {
      const html = fs.readFileSync(HTML_FILE, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && STATIC_ASSETS.has(pathname)) {
      const asset = STATIC_ASSETS.get(pathname);
      if (!fs.existsSync(asset.file)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const headers = {
        'Content-Type': asset.type,
        'Cache-Control': asset.cache
      };
      if (asset.swHeader) headers['Service-Worker-Allowed'] = '/';
      res.writeHead(200, headers);
      res.end(fs.readFileSync(asset.file));
      return;
    }

    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && pathname === '/api/health') {
      const authed = isRequestAuthenticated(req);
      const base = {
        ok: true,
        mode: 'antigravity',
        authRequired: Boolean(DICCIONARIO_PIN),
        authenticated: authed
      };
      if (authed) {
        base.agyBin = AGY_BIN;
        base.workerWarm = Boolean(worker.proc && worker.proc.exitCode === null);
        base.activeModel = worker.model || null;
      }
      sendJson(res, 200, base);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth') {
      if (!DICCIONARIO_PIN) {
        sendJson(res, 200, { ok: true, authRequired: false });
        return;
      }
      const ip = getClientIp(req);
      if (isRateLimited(ip)) {
        sendJson(res, 429, { error: 'Demasiados intentos. Espera unos minutos.' });
        return;
      }
      const body = await readJsonBody(req);
      const provided = String(body.pin || '').trim();
      if (!timingSafeEqualStr(provided, DICCIONARIO_PIN)) {
        recordAuthFailure(ip);
        sendJson(res, 401, { error: 'Clave incorrecta' });
        return;
      }
      authFailTracker.delete(ip);
      const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
      const cookieParts = [
        `${SESSION_COOKIE_NAME}=${encodeURIComponent(makeSessionToken())}`,
        'HttpOnly',
        'SameSite=Lax',
        'Path=/',
        'Max-Age=2592000'
      ];
      if (isHttps) cookieParts.push('Secure');
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieParts.join('; ') });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0` }
      );
      return;
    }

    // Proteger todos los demás endpoints /api/* cuando DICCIONARIO_PIN esté activo
    if (pathname.startsWith('/api/') && !isRequestAuthenticated(req)) {
      sendJson(res, 401, { error: 'Autenticación requerida' });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/models') {
      const force = urlObj.searchParams.get('refresh') === '1';
      try {
        const models = await listAgyModels(force);
        sendJson(res, 200, { models });
      } catch (err) {
        sendJson(res, 502, { error: err.message || 'Error al cargar modelos de Antigravity' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/warmup') {
      const body = await readJsonBody(req);
      const model = String(body.model || '').trim();
      if (model) {
        worker.warmup(model);
      }
      sendJson(res, 200, { ok: true, model: model || null });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      const state = readPersistedState();
      sendJson(res, 200, { exists: Boolean(state), state });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/state') {
      const body = await readJsonBody(req, 5 * 1024 * 1024);
      const saved = writePersistedState(body);
      sendJson(res, 200, { ok: true, updatedAt: saved.updatedAt });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/generate') {
      const body = await readJsonBody(req);
      const model = String(body.model || '').trim();
      if (!model) {
        sendJson(res, 400, { error: 'Selecciona un modelo de Antigravity en Configuración.' });
        return;
      }

      let built;
      try {
        built = buildPromptForRequest(body);
      } catch (valErr) {
        sendJson(res, 400, { error: valErr.message });
        return;
      }

      const abortCtrl = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) {
          abortCtrl.abort();
        }
      });

      try {
        const result = await worker.ask(built.prompt, model, abortCtrl.signal);
        const parsed = parseDefensiveJSON(result.response);
        const synonyms = extractSynonymsList(parsed);

        if (body.mode === 'idea') {
          const rawExpr = String(parsed?.expression || parsed?.conector || parsed?.label || '')
            .trim()
            .replace(/^["«']+|["»'.:;]+$/g, '');
          if (!rawExpr || synonyms.length === 0) {
            sendJson(res, 502, { error: 'No se pudo identificar el conector' });
            return;
          }
          sendJson(res, 200, {
            expression: capitalizeFirst(rawExpr),
            synonyms,
            meta: { model, durationMs: result.durationMs, turns: result.turns }
          });
          return;
        }

        if (body.mode === 'expr' && synonyms.length === 0) {
          sendJson(res, 502, { error: 'Sin equivalencias válidas' });
          return;
        }

        sendJson(res, 200, {
          expression: built.fallbackExpression,
          synonyms,
          meta: { model, durationMs: result.durationMs, turns: result.turns }
        });
      } catch (err) {
        if (err && err.code === 'ABORTED') {
          sendJson(res, 499, { error: 'Solicitud cancelada' });
          return;
        }
        const status = err && err.code === 'TIMEOUT' ? 504 : 502;
        console.error('[Diccionario][Antigravity] Error:', err.message);
        sendJson(res, status, { error: err.message || 'Error al consultar Antigravity' });
      }
      return;
    }

    sendJson(res, 404, { error: 'Ruta no encontrada' });
  } catch (err) {
    console.error('[Diccionario] Error inesperado:', err);
    sendJson(res, 500, { error: err.message || 'Error interno del servidor local' });
  }
});

function shutdown() {
  worker.dispose('shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref?.();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Permitir importar utilidades en tests sin levantar el servidor
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  server.listen(PORT, HOST, () => {
    console.log(`Diccionario (puente Antigravity) activo en http://${HOST}:${PORT}`);
    if (HOST === '0.0.0.0') {
      const ips = getLanAddresses();
      for (const ip of ips) {
        console.log(`Acceso en red local (iPad/iPhone): http://${ip}:${PORT}`);
      }
    }
    console.log(`Protección PIN: ${DICCIONARIO_PIN ? 'ACTIVA' : 'desactivada (solo uso local)'}`);
    console.log(`CLI agy: ${AGY_BIN}`);
    console.log(`Datos persistentes: ${DATA_FILE}`);
  });
}

export { AgyStreamWorker, parseAgyModelsOutput, parseDefensiveJSON, extractSynonymsList, buildPromptForRequest };
