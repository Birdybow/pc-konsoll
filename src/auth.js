import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  ALLOWED_LOGINS,
  ALLOW_INSECURE_TEST_COOKIE,
  AUDIT_LOG_FILE,
  COOKIE_NAME,
  DEVICES_FILE,
  LOCAL_ATTACH_TOKEN_FILE,
  PENDING_PAIR_FILE,
  PUBLIC_ORIGIN,
  SESSION_MAX_AGE_SEC,
  ensureDataDir,
} from './config.js';

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILS = 5;
const failedPairAttempts = new Map(); // key -> timestamps[]

function timestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  );
}

export function audit(message) {
  const line = `${timestamp()} ${message}`;
  console.log(line);
  try {
    ensureDataDir();
    fs.appendFileSync(AUDIT_LOG_FILE, line + '\n', 'utf8');
  } catch {
    // Ikke la loggfeil stoppe tjenesten
  }
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex');
}

export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  ensureDataDir();
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function loadDevices() {
  const data = readJsonFile(DEVICES_FILE, { devices: [] });
  return Array.isArray(data.devices) ? data.devices : [];
}

export function saveDevices(devices) {
  writeJsonAtomic(DEVICES_FILE, { devices });
}

export function createPendingPairCode(ttlMs = 10 * 60 * 1000) {
  const code = crypto.randomBytes(18).toString('base64url');
  const now = Date.now();
  const record = {
    codeHash: sha256Hex(code),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + ttlMs,
  };
  writeJsonAtomic(PENDING_PAIR_FILE, record);
  audit('Ny engangskode for paring opprettet (gyldig i 10 min)');
  return { code, expiresAt: record.expiresAt };
}

export function checkTailscaleUser(req) {
  const raw = req.headers['tailscale-user-login'];
  const login = (Array.isArray(raw) ? raw[0] : raw || '').trim().toLowerCase();
  if (!login) return { ok: false, login: '' };
  if (!ALLOWED_LOGINS.has(login)) return { ok: false, login };
  return { ok: true, login };
}

export function checkOrigin(req, allowedOrigins = [PUBLIC_ORIGIN]) {
  const raw = req.headers.origin;
  const origin = (Array.isArray(raw) ? raw[0] : raw || '').trim().replace(/\/+$/, '');
  if (!origin) return { ok: false, origin: '' };
  const ok = allowedOrigins.includes(origin);
  return { ok, origin };
}

export function parseCookies(req) {
  const header = req.headers.cookie;
  const out = Object.create(null);
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

const lastUsedTouch = new Map();

export function verifyDeviceCookie(req) {
  const cookies = parseCookies(req);
  const rawToken = cookies[COOKIE_NAME];
  if (!rawToken || rawToken.length < 24) {
    return { ok: false, device: null };
  }
  const tokenHash = sha256Hex(rawToken);
  const devices = loadDevices();
  let matched = null;
  for (const dev of devices) {
    if (safeEqualHex(dev.tokenHash, tokenHash)) {
      matched = dev;
    }
  }
  if (!matched) return { ok: false, device: null };

  // Oppdater lastUsedAt maks hvert 5. minutt for å unngå unødvendig diskskriving
  const now = Date.now();
  const prevTouch = lastUsedTouch.get(matched.id) || 0;
  if (now - prevTouch > 5 * 60 * 1000) {
    lastUsedTouch.set(matched.id, now);
    matched.lastUsedAt = new Date(now).toISOString();
    try {
      saveDevices(devices);
    } catch {
      // ikke kritisk
    }
  }

  return { ok: true, device: matched };
}

export function checkPairRateLimit(key) {
  const now = Date.now();
  const list = (failedPairAttempts.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  failedPairAttempts.set(key, list);
  if (list.length >= RATE_MAX_FAILS) {
    const retryAfterSec = Math.ceil((RATE_WINDOW_MS - (now - list[0])) / 1000);
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordPairFailure(key) {
  const now = Date.now();
  const list = (failedPairAttempts.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  list.push(now);
  failedPairAttempts.set(key, list);
}

export function redeemPairCode({ code, label, login }) {
  const pending = readJsonFile(PENDING_PAIR_FILE, null);
  if (!pending || typeof pending.codeHash !== 'string' || typeof pending.expiresAt !== 'number') {
    return { ok: false, reason: 'Ingen aktiv paringskode. Kjør npm run pair på PC-en.' };
  }
  if (Date.now() > pending.expiresAt) {
    try {
      fs.unlinkSync(PENDING_PAIR_FILE);
    } catch {
      // ignorer
    }
    return { ok: false, reason: 'Paringskoden er utløpt. Lag en ny på PC-en.' };
  }
  if (!code || !safeEqualHex(sha256Hex(code.trim()), pending.codeHash)) {
    return { ok: false, reason: 'Ugyldig paringskode.' };
  }

  // Engangskode: fjernes straks den er brukt
  try {
    fs.unlinkSync(PENDING_PAIR_FILE);
  } catch {
    // ignorer
  }

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const nowIso = new Date().toISOString();
  const cleanLabel = String(label || 'Mobil')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 60) || 'Mobil';

  const device = {
    id: crypto.randomBytes(6).toString('hex'),
    label: cleanLabel,
    login,
    tokenHash: sha256Hex(rawToken),
    createdAt: nowIso,
    lastUsedAt: nowIso,
  };

  const devices = loadDevices();
  devices.push(device);
  saveDevices(devices);
  audit(`Ny enhet paret: ${device.id} (${device.label}) for ${login}`);

  return { ok: true, token: rawToken, device };
}

export function buildSessionCookieHeader(rawToken) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ];
  if (!ALLOW_INSECURE_TEST_COOKIE) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function buildClearCookieHeader() {
  const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (!ALLOW_INSECURE_TEST_COOKIE) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

export function revokeDevice(id) {
  const devices = loadDevices();
  const next = devices.filter((d) => d.id !== id);
  if (next.length === devices.length) return false;
  saveDevices(next);
  audit(`Enhet tilbakekalt: ${id}`);
  return true;
}

export function revokeAllDevices() {
  const count = loadDevices().length;
  saveDevices([]);
  audit(`Alle parede enheter tilbakekalt (${count} stk)`);
  return count;
}

export function authenticateRequest(req) {
  const ts = checkTailscaleUser(req);
  if (!ts.ok) {
    return { ok: false, status: 403, code: 'TAILSCALE_FORBIDDEN', login: ts.login, device: null };
  }
  const dev = verifyDeviceCookie(req);
  if (!dev.ok) {
    return { ok: false, status: 401, code: 'DEVICE_UNPAIRED', login: ts.login, device: null };
  }
  return { ok: true, status: 200, code: 'OK', login: ts.login, device: dev.device };
}

let activeLocalAttachToken = '';

export function initLocalAttachToken() {
  ensureDataDir();
  activeLocalAttachToken = crypto.randomBytes(32).toString('hex');
  const tmp = `${LOCAL_ATTACH_TOKEN_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, activeLocalAttachToken + '\n', 'utf8');
  fs.renameSync(tmp, LOCAL_ATTACH_TOKEN_FILE);
  return activeLocalAttachToken;
}

export function readLocalAttachToken() {
  try {
    return fs.readFileSync(LOCAL_ATTACH_TOKEN_FILE, 'utf8').trim();
  } catch {
    return '';
  }
}

export function verifyLocalAttachRequest(req) {
  if (!activeLocalAttachToken) return false;

  const remote = req.socket?.remoteAddress || '';
  const isLoopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  if (!isLoopback) return false;

  // Avvis alt som kommer via Tailscale Serve / reverse proxy eller nettleser (Origin)
  if (
    req.headers['tailscale-user-login'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-forwarded-host'] ||
    req.headers.origin
  ) {
    return false;
  }

  const raw = req.headers['x-local-token'];
  const token = (Array.isArray(raw) ? raw[0] : raw || '').trim();
  return safeEqualHex(token, activeLocalAttachToken);
}
