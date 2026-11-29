import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';

// Sett isolert test-datamappe, midlertidige rotmapper og fiktiv konfig FØR moduler importeres
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pc-konsoll-test-'));
const tmpDataDir = path.join(tmpRoot, 'data');
const projRoot = path.join(tmpRoot, 'projects');
const notesRoot = path.join(tmpRoot, 'notes');
const demoSub = path.join(projRoot, 'demo-app');
fs.mkdirSync(demoSub, { recursive: true });
fs.mkdirSync(notesRoot, { recursive: true });

const tmpRootsFile = path.join(tmpRoot, 'roots.json');
fs.writeFileSync(
  tmpRootsFile,
  JSON.stringify(
    {
      roots: [
        { id: 'projects', label: 'Prosjekter', path: projRoot },
        { id: 'notes', label: 'Notater', path: notesRoot },
      ],
    },
    null,
    2
  ),
  'utf8'
);

const GOOD_USER = 'bruker@example.com';
const EVIL_USER = 'annen@example.com';
const TEST_ORIGIN = 'https://test-pc.example.ts.net:8443';

process.env.REMOTE_KONSOLL_SKIP_DOTENV = '1';
process.env.REMOTE_KONSOLL_DATA_DIR = tmpDataDir;
process.env.REMOTE_KONSOLL_ROOTS_FILE = tmpRootsFile;
process.env.REMOTE_KONSOLL_ORIGIN = TEST_ORIGIN;
process.env.REMOTE_KONSOLL_ALLOWED_LOGINS = GOOD_USER;
process.env.REMOTE_KONSOLL_VEKK_URL = 'https://wake.example.ts.net/vekk';
process.env.REMOTE_KONSOLL_TEST_MODE = '1';

const { createPendingPairCode, readLocalAttachToken } = await import('../src/auth.js');
const { createAppServer } = await import('../src/server.js');
const { PUBLIC_ORIGIN } = await import('../src/config.js');

let shownOnPcSessionId = '';
const { server, closeAll } = createAppServer({
  allowedOrigins: [PUBLIC_ORIGIN],
  onShowOnPc: (s) => {
    shownOnPcSessionId = s.id;
  },
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const BASE = `http://127.0.0.1:${port}`;
const WS_BASE = `ws://127.0.0.1:${port}`;

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [OK] ${name}`);
  } catch (err) {
    console.error(`  [FEIL] ${name}:`, err);
    throw err;
  }
}

try {
  console.log('Kjører sikkerhets- og ConPTY-tester for PC Konsoll...\n');

  await test('GET /health svarer 200 ok', async () => {
    const r = await fetch(`${BASE}/health`);
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.ok, true);
  });

  await test('Avviser forespørsler uten eller med feil Tailscale-User-Login (403)', async () => {
    const r1 = await fetch(`${BASE}/api/folders`);
    assert.equal(r1.status, 403);
    const r2 = await fetch(`${BASE}/api/folders`, {
      headers: { 'Tailscale-User-Login': EVIL_USER },
    });
    assert.equal(r2.status, 403);
    const r3 = await fetch(`${BASE}/`, {
      headers: { 'Tailscale-User-Login': EVIL_USER },
    });
    assert.equal(r3.status, 403);
  });

  await test('Riktig Tailscale-bruker uten paret cookie får 401 på beskyttet API', async () => {
    const r1 = await fetch(`${BASE}/api/auth/status`, {
      headers: { 'Tailscale-User-Login': GOOD_USER },
    });
    assert.equal(r1.status, 200);
    const st = await r1.json();
    assert.equal(st.paired, false);

    const r2 = await fetch(`${BASE}/api/folders`, {
      headers: { 'Tailscale-User-Login': GOOD_USER },
    });
    assert.equal(r2.status, 401);
  });

  await test('Alle PWA- og xterm-filer serveres (200) og offline.html bruker konfigurert VEKK_URL', async () => {
    const paths = [
      '/',
      '/app.js',
      '/styles.css',
      '/manifest.json',
      '/sw.js',
      '/offline.html',
      '/icon.svg',
      '/icon-192.png',
      '/icon-512.png',
      '/vendor/xterm.js',
      '/vendor/xterm.css',
      '/vendor/addon-fit.js',
    ];
    for (const p of paths) {
      const r = await fetch(`${BASE}${p}`, {
        headers: { 'Tailscale-User-Login': GOOD_USER },
      });
      assert.equal(r.status, 200, `Forventet 200 på ${p}, fikk ${r.status}`);
      if (p === '/offline.html') {
        const html = await r.text();
        assert.ok(html.includes('https://wake.example.ts.net/vekk'), 'offline.html mangler injisert VEKK_URL');
      }
    }
  });

  let sessionCookie = '';

  await test('POST /api/pair krever riktig Origin, gir HttpOnly-cookie og forbruker engangskode', async () => {
    const { code } = createPendingPairCode(60_000);

    const badOrigin = await fetch(`${BASE}/api/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Tailscale-User-Login': GOOD_USER,
        Origin: 'https://evil.example.com',
      },
      body: JSON.stringify({ code, label: 'TestMobil' }),
    });
    assert.equal(badOrigin.status, 403);

    const okRes = await fetch(`${BASE}/api/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ code, label: 'TestMobil' }),
    });
    assert.equal(okRes.status, 200);
    const setCookie = okRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('rk_session='), 'Mangler rk_session cookie');
    assert.ok(setCookie.includes('HttpOnly'), 'Cookie mangler HttpOnly');
    assert.ok(setCookie.includes('SameSite=Strict'), 'Cookie mangler SameSite=Strict');
    sessionCookie = setCookie.split(';')[0];

    const replay = await fetch(`${BASE}/api/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
      },
      body: JSON.stringify({ code, label: 'Replay' }),
    });
    assert.equal(replay.status, 401);
  });

  await test('GET /api/folders returnerer konfigurerte rotmapper og undermapper', async () => {
    const r = await fetch(`${BASE}/api/folders`, {
      headers: {
        'Tailscale-User-Login': GOOD_USER,
        Cookie: sessionCookie,
      },
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    const ids = body.roots.map((x) => x.id);
    assert.deepEqual(ids, ['projects', 'notes']);
    const proj = body.roots.find((x) => x.id === 'projects');
    assert.ok(proj.subfolders.includes('demo-app'), 'demo-app bør vises i Prosjekter');
  });

  await test('Sti-traversal (..) og ukjent rotmappe avvises (400)', async () => {
    const bad1 = await fetch(`${BASE}/api/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ rootId: 'projects', subFolder: '..\\Windows' }),
    });
    assert.equal(bad1.status, 400);

    const bad2 = await fetch(`${BASE}/api/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ rootId: 'system', subFolder: '' }),
    });
    assert.equal(bad2.status, 400);
  });

  let createdSessionId = '';

  await test('Oppretter ekte ConPTY-sesjon, verifiserer WS-sikkerhet, kommando, gjenoppkobling og lokal PC-attach', async () => {
    const createRes = await fetch(`${BASE}/api/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ rootId: 'projects', subFolder: 'demo-app', cols: 100, rows: 30 }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();
    createdSessionId = created.session.id;
    assert.match(createdSessionId, /^[a-f0-9]{12}$/);

    // WS uten cookie -> 401
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(`${WS_BASE}/ws/${createdSessionId}`, {
            headers: { 'Tailscale-User-Login': GOOD_USER, Origin: PUBLIC_ORIGIN },
          });
          ws.on('open', () => resolve());
          ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
          ws.on('error', reject);
        }),
      /401/
    );

    // WS med feil Origin -> 403
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const ws = new WebSocket(`${WS_BASE}/ws/${createdSessionId}`, {
            headers: {
              'Tailscale-User-Login': GOOD_USER,
              Origin: 'https://evil.example.com',
              Cookie: sessionCookie,
            },
          });
          ws.on('open', () => resolve());
          ws.on('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
          ws.on('error', reject);
        }),
      /403/
    );

    // Gyldig WS: send PowerShell-kommando og vent på output
    const marker = 'KONSOLL_VERIFISERT_7779';
    const output1 = await new Promise((resolve, reject) => {
      let buf = '';
      let sent = false;
      const timer = setTimeout(() => reject(new Error(`Timeout på PTY-output. Fikk: ${buf}`)), 25_000);
      const ws = new WebSocket(`${WS_BASE}/ws/${createdSessionId}`, {
        headers: {
          'Tailscale-User-Login': GOOD_USER,
          Origin: PUBLIC_ORIGIN,
          Cookie: sessionCookie,
        },
      });
      const sendCmd = () => {
        if (sent || ws.readyState !== WebSocket.OPEN) return;
        sent = true;
        ws.send(JSON.stringify({ type: 'input', data: `Write-Output "${marker}"\r` }));
      };
      ws.on('open', () => {
        setTimeout(sendCmd, 800);
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'output' || msg.type === 'snapshot') {
          buf += msg.data;
          if (!sent && buf.includes('PS ')) sendCmd();
          if (buf.includes(marker)) {
            clearTimeout(timer);
            ws.close();
            resolve(buf);
          }
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.ok(output1.includes(marker));

    // Gjenoppkobling (simulerer at mobilen våkner fra dvale)
    const snapshot = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout på snapshot ved gjenoppkobling')), 5_000);
      const ws = new WebSocket(`${WS_BASE}/ws/${createdSessionId}`, {
        headers: {
          'Tailscale-User-Login': GOOD_USER,
          Origin: PUBLIC_ORIGIN,
          Cookie: sessionCookie,
        },
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'snapshot') {
          clearTimeout(timer);
          ws.close();
          resolve(msg.data);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.ok(snapshot.includes(marker), 'Snapshot ved gjenoppkobling manglet tidligere output');

    // Lokal attach-sikkerhet + show-on-pc + lokal WS mot samme økt
    const localToken = readLocalAttachToken();
    assert.ok(localToken.length >= 64, 'Lokal attach-token mangler');

    assert.equal((await fetch(`${BASE}/local/sessions`)).status, 403);
    assert.equal(
      (await fetch(`${BASE}/local/sessions`, { headers: { 'X-Local-Token': localToken, Origin: PUBLIC_ORIGIN } })).status,
      403
    );
    assert.equal(
      (await fetch(`${BASE}/local/sessions`, { headers: { 'X-Local-Token': localToken, 'Tailscale-User-Login': GOOD_USER } })).status,
      403
    );

    const localSessionsRes = await fetch(`${BASE}/local/sessions`, {
      headers: { 'X-Local-Token': localToken },
    });
    assert.equal(localSessionsRes.status, 200);
    const localSessions = (await localSessionsRes.json()).sessions;
    assert.ok(localSessions.some((s) => s.id === createdSessionId));

    const showRes = await fetch(`${BASE}/api/sessions/${createdSessionId}/show-on-pc`, {
      method: 'POST',
      headers: {
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
        Cookie: sessionCookie,
      },
    });
    assert.equal(showRes.status, 200);
    assert.equal(shownOnPcSessionId, createdSessionId);

    const localSnap = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout på lokal WS snapshot')), 5_000);
      const ws = new WebSocket(`${WS_BASE}/local/ws/${createdSessionId}`, {
        headers: { 'X-Local-Token': localToken },
      });
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.type === 'snapshot') {
          clearTimeout(timer);
          ws.close();
          resolve(msg.data);
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    assert.ok(localSnap.includes(marker), 'Lokal PC-attach manglet historikk fra samme økt');

    const delRes = await fetch(`${BASE}/api/sessions/${createdSessionId}`, {
      method: 'DELETE',
      headers: {
        'Tailscale-User-Login': GOOD_USER,
        Origin: PUBLIC_ORIGIN,
        Cookie: sessionCookie,
      },
    });
    assert.equal(delRes.status, 200);
  });

  console.log(`\nAlle ${passed} tester bestått!`);
} finally {
  closeAll();
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignorer opprydding
  }
}
