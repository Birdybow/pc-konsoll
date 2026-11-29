import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import pty from 'node-pty';
import { MAX_SESSIONS, SCROLLBACK_MAX_BYTES, detectShell } from './config.js';
import { audit } from './auth.js';

const STRIP_ENV_EXACT = new Set([
  'NO_COLOR',
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'AI_AGENT',
  'GIT_EDITOR',
  'GIT_TERMINAL_PROMPT',
  'GIT_ASKPASS',
  'GCM_INTERACTIVE',
]);

function buildCleanEnv() {
  const env = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (val === undefined) continue;
    const upper = key.toUpperCase();
    if (STRIP_ENV_EXACT.has(upper) || upper.startsWith('CLAUDE_CODE_')) continue;
    env[key] = val;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'RemoteKonsoll';
  return env;
}

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

export class PtyManager {
  constructor() {
    this.sessions = new Map();
    this.shellPath = detectShell();
  }

  listSessions() {
    return Array.from(this.sessions.values()).map((s) => ({
      id: s.id,
      rootId: s.rootId,
      rootLabel: s.rootLabel,
      subFolder: s.subFolder,
      displayName: s.displayName,
      cwd: s.cwd,
      createdAt: s.createdAt,
      lastActivityAt: s.lastActivityAt,
      exited: s.exited,
      exitCode: s.exitCode,
      clientCount: s.clients.size,
      cols: s.cols,
      rows: s.rows,
    }));
  }

  getSession(id) {
    return this.sessions.get(id) || null;
  }

  createSession({ rootId, rootLabel, subFolder, displayName, cwd, cols = 100, rows = 30, login = '' }) {
    const activeCount = Array.from(this.sessions.values()).filter((s) => !s.exited).length;
    if (activeCount >= MAX_SESSIONS) {
      throw new Error(`Maks antall aktive økter (${MAX_SESSIONS}) er nådd. Lukk en gammel økt først.`);
    }

    const safeCols = clamp(cols, 20, 300, 100);
    const safeRows = clamp(rows, 8, 120, 30);
    const id = crypto.randomBytes(6).toString('hex');

    const term = pty.spawn(this.shellPath, ['-NoLogo'], {
      name: 'xterm-256color',
      cols: safeCols,
      rows: safeRows,
      cwd,
      env: buildCleanEnv(),
      useConpty: true,
    });

    const nowIso = new Date().toISOString();
    const session = {
      id,
      rootId,
      rootLabel,
      subFolder,
      displayName,
      cwd,
      createdAt: nowIso,
      lastActivityAt: nowIso,
      cols: safeCols,
      rows: safeRows,
      pty: term,
      scrollback: '',
      clients: new Set(),
      exited: false,
      exitCode: null,
    };

    term.onData((chunk) => {
      session.lastActivityAt = new Date().toISOString();
      session.scrollback += chunk;
      if (Buffer.byteLength(session.scrollback, 'utf8') > SCROLLBACK_MAX_BYTES) {
        // Behold nyeste halvdel/halvannen del for å unngå gjentatt slicing
        session.scrollback = session.scrollback.slice(-Math.floor(SCROLLBACK_MAX_BYTES * 0.8));
      }
      const msg = JSON.stringify({ type: 'output', data: chunk });
      for (const ws of session.clients) {
        if (ws.readyState === 1) {
          try {
            ws.send(msg);
          } catch {
            // klient håndteres av close/error
          }
        }
      }
    });

    term.onExit(({ exitCode }) => {
      session.exited = true;
      session.exitCode = exitCode;
      session.lastActivityAt = new Date().toISOString();
      audit(`Konsolløkt avsluttet: ${id} (${displayName}) exit=${exitCode}`);
      const msg = JSON.stringify({ type: 'exit', exitCode });
      for (const ws of session.clients) {
        if (ws.readyState === 1) {
          try {
            ws.send(msg);
          } catch {
            // ignorer
          }
        }
      }
    });

    this.sessions.set(id, session);
    audit(`Ny konsolløkt opprettet: ${id} (${displayName} -> ${cwd}) av ${login || 'ukjent'}`);
    return session;
  }

  attachClient(id, ws) {
    const session = this.sessions.get(id);
    if (!session) return false;
    session.clients.add(ws);

    // Send eksisterende skjermbuffer ved (gjen)tilkobling
    if (session.scrollback) {
      ws.send(JSON.stringify({ type: 'snapshot', data: session.scrollback }));
    }
    ws.send(
      JSON.stringify({
        type: 'meta',
        id: session.id,
        displayName: session.displayName,
        cwd: session.cwd,
        exited: session.exited,
        exitCode: session.exitCode,
      })
    );

    ws.on('close', () => {
      session.clients.delete(ws);
    });
    return true;
  }

  write(id, data) {
    const session = this.sessions.get(id);
    if (!session || session.exited || typeof data !== 'string') return false;
    session.lastActivityAt = new Date().toISOString();
    session.pty.write(data);
    return true;
  }

  resize(id, cols, rows) {
    const session = this.sessions.get(id);
    if (!session || session.exited) return false;
    const safeCols = clamp(cols, 20, 300, session.cols);
    const safeRows = clamp(rows, 8, 120, session.rows);
    if (safeCols === session.cols && safeRows === session.rows) return true;
    session.cols = safeCols;
    session.rows = safeRows;
    try {
      session.pty.resize(safeCols, safeRows);
    } catch {
      // ignorer resize-race ved lukking
    }
    return true;
  }

  killSession(id, reason = 'lukket av bruker') {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.sessions.delete(id);
    if (!session.exited) {
      const pid = session.pty.pid;
      const agent = session.pty._agent;
      if (process.platform === 'win32' && pid) {
        // Unngår node-pty sin AttachConsole-feil, avslutter hele prosess-treet og frigjør ConPTY-håndtakene rent
        execFile('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        try {
          if (agent && agent._useConpty) {
            agent._inSocket?.destroy?.();
            agent._outSocket?.destroy?.();
            agent._ptyNative?.kill?.(agent._pty, agent._useConptyDll);
            agent._conoutSocketWorker?.dispose?.();
          }
        } catch {
          // allerede ryddet opp
        }
      } else {
        try {
          session.pty.kill();
        } catch {
          // allerede avsluttet
        }
      }
    }
    for (const ws of session.clients) {
      try {
        ws.close(1000, 'Økt lukket');
      } catch {
        // ignorer
      }
    }
    session.clients.clear();
    audit(`Konsolløkt slettet: ${id} (${session.displayName}) — ${reason}`);
    return true;
  }

  killAll() {
    for (const id of Array.from(this.sessions.keys())) {
      this.killSession(id, 'server stopper');
    }
  }
}
