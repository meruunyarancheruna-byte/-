'use strict';
// Rooms over WebRTC (PeerJS). The room host keeps the real board. One other person can
// join as the opponent and move cards; anyone else can join to watch.
// Only the connection setup goes through the public PeerJS server.
const Watch = (() => {
  const PREFIX = 'cardtable-';
  const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
  const GUEST_SIDE = 1;
  const dlg = $('#watchDlg');
  let peer = null;
  let host = null;      // { code, open, conns: Map(conn -> { role, sent: Set, last, ack }) }

  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHA[b % ALPHA.length]).join('');
  const pageUrl = () => location.href.split(/[?#]/)[0];
  const roomUrl = (code, role) => `${pageUrl()}?${role === 'player' ? 'play' : 'watch'}=${code}`;
  const hasLib = () => typeof Peer !== 'undefined';
  const isImage = url => typeof url === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(url);

  function send(conn, msg) {
    try { if (conn.open) conn.send(msg); } catch (e) { console.warn('send failed', e); }
  }

  // ---------- host ----------
  const player = () => host && [...host.conns.entries()].find(([, i]) => i.role === 'player');
  const hostSide = () => (player() ? 0 : null);

  // The board as one viewer may see it: names and memos of cards they cannot see are removed,
  // and only images of cards they can see are sent.
  function viewFor(st, side, spectator) {
    const out = clone(st);
    const visible = {};
    for (const z of out.zones) {
      for (const id of out.piles[z.id] || []) {
        const c = out.cards[id];
        if (!c) continue;
        const secretHere = side != null && z.side !== side && isSecret(z);
        visible[id] = spectator ? c.faceUp && !secretHere : z.side === side || (c.faceUp && !isSecret(z));
        if (!visible[id]) { delete c.name; delete c.memo; }
      }
    }
    return { st: out, visible };
  }

  function push(conn, info, st) {
    const spectator = info.role !== 'player';
    const side = spectator ? hostSide() : GUEST_SIDE;
    const v = viewFor(st, side, spectator);
    const json = JSON.stringify(v.st) + '|' + info.ack + '|' + side;
    if (json === info.last) return;
    info.last = json;
    for (const [id, c] of Object.entries(v.st.cards)) {
      if (v.visible[id] && c.img && IMG[c.img] && !info.sent.has(c.img)) {
        send(conn, { t: 'img', id: c.img, url: IMG[c.img] });
        info.sent.add(c.img);
      }
    }
    send(conn, { t: 'state', state: v.st, ack: info.ack, side });
  }

  const viewState = () => (replay ? replay.frames[replay.i].state : S);

  function onRender() {
    if (!host) return;
    for (const [conn, info] of host.conns) if (info.role) push(conn, info, viewState());
  }

  function sendAll(msg, except) {
    if (!host) return;
    for (const [conn, info] of host.conns) if (info.role && conn !== except) send(conn, msg);
  }

  function onHostData(conn, info, msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') {
      if (msg.role === 'player' && !player()) {
        info.role = 'player';
        if (replay) replayCmd('close');
        send(conn, { t: 'welcome', side: GUEST_SIDE });
        toast('対戦相手が入りました');
      } else {
        info.role = 'watch';
        if (msg.role === 'player') send(conn, { t: 'full' });
        toast('観戦者が入りました');
      }
      // Everyone's view changes when the opponent arrives (hands become hidden).
      render();
      renderSide();
      onRender();
      renderDlg();
      return;
    }
    if (info.role !== 'player') return;   // spectators cannot change anything
    if (msg.t === 'img' && typeof msg.id === 'string' && isImage(msg.url)) {
      IMG[msg.id] = msg.url;
      info.sent.add(msg.id);
      Store.putImage(msg.id, msg.url);
    } else if (msg.t === 'op' && msg.d && typeof msg.d === 'object') {
      const backup = JSON.stringify(S);
      pushUndo();
      try {
        applyDiff(S, msg.d);
      } catch (e) {
        console.warn('could not apply the opponent\'s change', e);
        S = JSON.parse(backup);
        undoStack.pop();
      }
      info.ack = Math.max(info.ack, +msg.seq || 0);
      const label = typeof msg.label === 'string' ? msg.label.slice(0, 80) : '操作';
      afterChange(`${label}［相手］`);
    } else if (msg.t === 'undo') {
      undo();
    } else if (msg.t === 'redo') {
      redo();
    } else if (msg.t === 'fx' && typeof msg.cid === 'string') {
      if (rec) recordFrame({ label: '発動［相手］', state: clone(S), fx: msg.cid });
      flash(msg.cid, true);
      sendAll({ t: 'fx', cid: msg.cid }, conn);
    }
  }

  function startHost() {
    if (!hasLib()) return toast('通信ライブラリを読み込めませんでした。ネット接続を確認してください');
    stopHost();
    const code = newCode();
    host = { code, open: false, conns: new Map() };
    peer = new Peer(PREFIX + code);
    peer.on('open', () => { host.open = true; renderDlg(); });
    peer.on('connection', conn => {
      const info = { role: null, sent: new Set(), last: '', ack: 0 };
      conn.on('open', () => { host && host.conns.set(conn, info); });
      conn.on('data', msg => { if (host && host.conns.has(conn)) onHostData(conn, info, msg); });
      const gone = () => {
        if (!host || !host.conns.has(conn)) return;
        host.conns.delete(conn);
        if (info.role === 'player') { toast('対戦相手が退出しました'); render(); renderSide(); onRender(); }
        renderDlg();
      };
      conn.on('close', gone);
      conn.on('error', gone);
    });
    peer.on('disconnected', () => { if (peer && !peer.destroyed) peer.reconnect(); });
    peer.on('error', err => {
      if (err.type === 'unavailable-id') { startHost(); return; }   // code already taken: pick another
      if (err.type === 'peer-unavailable') return;
      toast('通信でエラーが起きました: ' + err.type);
      if (host && !host.open) stopHost();
      renderDlg();
    });
    renderDlg();
  }

  function stopHost() {
    const hadPlayer = !!player();
    if (peer) peer.destroy();
    peer = null;
    host = null;
    if (hadPlayer) { render(); renderSide(); }
    renderDlg();
  }

  // ---------- joining someone else's room ----------
  function setStatus(text) {
    if (!watch) return;
    watch.status = text;
    const what = watch.role === 'player' ? '対戦中' : '観戦中';
    $('#wbInfo').textContent = `${what}（${watch.code}）${text ? '　' + text : ''}`;
  }

  function becomeSpectator() {
    // Back to our own board, and watch theirs instead.
    restoreOwnBoard();
    watch.role = 'watch';
    watch.side = null;
    document.body.classList.remove('guest');
    document.body.classList.add('watching');
    history.replaceState(null, '', roomUrl(watch.code, 'watch'));
    fit();
    render();
    renderSide();
  }

  function restoreOwnBoard() {
    if (!watch || !watch.own) return;
    S = watch.own.S;
    undoStack = watch.own.undo;
    redoStack = watch.own.redo;
    watch.own = null;
  }

  function join(raw, role) {
    const code = String(raw || '').trim().toLowerCase().replace(/^.*(watch|play)=/, '').replace(/[^a-z0-9]/g, '');
    if (!code) return toast('ルームのコードを入力してください');
    if (!hasLib()) return toast('通信ライブラリを読み込めませんでした。ネット接続を確認してください');
    if (rec) return toast('記録中は入れません。先に記録を終了してください');
    if (replay) replayCmd('close');
    stopHost();
    leave(true);
    watch = { code, role, state: null, status: '', side: role === 'player' ? GUEST_SIDE : null, pending: [], seq: 0, conn: null, own: null };
    if (role === 'player') {
      // Keep our own board aside; the shared board replaces it until we leave.
      watch.own = { S, undo: undoStack, redo: redoStack };
      S = Object.assign(clone(EMPTY_STATE), { bw: boardW(S), bh: boardH(S) });
      undoStack = [];
      redoStack = [];
    }
    dlg.hidden = true;
    closeMenu();
    closePileView();
    selZone = null;
    previewCid = null;
    if (mode !== 'play') setMode('play');
    document.body.classList.toggle('watching', role !== 'player');
    document.body.classList.toggle('guest', role === 'player');
    $('#watchBar').hidden = false;
    history.replaceState(null, '', roomUrl(code, role));
    setStatus('接続しています…');
    fit();
    render();
    renderSide();

    const me = watch;
    peer = new Peer();
    const timer = setTimeout(() => {
      if (watch === me && !me.connected) setStatus('つながりません。コードと相手の画面を確認してください');
    }, 15000);
    peer.on('open', () => {
      const conn = peer.connect(PREFIX + code, { reliable: true });
      me.conn = conn;
      conn.on('open', () => {
        if (watch !== me) return;
        me.connected = true;
        send(conn, { t: 'hello', role: me.role });
        setStatus('接続しました');
      });
      conn.on('data', msg => { if (watch === me) onGuestData(msg); });
      conn.on('close', () => { if (watch === me) { me.connected = false; setStatus('接続が切れました'); } });
    });
    peer.on('error', err => {
      clearTimeout(timer);
      if (watch !== me) return;
      setStatus(err.type === 'peer-unavailable'
        ? 'ルームが見つかりません。コードと、相手がルームを開いているかを確認してください'
        : '通信エラー: ' + err.type);
    });
  }

  let renderQueued = false;
  function redraw() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (!watch) return;
      fit();
      render();
      renderSide();
      refreshPileView();
    });
  }

  function onGuestData(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'welcome') {
      setStatus('');
    } else if (msg.t === 'full') {
      toast('対戦相手はもういるので、観戦で入りました');
      becomeSpectator();
      setStatus('');
    } else if (msg.t === 'img' && typeof msg.id === 'string' && isImage(msg.url)) {
      IMG[msg.id] = msg.url;   // kept in memory only, never saved
    } else if (msg.t === 'state' && msg.state && Array.isArray(msg.state.zones)) {
      if (watch.role === 'player') {
        // Changes the host has not confirmed yet are put back on top, so our moves do not flicker.
        const ack = +msg.ack || 0;
        watch.pending = watch.pending.filter(p => p.seq > ack);
        const st = msg.state;
        for (const p of watch.pending) {
          try { applyDiff(st, p.d); } catch (e) { console.warn(e); }
        }
        S = st;
        if (selZone && !zoneById(selZone)) selZone = null;
      } else {
        watch.state = msg.state;
        watch.side = msg.side === 0 ? 0 : null;
      }
      if (watch.status && watch.status !== 'つながりません。コードと相手の画面を確認してください') setStatus('');
      redraw();
    } else if (msg.t === 'fx' && typeof msg.cid === 'string') {
      flash(msg.cid, true);
    } else if (msg.t === 'banner' && typeof msg.text === 'string') {
      showBanner(msg.text.slice(0, 60), true);
    }
  }

  function guestSend(msg) {
    if (!watch || !watch.conn || !watch.conn.open) { toast('接続が切れています'); return false; }
    send(watch.conn, msg);
    return true;
  }

  function leave(quiet) {
    if (!watch) return;
    restoreOwnBoard();
    watch = null;
    if (peer) peer.destroy();
    peer = null;
    document.body.classList.remove('watching', 'guest');
    $('#watchBar').hidden = true;
    history.replaceState(null, '', pageUrl());
    previewCid = null;
    selZone = null;
    if (!quiet) { closePileView(); fit(); render(); renderSide(); }
  }

  // ---------- dialog ----------
  function renderDlg() {
    const viewers = host ? [...host.conns.values()].filter(i => i.role === 'watch').length : 0;
    const hasPlayer = !!player();
    const b = $('#btnWatch');
    b.textContent = host ? `ルーム（${hasPlayer ? '対戦中・' : ''}観戦${viewers}人）` : 'ルーム';
    b.classList.toggle('live', !!host);
    $('#wHostOff').hidden = !!host;
    $('#wHostOn').hidden = !host;
    if (host) {
      $('#wCode').textContent = host.open ? host.code : '準備中…';
      $('#wUrlPlay').value = host.open ? roomUrl(host.code, 'player') : '';
      $('#wUrlWatch').value = host.open ? roomUrl(host.code, 'watch') : '';
      $('#wCount').textContent = host.open
        ? `対戦相手: ${hasPlayer ? '接続中' : 'まだいません'}　観戦者: ${viewers}人`
        : 'つなぎ役のサーバーに接続しています…';
      for (const el of document.querySelectorAll('.wShare')) el.hidden = !navigator.share;
    }
  }

  async function copy(input) {
    try { await navigator.clipboard.writeText(input.value); toast('URLをコピーしました'); } catch (e) { input.select(); }
  }

  $('#btnWatch').onclick = () => { renderDlg(); dlg.hidden = false; };
  $('#wClose').onclick = () => { dlg.hidden = true; };
  $('#wStart').onclick = startHost;
  $('#wStop').onclick = () => {
    if (player() && !confirm('ルームを閉じると、対戦相手との接続も切れます。よろしいですか？')) return;
    stopHost();
  };
  dlg.addEventListener('click', e => {
    const t = e.target.closest('[data-copy],[data-share]');
    if (!t) return;
    const input = $(t.dataset.copy || t.dataset.share);
    if (t.dataset.copy) copy(input);
    else navigator.share({ title: 'Card Table', url: input.value }).catch(() => {});
  });
  $('#wJoinPlay').onclick = () => join($('#wJoinCode').value, 'player');
  $('#wJoinWatch').onclick = () => join($('#wJoinCode').value, 'watch');
  $('#wbLeave').onclick = () => {
    if (watch && watch.role === 'player' && !confirm('対戦から抜けて、自分の盤面に戻ります。よろしいですか？')) return;
    leave(false);
  };

  const params = new URLSearchParams(location.search);
  if (params.get('play')) setTimeout(() => join(params.get('play'), 'player'), 0);
  else if (params.get('watch')) setTimeout(() => join(params.get('watch'), 'watch'), 0);

  return {
    onRender,
    side: () => (watch ? null : hostSide()),
    fx: cid => {
      if (host) sendAll({ t: 'fx', cid });
      else if (watch && watch.role === 'player') guestSend({ t: 'fx', cid });
    },
    banner: text => sendAll({ t: 'banner', text }),
    sendOp: (d, label) => {
      watch.seq++;
      watch.pending.push({ seq: watch.seq, d });
      guestSend({ t: 'op', seq: watch.seq, d, label });
    },
    sendImg: (id, url) => guestSend({ t: 'img', id, url }),
    remote: kind => guestSend({ t: kind }),
  };
})();
