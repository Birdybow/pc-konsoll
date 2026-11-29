import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_DIR = path.resolve(__dirname, '..');
export const PUBLIC_DIR = path.join(PROJECT_DIR, 'public');

// Laster lokal .env (uten eksterne avhengigheter). Eksisterende miljøvariabler har forrang.
function loadDotEnv(filePath) {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ikke stopp ved lesefeil her; validering nedenfor fanger manglende verdier
  }
}

if (process.env.REMOTE_KONSOLL_SKIP_DOTENV !== '1') {
  loadDotEnv(path.join(PROJECT_DIR, '.env'));
}

export const HOST = '127.0.0.1';
export const PORT = Number(process.env.REMOTE_KONSOLL_PORT || 7779);
export const PUBLIC_ORIGIN = (process.env.REMOTE_KONSOLL_ORIGIN || '').trim().replace(/\/+$/, '');

export const VEKK_URL = (process.env.REMOTE_KONSOLL_VEKK_URL || '').trim();

export const ALLOWED_LOGINS = new Set(
  (process.env.REMOTE_KONSOLL_ALLOWED_LOGINS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);

export const DATA_DIR =
  process.env.REMOTE_KONSOLL_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'RemoteKonsoll');

export const ROOTS_FILE = process.env.REMOTE_KONSOLL_ROOTS_FILE || path.join(PROJECT_DIR, 'roots.json');
export const DEVICES_FILE = path.join(DATA_DIR, 'devices.json');
export const PENDING_PAIR_FILE = path.join(DATA_DIR, 'pending-pair.json');
export const LOCAL_ATTACH_TOKEN_FILE = path.join(DATA_DIR, 'local-attach.token');
export const AUDIT_LOG_FILE = path.join(DATA_DIR, 'audit.log');

export const COOKIE_NAME = 'rk_session';
export const SESSION_MAX_AGE_SEC = 365 * 24 * 60 * 60;
export const MAX_SESSIONS = Number(process.env.REMOTE_KONSOLL_MAX_SESSIONS || 6);
export const SCROLLBACK_MAX_BYTES = 150 * 1024;

// Kun til bruk i automatiserte tester på localhost
export const ALLOW_INSECURE_TEST_COOKIE = process.env.REMOTE_KONSOLL_TEST_MODE === '1';

export function validateConfigOrThrow() {
  const missing = [];
  if (!PUBLIC_ORIGIN) missing.push('REMOTE_KONSOLL_ORIGIN');
  if (ALLOWED_LOGINS.size === 0) missing.push('REMOTE_KONSOLL_ALLOWED_LOGINS');
  if (missing.length > 0) {
    throw new Error(
      `Mangler påkrevd konfigurasjon i .env: ${missing.join(', ')}. Kopier .env.example til .env og fyll inn dine Tailscale-verdier.`
    );
  }
}

export function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export function detectShell() {
  const candidates = [
    process.env.REMOTE_KONSOLL_SHELL,
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // fortsett til neste kandidat
    }
  }
  return 'powershell.exe';
}
