import fs from 'node:fs';
import path from 'node:path';
import { ROOTS_FILE } from './config.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  '__pycache__',
  '$recycle.bin',
  'system volume information',
]);

export function loadRootsConfig() {
  if (!fs.existsSync(ROOTS_FILE)) {
    throw new Error(
      `Finner ikke ${ROOTS_FILE}. Kopier roots.example.json til roots.json og legg inn dine rotmapper.`
    );
  }
  const raw = JSON.parse(fs.readFileSync(ROOTS_FILE, 'utf8'));
  const list = Array.isArray(raw.roots) ? raw.roots : [];
  return list
    .filter((r) => r && typeof r.id === 'string' && typeof r.path === 'string')
    .map((r) => ({
      id: r.id.trim(),
      label: (r.label || r.id).trim(),
      path: path.resolve(r.path),
    }));
}

export function listRootsWithSubfolders() {
  const roots = loadRootsConfig();
  return roots.map((root) => {
    let exists = false;
    let subfolders = [];
    try {
      const stat = fs.statSync(root.path);
      exists = stat.isDirectory();
      if (exists) {
        const entries = fs.readdirSync(root.path, { withFileTypes: true });
        subfolders = entries
          .filter((entry) => {
            if (!entry.isDirectory()) return false;
            const lower = entry.name.toLowerCase();
            if (entry.name.startsWith('.') || IGNORED_DIRS.has(lower)) return false;
            return true;
          })
          .map((entry) => entry.name)
          .sort((a, b) => a.localeCompare(b, 'nb', { sensitivity: 'base' }));
      }
    } catch {
      exists = false;
    }
    return {
      id: root.id,
      label: root.label,
      path: root.path,
      exists,
      subfolders,
    };
  });
}

function isInsideOrSame(basePath, targetPath) {
  const base = path.resolve(basePath).toLowerCase();
  const target = path.resolve(targetPath).toLowerCase();
  if (base === target) return true;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return target.startsWith(prefix);
}

export function resolveSafeFolder(rootId, subFolder = '') {
  const roots = loadRootsConfig();
  const root = roots.find((r) => r.id === rootId);
  if (!root) {
    return { ok: false, error: 'Ukjent rotmappe.' };
  }

  let rootReal;
  try {
    rootReal = fs.realpathSync(root.path);
    if (!fs.statSync(rootReal).isDirectory()) {
      return { ok: false, error: 'Rotmappen finnes ikke på PC-en.' };
    }
  } catch {
    return { ok: false, error: 'Rotmappen finnes ikke på PC-en.' };
  }

  const cleanSub = typeof subFolder === 'string' ? subFolder.trim() : '';
  if (!cleanSub) {
    return {
      ok: true,
      root,
      subFolder: '',
      displayName: root.label,
      fullPath: rootReal,
    };
  }

  // Kun direkte undermappe (ingen stiskilletegn eller ..)
  if (cleanSub.includes('..') || cleanSub.includes('/') || cleanSub.includes('\\') || cleanSub.includes('\0')) {
    return { ok: false, error: 'Ugyldig mappenavn.' };
  }

  const candidate = path.join(rootReal, cleanSub);
  if (!isInsideOrSame(rootReal, candidate)) {
    return { ok: false, error: 'Stien ligger utenfor godkjent rotmappe.' };
  }

  let candidateReal;
  try {
    candidateReal = fs.realpathSync(candidate);
    if (!fs.statSync(candidateReal).isDirectory()) {
      return { ok: false, error: 'Mappen finnes ikke.' };
    }
  } catch {
    return { ok: false, error: 'Mappen finnes ikke.' };
  }

  // Sikre mot symlinker som peker ut av rotmappen
  if (!isInsideOrSame(rootReal, candidateReal)) {
    return { ok: false, error: 'Mappen peker utenfor godkjent rotmappe.' };
  }

  return {
    ok: true,
    root,
    subFolder: cleanSub,
    displayName: `${root.label} / ${cleanSub}`,
    fullPath: candidateReal,
  };
}
