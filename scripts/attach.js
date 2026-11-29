import readline from 'node:readline';
import WebSocket from 'ws';
import { HOST, PORT } from '../src/config.js';
import { readLocalAttachToken } from '../src/auth.js';

const BASE = `http://${HOST}:${PORT}`;
const WS_BASE = `ws://${HOST}:${PORT}`;

function waitEnter(msg) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(msg, () => {
      rl.close();
      resolve();
    });
  });
}

async function fetchLocalSessions(token) {
  const res = await fetch(`${BASE}/local/sessions`, {
    headers: { 'X-Local-Token': token },
  });
  if (!res.ok) {
    throw new Error(`Server svarte ${res.status}`);
  }
  const body = await res.json();
  return body.sessions || [];
}

async function chooseSession(sessions) {
  const active = sessions.filter((s) => !s.exited);
  const list = active.length > 0 ? active : sessions;

  if (list.length === 0) {
    console.log('');
    console.log('Ingen aktive konsolløkter kjører i PC Konsoll akkurat nå.');
    console.log('Start en konsoll fra PC Konsoll-appen på telefonen, så kan du koble på her.');
    console.log('');
    await waitEnter('Trykk Enter for å lukke …');
    return null;
  }

  if (list.length === 1) {
    return list[0];
  }

  console.log('');
  console.log('=== Aktive økter i PC Konsoll ===');
  list.forEach((s, i) => {
    const st = s.exited ? 'avsluttet' : 'aktiv';
    console.log(`  [${i + 1}] ${s.displayName}  (${s.cwd})  [${st}]`);
  });
  console.log('');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) => {
    rl.question(`Velg økt (1-${list.length}, eller Enter for å avbryte): `, (ans) => {
      rl.close();
      resolve(ans.trim());
    });
  });

  if (!answer) return null;
  const idx = Number(answer) - 1;
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length) {
    console.log('Ugyldig valg.');
    return null;
  }
  return list[idx];
}

function attachToSession(session, token) {
  return new Promise((resolve) => {
    const title = `PC Konsoll · ${session.displayName || session.id}`;
    process.stdout.write(`\x1b]0;${title}\x07`);
    process.stdout.write('\x1b[2J\x1b[H');
    process.stdout.write(
      `\x1b[90m[PC Konsoll] Koblet til: ${session.displayName || session.id} (${session.cwd || ''}) — Ctrl+] kobler fra uten å lukke økten\x1b[0m\r\n`
    );

    const ws = new WebSocket(`${WS_BASE}/local/ws/${session.id}`, {
      headers: { 'X-Local-Token': token },
    });

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      process.stdout.off('resize', onResize);
      process.stdin.off('data', onStdin);
      if (process.stdin.isTTY) {
        try {
          process.stdin.setRawMode(false);
        } catch {
          // ignorer
        }
      }
      process.stdin.pause();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close(1000, 'Frakoblet lokalt');
        } catch {
          // ignorer
        }
      }
      resolve();
    };

    const sendResize = () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const cols = process.stdout.columns || 120;
      const rows = process.stdout.rows || 32;
      ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    };

    const onResize = () => sendResize();

    const onStdin = (chunk) => {
      // Ctrl+] (0x1d) kobler fra PC-vinduet uten å avslutte økten
      if (chunk.length === 1 && chunk[0] === 0x1d) {
        process.stdout.write('\r\n\x1b[90m[PC Konsoll] Koblet fra PC-vinduet. Økten lever videre i bakgrunnen.\x1b[0m\r\n');
        cleanup();
        return;
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data: chunk.toString('utf8') }));
      }
    };

    ws.on('open', () => {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(true);
      }
      process.stdin.resume();
      process.stdin.on('data', onStdin);
      process.stdout.on('resize', onResize);
      sendResize();
    });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
      if (msg.type === 'snapshot') {
        process.stdout.write(msg.data);
      } else if (msg.type === 'output') {
        process.stdout.write(msg.data);
      } else if (msg.type === 'meta' && msg.displayName) {
        process.stdout.write(`\x1b]0;PC Konsoll · ${msg.displayName}\x07`);
      } else if (msg.type === 'exit') {
        process.stdout.write(`\r\n\x1b[33m[PC Konsoll] Økten ble avsluttet (kode ${msg.exitCode}).\x1b[0m\r\n`);
        cleanup();
      }
    });

    ws.on('close', () => cleanup());
    ws.on('error', (err) => {
      process.stdout.write(`\r\n\x1b[31m[PC Konsoll] Tilkoblingsfeil: ${err.message}\x1b[0m\r\n`);
      cleanup();
    });
  });
}

async function main() {
  const token = readLocalAttachToken();
  if (!token) {
    console.error('Finner ikke lokal nøkkel. Kjører PC Konsoll-tjenesten?');
    await waitEnter('Trykk Enter for å lukke …');
    process.exit(1);
  }

  let sessions;
  try {
    sessions = await fetchLocalSessions(token);
  } catch (err) {
    console.error(`Får ikke kontakt med PC Konsoll på ${BASE}: ${err.message}`);
    console.error('Sjekk at tjenesten kjører (Start-ScheduledTask -TaskName RemoteKonsoll).');
    await waitEnter('Trykk Enter for å lukke …');
    process.exit(1);
  }

  const argId = (process.argv[2] || '').trim();
  let target = null;
  if (argId) {
    target = sessions.find((s) => s.id === argId);
    if (!target) {
      console.error(`Fant ikke økt med ID: ${argId}`);
      await waitEnter('Trykk Enter for å lukke …');
      process.exit(1);
    }
  } else {
    target = await chooseSession(sessions);
    if (!target) process.exit(0);
  }

  await attachToSession(target, token);
}

main();
