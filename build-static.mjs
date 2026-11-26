#!/usr/bin/env node
/**
 * Empaqueta la PWA estática 100 % offline en ./dist/
 * Inyecta de forma segura tu diccionario-data.json actual (palabras, ediciones, orden y favoritos)
 * sin incluir claves privadas ni dependencias de CDN.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HTML_SRC = path.join(__dirname, 'prontuario_jur_dico.html');
const DATA_SRC = path.join(__dirname, 'diccionario-data.json');
const DIST_DIR = path.join(__dirname, 'dist');

const STATIC_FILES = [
  'styles.css',
  'manifest.webmanifest',
  'sw.js',
  'assets/icon.svg',
  'assets/icon-180.png',
  'assets/icon-192.png',
  'assets/icon-512.png'
];

function sanitizeSeedForStatic(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const seed = {
    version: 2,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
    customItems: Array.isArray(raw.customItems) ? raw.customItems : [],
    presetOverrides:
      raw.presetOverrides && typeof raw.presetOverrides === 'object' && !Array.isArray(raw.presetOverrides)
        ? raw.presetOverrides
        : {},
    favorites: Array.isArray(raw.favorites) ? raw.favorites : [],
    expressionOrder: Array.isArray(raw.expressionOrder) ? raw.expressionOrder : [],
    deletedPresetIds: Array.isArray(raw.deletedPresetIds) ? raw.deletedPresetIds : []
  };
  const hasAny =
    seed.customItems.length > 0 ||
    Object.keys(seed.presetOverrides).length > 0 ||
    seed.favorites.length > 0 ||
    seed.expressionOrder.length > 0 ||
    seed.deletedPresetIds.length > 0;
  return hasAny ? seed : null;
}

function escapeJsonForScriptTag(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

fs.mkdirSync(path.join(DIST_DIR, 'assets'), { recursive: true });

let html = fs.readFileSync(HTML_SRC, 'utf8');
let seedInfo = 'sin semilla previa (solo 15 expresiones precargadas)';

if (fs.existsSync(DATA_SRC)) {
  try {
    const rawData = JSON.parse(fs.readFileSync(DATA_SRC, 'utf8'));
    const seed = sanitizeSeedForStatic(rawData);
    if (seed) {
      const marker = '<!-- __DICCIONARIO_SEED__ -->';
      if (!html.includes(marker)) {
        throw new Error('Falta el marcador <!-- __DICCIONARIO_SEED__ --> en prontuario_jur_dico.html');
      }
      const scriptTag = `<script>window.__DICCIONARIO_SEED__ = ${escapeJsonForScriptTag(seed)};</script>`;
      html = html.replace(marker, scriptTag);
      seedInfo = `con semilla embebida (${seed.customItems.length} personalizadas, ${seed.favorites.length} favoritos)`;
    }
  } catch (err) {
    console.error('[build-static] Error leyendo diccionario-data.json:', err.message);
    process.exit(1);
  }
}

fs.writeFileSync(path.join(DIST_DIR, 'index.html'), html, 'utf8');
fs.writeFileSync(path.join(DIST_DIR, '.nojekyll'), '', 'utf8');

for (const rel of STATIC_FILES) {
  const src = path.join(__dirname, rel);
  const dst = path.join(DIST_DIR, rel);
  if (!fs.existsSync(src)) {
    console.error(`[build-static] Falta archivo requerido: ${rel}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

console.log(`✓ PWA estática lista en ${DIST_DIR} (${seedInfo})`);
