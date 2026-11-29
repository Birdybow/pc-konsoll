(() => {
  const KEY_SEQUENCES = {
    ESC: '\x1b',
    TAB: '\t',
    UP: '\x1b[A',
    DOWN: '\x1b[B',
    LEFT: '\x1b[D',
    RIGHT: '\x1b[C',
    CTRL_C: '\x03',
    CTRL_D: '\x04',
    ENTER: '\r',
  };

  const state = {
    roots: [],
    selectedRootId: localStorage.getItem('rk-root') || '',
    sessions: [],
    activeSessionId: null,
    activeSessionName: '',
    term: null,
    fitAddon: null,
    ws: null,
    reconnectTimer: null,
    fontSize: clampFont(Number(localStorage.getItem('rk-font')) || 13),
    device: null,
    login: '',
  };

  const els = {
    loading: document.getElementById('view-loading'),
    pair: document.getElementById('view-pair'),
    home: document.getElementById('view-home'),
    termView: document.getElementById('view-term'),
    pairForm: document.getElementById('pair-form'),
    pairCode: document.getElementById('pair-code'),
    pairLabel: document.getElementById('pair-label'),
    pairSubmit: document.getElementById('pair-submit'),
    pairError: document.getElementById('pair-error'),
    vekkLink: document.getElementById('vekk-link'),
    refreshBtn: document.getElementById('refresh-btn'),
    logoutBtn: document.getElementById('logout-btn'),
    homeError: document.getElementById('home-error'),
    sessionsSection: document.getElementById('sessions-section'),
    sessionsCount: document.getElementById('sessions-count'),
    sessionsList: document.getElementById('sessions-list'),
    rootTabs: document.getElementById('root-tabs'),
    folderFilter: document.getElementById('folder-filter'),
    folderList: document.getElementById('folder-list'),
    deviceInfo: document.getElementById('device-info'),
    termBack: document.getElementById('term-back'),
    wsDot: document.getElementById('ws-dot'),
    termTitle: document.getElementById('term-title'),
    termPc: document.getElementById('term-pc'),
    fontDec: document.getElementById('font-dec'),
    fontInc: document.getElementById('font-inc'),
    termKill: document.getElementById('term-kill'),
    termBanner: document.getElementById('term-banner'),
    termContainer: document.getElementById('term-container'),
    promptForm: document.getElementById('prompt-form'),
    promptInput: document.getElementById('prompt-input'),
  };

  function clampFont(size) {
    return Math.max(9, Math.min(22, Math.round(size)));
  }

  function showView(name) {
    els.loading.hidden = name !== 'loading';
    els.pair.hidden = name !== 'pair';
    els.home.hidden = name !== 'home';
    els.termView.hidden = name !== 'term';
  }

  function setError(box, msg) {
    if (!msg) {
      box.hidden = true;
      box.textContent = '';
    } else {
      box.hidden = false;
      box.textContent = msg;
    }
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      ...options,
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok) {
      const err = new Error(data.error || `Feil (${res.status})`);
      err.status = res.status;
      err.code = data.code;
      throw err;
    }
    return data;
  }

  function extractPairCodeFromHash() {
    const hash = location.hash || '';
    const match = hash.match(/pair=([^&]+)/i);
    if (!match) return '';
    // Fjern engangskoden fra adresselinjen straks
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch {
      // ignorer
    }
    return decodeURIComponent(match[1]);
  }

  async function init() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const hashCode = extractPairCodeFromHash();
    if (hashCode) {
      els.pairCode.value = hashCode;
    }

    try {
      const status = await api('/api/auth/status');
      state.login = status.login || '';
      state.device = status.device || null;
      if (status.vekkUrl) {
        els.vekkLink.href = status.vekkUrl;
        els.vekkLink.hidden = false;
      } else {
        els.vekkLink.hidden = true;
      }

      if (!status.paired) {
        showView('pair');
        if (hashCode) {
          els.pairLabel.focus();
        }
        return;
      }

      await loadHome();
      showView('home');
    } catch (err) {
      showView('pair');
      setError(els.pairError, err.message || 'Klarte ikke å kontakte PC-en.');
    }
  }

  async function loadHome() {
    setError(els.homeError, '');
    try {
      const [foldersRes, sessionsRes] = await Promise.all([
        api('/api/folders'),
        api('/api/sessions'),
      ]);
      state.roots = foldersRes.roots || [];
      state.sessions = sessionsRes.sessions || [];
      if (!state.roots.some((r) => r.id === state.selectedRootId) && state.roots.length > 0) {
        state.selectedRootId = state.roots[0].id;
      }
      renderSessions();
      renderRootTabs();
      renderFolders();
      if (state.device) {
        els.deviceInfo.textContent = `Paret enhet: ${state.device.label} · ${state.login}`;
      }
    } catch (err) {
      if (err.status === 401) {
        showView('pair');
        return;
      }
      setError(els.homeError, err.message);
    }
  }

  function renderSessions() {
    els.sessionsList.textContent = '';
    const count = state.sessions.length;
    els.sessionsCount.textContent = String(count);
    els.sessionsSection.hidden = count === 0;

    for (const s of state.sessions) {
      const card = document.createElement('div');
      card.className = 'session-card';

      const info = document.createElement('div');
      info.className = 'session-info';

      const name = document.createElement('div');
      name.className = 'session-name';
      name.textContent = s.displayName;

      const sub = document.createElement('div');
      sub.className = 'session-sub';
      sub.textContent = s.exited ? `Avsluttet (kode ${s.exitCode}) · ${s.cwd}` : `Aktiv · ${s.cwd}`;

      info.append(name, sub);

      const btns = document.createElement('div');
      btns.className = 'session-btns';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'mini-btn primary';
      openBtn.textContent = 'Åpne';
      openBtn.addEventListener('click', () => openSession(s.id, s.displayName));

      const pcBtn = document.createElement('button');
      pcBtn.type = 'button';
      pcBtn.className = 'mini-btn';
      pcBtn.textContent = 'PC';
      pcBtn.title = 'Åpne i konsollvindu på PC-skjermen';
      pcBtn.addEventListener('click', async () => {
        pcBtn.disabled = true;
        try {
          await api(`/api/sessions/${s.id}/show-on-pc`, { method: 'POST' });
          pcBtn.textContent = 'Åpnet';
          setTimeout(() => {
            pcBtn.textContent = 'PC';
            pcBtn.disabled = false;
          }, 1800);
        } catch (err) {
          setError(els.homeError, err.message);
          pcBtn.disabled = false;
        }
      });

      const killBtn = document.createElement('button');
      killBtn.type = 'button';
      killBtn.className = 'mini-btn danger';
      killBtn.textContent = 'Lukk';
      killBtn.addEventListener('click', async () => {
        try {
          await api(`/api/sessions/${s.id}`, { method: 'DELETE' });
          await loadHome();
        } catch (err) {
          setError(els.homeError, err.message);
        }
      });

      btns.append(openBtn, pcBtn, killBtn);
      card.append(info, btns);
      els.sessionsList.append(card);
    }
  }

  function renderRootTabs() {
    els.rootTabs.textContent = '';
    for (const root of state.roots) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'root-tab' + (root.id === state.selectedRootId ? ' active' : '');
      btn.textContent = root.label;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(root.id === state.selectedRootId));
      btn.addEventListener('click', () => {
        state.selectedRootId = root.id;
        localStorage.setItem('rk-root', root.id);
        renderRootTabs();
        renderFolders();
      });
      els.rootTabs.append(btn);
    }
  }

  function renderFolders() {
    els.folderList.textContent = '';
    const root = state.roots.find((r) => r.id === state.selectedRootId);
    if (!root) return;

    if (!root.exists) {
      const note = document.createElement('div');
      note.className = 'muted';
      note.textContent = `Mappen finnes ikke på PC-en: ${root.path}`;
      els.folderList.append(note);
      return;
    }

    const q = (els.folderFilter.value || '').trim().toLowerCase();

    // Alltid øverst når filter er tomt (eller matcher rotlabel)
    if (!q || root.label.toLowerCase().includes(q) || 'rotmappe'.includes(q)) {
      els.folderList.append(
        buildFolderRow({
          name: `Åpne rotmappe (${root.label})`,
          subPath: root.path,
          isRoot: true,
          onClick: () => startNewSession(root.id, ''),
        })
      );
    }

    const matches = root.subfolders.filter((f) => !q || f.toLowerCase().includes(q));
    for (const sub of matches) {
      els.folderList.append(
        buildFolderRow({
          name: sub,
          subPath: `${root.path}\\${sub}`,
          isRoot: false,
          onClick: () => startNewSession(root.id, sub),
        })
      );
    }

    if (matches.length === 0 && q) {
      const empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = 'Ingen mapper matchet søket.';
      els.folderList.append(empty);
    }
  }

  function buildFolderRow({ name, subPath, isRoot, onClick }) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'folder-item' + (isRoot ? ' is-root' : '');

    const main = document.createElement('div');
    main.className = 'folder-main';

    const title = document.createElement('span');
    title.className = 'folder-name';
    title.textContent = name;

    const p = document.createElement('span');
    p.className = 'folder-path';
    p.textContent = subPath;

    const arrow = document.createElement('span');
    arrow.className = 'folder-arrow';
    arrow.textContent = '→';

    main.append(title, p);
    btn.append(main, arrow);
    btn.addEventListener('click', onClick);
    return btn;
  }

  async function startNewSession(rootId, subFolder) {
    setError(els.homeError, '');
    try {
      const res = await api('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ rootId, subFolder, cols: 90, rows: 28 }),
      });
      openSession(res.session.id, res.session.displayName);
    } catch (err) {
      setError(els.homeError, err.message);
    }
  }

  function ensureTerminal() {
    if (state.term) return;
    const TerminalCtor = window.Terminal;
    const FitAddonCtor = window.FitAddon && window.FitAddon.FitAddon;
    const term = new TerminalCtor({
      cursorBlink: true,
      fontSize: state.fontSize,
      fontFamily: '"Cascadia Mono", "Cascadia Code", ui-monospace, Consolas, monospace',
      scrollback: 3000,
      convertEol: false,
      theme: {
        background: '#090d12',
        foreground: '#e8eef5',
        cursor: '#e0a63a',
        selectionBackground: 'rgba(224, 166, 58, 0.28)',
      },
    });
    const fitAddon = new FitAddonCtor();
    term.loadAddon(fitAddon);
    term.open(els.termContainer);

    term.onData((data) => {
      sendWs({ type: 'input', data });
    });

    state.term = term;
    state.fitAddon = fitAddon;
  }

  function fitTerminal() {
    if (!state.term || !state.fitAddon || els.termView.hidden) return;
    try {
      state.fitAddon.fit();
      sendWs({ type: 'resize', cols: state.term.cols, rows: state.term.rows });
    } catch {
      // ignorer når skjult
    }
  }

  function setWsStatus(status, bannerText = '') {
    els.wsDot.className = 'dot ' + status;
    if (bannerText) {
      els.termBanner.textContent = bannerText;
      els.termBanner.hidden = false;
    } else {
      els.termBanner.hidden = true;
      els.termBanner.textContent = '';
    }
  }

  function sendWs(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  function closeWsOnly() {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    if (state.ws) {
      const old = state.ws;
      state.ws = null;
      old.onclose = null;
      old.onerror = null;
      old.onmessage = null;
      try {
        old.close();
      } catch {
        // ignorer
      }
    }
  }

  function openSession(id, displayName) {
    state.activeSessionId = id;
    state.activeSessionName = displayName || 'Konsoll';
    els.termTitle.textContent = state.activeSessionName;
    showView('term');
    ensureTerminal();
    state.term.reset();
    requestAnimationFrame(() => {
      fitTerminal();
      connectWs(id);
    });
  }

  function connectWs(id) {
    closeWsOnly();
    setWsStatus('warn', 'Kobler til konsoll …');

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws/${id}`);
    state.ws = ws;

    ws.onopen = () => {
      setWsStatus('ok', '');
      fitTerminal();
    };

    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'snapshot') {
        state.term.reset();
        state.term.write(msg.data);
      } else if (msg.type === 'output') {
        state.term.write(msg.data);
      } else if (msg.type === 'meta') {
        if (msg.displayName) {
          state.activeSessionName = msg.displayName;
          els.termTitle.textContent = msg.displayName;
        }
        if (msg.exited) {
          setWsStatus('off', `Konsollen ble avsluttet (kode ${msg.exitCode}).`);
        }
      } else if (msg.type === 'exit') {
        setWsStatus('off', `Konsollen ble avsluttet (kode ${msg.exitCode}).`);
      }
    };

    ws.onclose = (ev) => {
      if (state.activeSessionId !== id || els.termView.hidden) return;
      if (ev.code === 1000) {
        setWsStatus('off', 'Økten er lukket.');
        return;
      }
      setWsStatus('warn', 'Mistet kontakt — kobler til på nytt …');
      state.reconnectTimer = setTimeout(() => {
        if (state.activeSessionId === id && !els.termView.hidden) {
          connectWs(id);
        }
      }, 2000);
    };

    ws.onerror = () => {
      // onclose tar seg av reconnect
    };
  }

  // Event-lyttere
  els.pairForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    setError(els.pairError, '');
    els.pairSubmit.disabled = true;
    try {
      const res = await api('/api/pair', {
        method: 'POST',
        body: JSON.stringify({
          code: els.pairCode.value.trim(),
          label: els.pairLabel.value.trim() || 'Mobil',
        }),
      });
      state.device = res.device;
      els.pairCode.value = '';
      await loadHome();
      showView('home');
    } catch (err) {
      setError(els.pairError, err.message);
    } finally {
      els.pairSubmit.disabled = false;
    }
  });

  els.refreshBtn.addEventListener('click', () => loadHome());

  els.logoutBtn.addEventListener('click', async () => {
    if (!confirm('Koble fra denne telefonen? Du må pare på nytt fra PC-en for å koble til igjen.')) {
      return;
    }
    try {
      await api('/api/logout', { method: 'POST' });
    } catch {
      // ignorer
    }
    closeWsOnly();
    state.activeSessionId = null;
    showView('pair');
  });

  els.folderFilter.addEventListener('input', () => renderFolders());

  els.termBack.addEventListener('click', async () => {
    closeWsOnly();
    state.activeSessionId = null;
    showView('home');
    await loadHome();
  });

  els.termKill.addEventListener('click', async () => {
    if (!state.activeSessionId) return;
    if (!confirm(`Avslutte konsolløkten "${state.activeSessionName}"?`)) return;
    const id = state.activeSessionId;
    closeWsOnly();
    state.activeSessionId = null;
    try {
      await api(`/api/sessions/${id}`, { method: 'DELETE' });
    } catch {
      // ignorer
    }
    showView('home');
    await loadHome();
  });

  let pcBannerTimer = null;
  els.termPc.addEventListener('click', async () => {
    if (!state.activeSessionId) return;
    els.termPc.disabled = true;
    try {
      await api(`/api/sessions/${state.activeSessionId}/show-on-pc`, { method: 'POST' });
      els.termBanner.textContent = 'Åpnet i konsollvindu på PC-skjermen (Ctrl+] kobler fra PC-vinduet).';
      els.termBanner.hidden = false;
      clearTimeout(pcBannerTimer);
      pcBannerTimer = setTimeout(() => {
        if (els.wsDot.classList.contains('ok')) {
          els.termBanner.hidden = true;
          els.termBanner.textContent = '';
        }
      }, 3000);
    } catch (err) {
      els.termBanner.textContent = err.message || 'Kunne ikke åpne på PC-en.';
      els.termBanner.hidden = false;
    } finally {
      els.termPc.disabled = false;
    }
  });

  els.fontDec.addEventListener('click', () => {
    state.fontSize = clampFont(state.fontSize - 1);
    localStorage.setItem('rk-font', String(state.fontSize));
    if (state.term) {
      state.term.options.fontSize = state.fontSize;
      fitTerminal();
    }
  });

  els.fontInc.addEventListener('click', () => {
    state.fontSize = clampFont(state.fontSize + 1);
    localStorage.setItem('rk-font', String(state.fontSize));
    if (state.term) {
      state.term.options.fontSize = state.fontSize;
      fitTerminal();
    }
  });

  // Hurtigtaster nederst
  for (const btn of document.querySelectorAll('.key-btn')) {
    btn.addEventListener('click', () => {
      const seq = KEY_SEQUENCES[btn.dataset.seq];
      if (seq) sendWs({ type: 'input', data: seq });
    });
  }

  // Prompt-linje nederst (mobilvennlig skriving/diktering)
  function autoResizePrompt() {
    els.promptInput.style.height = 'auto';
    els.promptInput.style.height = Math.min(110, els.promptInput.scrollHeight) + 'px';
  }

  els.promptInput.addEventListener('input', autoResizePrompt);
  els.promptInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      els.promptForm.requestSubmit();
    }
  });

  els.promptForm.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = els.promptInput.value;
    if (!text) {
      sendWs({ type: 'input', data: '\r' });
      return;
    }
    // Normaliser linjeskift og avslutt med Enter
    const normalized = text.replace(/\r\n/g, '\r').replace(/\n/g, '\r');
    sendWs({ type: 'input', data: normalized + '\r' });
    els.promptInput.value = '';
    autoResizePrompt();
  });

  // Tilpass høyde når mobiltastaturet åpnes/lukkes
  function syncViewportHeight() {
    if (window.visualViewport) {
      els.termView.style.height = `${Math.round(window.visualViewport.height)}px`;
    }
    fitTerminal();
  }

  window.addEventListener('resize', syncViewportHeight);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight);
  }

  // Koble til på nytt straks appen kommer tilbake fra bakgrunnen på telefonen
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.activeSessionId && !els.termView.hidden) {
      if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
        connectWs(state.activeSessionId);
      } else {
        fitTerminal();
      }
    }
  });

  init();
})();
