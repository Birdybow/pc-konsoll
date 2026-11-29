import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  HOST,
  PORT,
  PROJECT_DIR,
  PUBLIC_DIR,
  PUBLIC_ORIGIN,
  VEKK_URL,
  ensureDataDir,
  validateConfigOrThrow,
} from './config.js';
import {
  audit,
  authenticateRequest,
  buildClearCookieHeader,
  buildSessionCookieHeader,
  checkOrigin,
  checkPairRateLimit,
  checkTailscaleUser,
  initLocalAttachToken,
  recordPairFailure,
  redeemPairCode,
  revokeDevice,
  verifyDeviceCookie,
  verifyLocalAttachRequest,
} from './auth.js';
import { listRootsWithSubfolders, resolveSafeFolder } from './folders.js';
import { PtyManager } from './ptyManager.js';

const STATIC_FILES = new Map([
  ['/', { file: path.join(PUBLIC_DIR, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/index.html', { file: path.join(PUBLIC_DIR, 'index.html'), type: 'text/html; charset=utf-8' }],
  ['/app.js', { file: path.join(PUBLIC_DIR, 'app.js'), type: 'application/javascript; charset=utf-8' }],
  ['/styles.css', { file: path.join(PUBLIC_DIR, 'styles.css'), type: 'text/css; charset=utf-8' }],
  ['/manifest.json', { file: path.join(PUBLIC_DIR, 'manifest.json'), type: 'application/manifest+json; charset=utf-8' }],
  ['/sw.js', { file: path.join(PUBLIC_DIR, 'sw.js'), type: 'application/javascript; charset=utf-8' }],
  ['/offline.html', { file: path.join(PUBLIC_DIR, 'offline.html'), type: 'text/html; charset=utf-8' }],
  ['/icon.svg', { file: path.join(PUBLIC_DIR, 'icon.svg'), type: 'image/svg+xml' }],
  ['/icon-192.png', { file: path.join(PUBLIC_DIR, 'icon-192.png'), type: 'image/png' }],
  ['/icon-512.png', { file: path.join(PUBLIC_DIR, 'icon-512.png'), type: 'image/png' }],
  [
    '/vendor/xterm.js',
    {
      file: path.join(PROJECT_DIR, 'node_modules', '@xterm', 'xterm', 'lib', 'xterm.js'),
      type: 'application/javascript; charset=utf-8',
    },
  ],
  [
    '/vendor/xterm.css',
    {
      file: path.join(PROJECT_DIR, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'),
      type: 'text/css; charset=utf-8',
    },
  ],
  [
    '/vendor/addon-fit.js',
    {
      file: path.join(PROJECT_DIR, 'node_modules', '@xterm', 'addon-fit', 'lib', 'addon-fit.js'),
      type: 'application/javascript; charset=utf-8',
    },
  ],
]);

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' wss: ws:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
].join('; ');

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  setSecurityHeaders(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.writeHead(status);
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(text, 'utf8');
  setSecurityHeaders(res);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.setHeader('Cache-Control', 'no-store');
  res.writeHead(status);
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Forespørselen er for stor'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Ugyldig JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function openAttachWindowOnPc(session) {
  const attachScript = path.join(PROJECT_DIR, 'scripts', 'attach.js');
  const nodeExe = process.execPath;
  const title = `PC Konsoll - ${session.displayName}`.replace(/["\r\n]+/g, ' ').slice(0, 80);

  const wtCandidate = path.join(
    process.env.LOCALAPPDATA || '',
    'Microsoft',
    'WindowsApps',
    'wt.exe'
  );

  if (wtCandidate && fs.existsSync(wtCandidate)) {
    const child = spawn(
      wtCandidate,
      ['-w', 'new', '--title', title, '--', nodeExe, attachScript, session.id],
      { cwd: PROJECT_DIR, detached: true, stdio: 'ignore' }
    );
    child.unref();
    return;
  }

  // Fallback til vanlig Windows-konsollvindu hvis wt.exe ikke finnes
  const child = spawn(
    'cmd.exe',
    ['/c', 'start', title, nodeExe, attachScript, session.id],
    { cwd: PROJECT_DIR, detached: true, stdio: 'ignore' }
  );
  child.unref();
}

function escapeHtmlAttr(val) {
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function renderOfflineHtml() {
  const raw = fs.readFileSync(path.join(PUBLIC_DIR, 'offline.html'), 'utf8');
  const safeUrl = /^https?:\/\//i.test(VEKK_URL) ? escapeHtmlAttr(VEKK_URL) : '';
  const btn = safeUrl
    ? `<a class="btn btn-primary" href="${safeUrl}">Vekk PC-en →</a>`
    : '';
  return Buffer.from(raw.replace('<!--VEKK_BUTTON-->', btn), 'utf8');
}

export function createAppServer({ allowedOrigins = [PUBLIC_ORIGIN], onShowOnPc = openAttachWindowOnPc } = {}) {
  validateConfigOrThrow();
  ensureDataDir();
  const ptyManager = new PtyManager();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = urlObj.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // Minimal lokal helsesjekk (ingen sensitiv info)
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true });
      }

      // Lokal PC-klient (kun loopback uten Tailscale/Origin + gyldig X-Local-Token)
      if (method === 'GET' && pathname === '/local/sessions') {
        if (!verifyLocalAttachRequest(req)) {
          return sendJson(res, 403, { ok: false, error: 'Ingen tilgang.' });
        }
        return sendJson(res, 200, { ok: true, sessions: ptyManager.listSessions() });
      }

      // Lag 1: Alle øvrige forespørsler krever godkjent Tailscale-bruker
      const ts = checkTailscaleUser(req);
      if (!ts.ok) {
        audit(`Avvist ${method} ${pathname} — ugyldig Tailscale-User-Login (${ts.login || 'mangler'})`);
        return sendJson(res, 403, { ok: false, error: 'Ingen tilgang (Tailscale-bruker ikke godkjent).' });
      }

      // Statiske PWA- og UI-filer
      if (method === 'GET' && STATIC_FILES.has(pathname)) {
        const entry = STATIC_FILES.get(pathname);
        if (!fs.existsSync(entry.file)) {
          return sendText(res, 404, 'Ikke funnet');
        }
        const data = pathname === '/offline.html' ? renderOfflineHtml() : fs.readFileSync(entry.file);
        setSecurityHeaders(res);
        res.setHeader('Content-Type', entry.type);
        res.setHeader('Content-Length', data.length);
        res.setHeader(
          'Cache-Control',
          pathname.startsWith('/vendor/') || pathname.endsWith('.png') || pathname.endsWith('.svg')
            ? 'public, max-age=86400'
            : 'no-store'
        );
        if (pathname === '/sw.js') {
          res.setHeader('Service-Worker-Allowed', '/');
        }
        res.writeHead(200);
        return res.end(data);
      }

      // Auth-status (brukes av UI for å avgjøre om paringsskjerm eller hovedskjerm skal vises)
      if (method === 'GET' && pathname === '/api/auth/status') {
        const dev = verifyDeviceCookie(req);
        return sendJson(res, 200, {
          ok: true,
          paired: dev.ok,
          login: ts.login,
          device: dev.ok ? { id: dev.device.id, label: dev.device.label } : null,
          vekkUrl: VEKK_URL,
        });
      }

      // Origin-sjekk på alle muterende endepunkter
      if (method !== 'GET' && method !== 'HEAD') {
        const originCheck = checkOrigin(req, allowedOrigins);
        if (!originCheck.ok) {
          audit(`Avvist ${method} ${pathname} — ugyldig Origin (${originCheck.origin || 'mangler'})`);
          return sendJson(res, 403, { ok: false, error: 'Ugyldig Origin.' });
        }
      }

      // Paring av ny enhet (engangskode -> HttpOnly Secure SameSite=Strict cookie)
      if (method === 'POST' && pathname === '/api/pair') {
        const rateKey = `${ts.login}|${req.socket.remoteAddress || 'local'}`;
        const rl = checkPairRateLimit(rateKey);
        if (!rl.allowed) {
          audit(`Sperret paringsforsøk (rate-limit) for ${ts.login}`);
          return sendJson(
            res,
            429,
            { ok: false, error: `For mange feilede forsøk. Prøv igjen om ${rl.retryAfterSec} sek.` },
            { 'Retry-After': String(rl.retryAfterSec) }
          );
        }

        const body = await readJsonBody(req);
        const result = redeemPairCode({
          code: body.code,
          label: body.label,
          login: ts.login,
        });

        if (!result.ok) {
          recordPairFailure(rateKey);
          audit(`Feilet paringsforsøk for ${ts.login}: ${result.reason}`);
          return sendJson(res, 401, { ok: false, error: result.reason });
        }

        return sendJson(
          res,
          200,
          { ok: true, device: { id: result.device.id, label: result.device.label } },
          { 'Set-Cookie': buildSessionCookieHeader(result.token) }
        );
      }

      // Utlogging / frakobling av gjeldende enhet
      if (method === 'POST' && pathname === '/api/logout') {
        const dev = verifyDeviceCookie(req);
        if (dev.ok && dev.device) {
          revokeDevice(dev.device.id);
        }
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildClearCookieHeader() });
      }

      // Lag 2: Alle konsoll- og mappeendepunkter krever paret enhet
      const auth = authenticateRequest(req);
      if (!auth.ok) {
        return sendJson(res, auth.status, {
          ok: false,
          code: auth.code,
          error: 'Enheten er ikke paret. Kjør paring på PC-en først.',
        });
      }

      if (method === 'GET' && pathname === '/api/folders') {
        return sendJson(res, 200, { ok: true, roots: listRootsWithSubfolders() });
      }

      if (method === 'GET' && pathname === '/api/sessions') {
        return sendJson(res, 200, { ok: true, sessions: ptyManager.listSessions() });
      }

      if (method === 'POST' && pathname === '/api/sessions') {
        const body = await readJsonBody(req);
        const resolved = resolveSafeFolder(body.rootId, body.subFolder || '');
        if (!resolved.ok) {
          return sendJson(res, 400, { ok: false, error: resolved.error });
        }
        try {
          const session = ptyManager.createSession({
            rootId: resolved.root.id,
            rootLabel: resolved.root.label,
            subFolder: resolved.subFolder,
            displayName: resolved.displayName,
            cwd: resolved.fullPath,
            cols: body.cols,
            rows: body.rows,
            login: `${auth.login} (${auth.device.label})`,
          });
          return sendJson(res, 201, {
            ok: true,
            session: {
              id: session.id,
              rootId: session.rootId,
              rootLabel: session.rootLabel,
              subFolder: session.subFolder,
              displayName: session.displayName,
              cwd: session.cwd,
              createdAt: session.createdAt,
            },
          });
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err.message });
        }
      }

      const showMatch = pathname.match(/^\/api\/sessions\/([a-f0-9]{12})\/show-on-pc$/);
      if (method === 'POST' && showMatch) {
        const session = ptyManager.getSession(showMatch[1]);
        if (!session) {
          return sendJson(res, 404, { ok: false, error: 'Fant ikke konsolløkten.' });
        }
        try {
          onShowOnPc(session);
          audit(`Åpnet konsolløkt på PC-skjerm: ${session.id} (${session.displayName}) av ${auth.device.label}`);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 500, { ok: false, error: err?.message || 'Kunne ikke åpne konsollvindu på PC.' });
        }
      }

      const sessionMatch = pathname.match(/^\/api\/sessions\/([a-f0-9]{12})$/);
      if (method === 'DELETE' && sessionMatch) {
        const deleted = ptyManager.killSession(sessionMatch[1], `lukket av ${auth.device.label}`);
        if (!deleted) {
          return sendJson(res, 404, { ok: false, error: 'Fant ikke konsolløkten.' });
        }
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { ok: false, error: 'Ikke funnet.' });
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      return sendJson(res, status, { ok: false, error: err?.message || 'Intern serverfeil.' });
    }
  });

  // Skriv lokal attach-nøkkel først når denne instansen faktisk eier porten
  // (hindrer at en duplikat-instans med EADDRINUSE overskriver nøkkelen)
  server.on('listening', () => {
    initLocalAttachToken();
  });

  // WebSocket-oppgradering: enten Tailscale+cookie+Origin (/ws/:id) eller lokal PC-attach (/local/ws/:id)
  server.on('upgrade', (req, socket, head) => {
    const reject = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const localWsMatch = urlObj.pathname.match(/^\/local\/ws\/([a-f0-9]{12})$/);
    const wsMatch = urlObj.pathname.match(/^\/ws\/([a-f0-9]{12})$/);

    let sessionId = '';
    if (localWsMatch) {
      if (!verifyLocalAttachRequest(req)) {
        audit(`Avvist lokal WS ${urlObj.pathname} — ugyldig lokal-token eller origin`);
        return reject(403, 'Forbidden');
      }
      sessionId = localWsMatch[1];
    } else if (wsMatch) {
      const originCheck = checkOrigin(req, allowedOrigins);
      if (!originCheck.ok) {
        audit(`Avvist WS ${urlObj.pathname} — ugyldig Origin (${originCheck.origin || 'mangler'})`);
        return reject(403, 'Forbidden');
      }

      const auth = authenticateRequest(req);
      if (!auth.ok) {
        audit(`Avvist WS ${urlObj.pathname} — ${auth.code} (${auth.login || 'ukjent'})`);
        return reject(auth.status, auth.status === 401 ? 'Unauthorized' : 'Forbidden');
      }
      sessionId = wsMatch[1];
    } else {
      return reject(404, 'Not Found');
    }

    if (!ptyManager.getSession(sessionId)) {
      return reject(404, 'Not Found');
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.isAlive = true;
      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ptyManager.attachClient(sessionId, ws);

      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString('utf8'));
        } catch {
          return;
        }
        if (msg.type === 'input' && typeof msg.data === 'string') {
          ptyManager.write(sessionId, msg.data);
        } else if (msg.type === 'resize') {
          ptyManager.resize(sessionId, msg.cols, msg.rows);
        } else if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong' }));
        }
      });
    });
  });

  // Heartbeat for å rydde opp døde mobil-sockets (uten å drepe PTY-sesjonen)
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        // ignorer
      }
    }
  }, 25_000);
  heartbeat.unref();

  const closeAll = () => {
    clearInterval(heartbeat);
    ptyManager.killAll();
    for (const ws of wss.clients) {
      try {
        ws.close();
      } catch {
        // ignorer
      }
    }
    server.close();
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections();
    }
  };

  return { server, ptyManager, closeAll };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { server, closeAll } = createAppServer();
  server.listen(PORT, HOST, () => {
    audit(`Remote Konsoll startet på http://${HOST}:${PORT} (forventet Origin: ${PUBLIC_ORIGIN})`);
  });

  const shutdown = (sig) => {
    audit(`Mottok ${sig} — avslutter Remote Konsoll`);
    closeAll();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
