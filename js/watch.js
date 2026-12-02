'use strict';
// Rooms through Firebase Realtime Database. The room host keeps the real board and
// writes what each viewer may see; one other person can join as the opponent and send
// changes; anyone with the code can watch.
//
// rooms/<code>/
//   meta    { host: uid, player: uid?, created }
//   pview   { json, ack, side }   the opponent's view   (opponent and host can read)
//   pimg/<id>  card images the opponent may see
//   wview   { json, side }        the spectators' view  (anyone signed in can read)
//   wimg/<id>  card images spectators may see
//   ev      { n, t, cid?, text? } latest effect (activation flash, caption)
//   ops/<push> { seq, json }      the opponent's changes, removed by the host once applied
//   up/<id>    images the opponent imported
//   watchers/<uid>  true while watching
// Values that may hold empty arrays are sent as JSON text, because the database drops them.
const Watch = (() => {
  const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
  const GUEST_SIDE = 1;
  const PUSH_MS = 80;
  const dlg = $('#watchDlg');
  let db = null;
  let uid = null;
  let host = null;   // { code, ref, open, player, viewers, sentP, sentW, lastP, lastW, ack, evN, unsub: [] }

  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHA[b % ALPHA.length]).join('');
  const pageUrl = () => location.href.split(/[?#]/)[0];
  const roomUrl = (code, role) => `${pageUrl()}?${role === 'player' ? 'play' : 'watch'}=${code}`;
  const isImage = url => typeof url === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(url);
  const parse = text => { try { return JSON.parse(text); } catch (e) { return null; } };

  // Signs in anonymously (once) and returns the database.
  async function connect() {
    if (db && uid) return db;
    if (typeof firebase === 'undefined' || typeof FIREBASE_CONFIG === 'undefined') {
      throw new Error('通信ライブラリを読み込めませんでした。ネット接続を確認してください');
    }
    if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
    const cred = firebase.auth().currentUser || (await firebase.auth().signInAnonymously()).user;
    uid = cred.uid;
    db = firebase.database();
    return db;
  }

  // Keeps listeners so they can all be removed when the room closes.
  function listen(list, ref, event, fn) {
    ref.on(event, fn, err => { console.warn('listener stopped', err); });
    list.push(() => ref.off(event, fn));
  }

  const errText = e => (e && /permission/i.test(String(e.code || e.message)) ? '権限がありません（データベースのルールを確認してください）' : (e && e.message) || String(e));

  // ---------- host ----------
  const hostSide = () => (host && host.player ? 0 : null);

  // The board as one viewer may see it: names, memos and recognised cards (ygo) of cards they
  // cannot see are removed, and only images of cards they can see are listed.
  function viewFor(st, side, spectator) {
    const out = clone(st);
    const visible = {};
    for (const z of out.zones) {
      for (const id of out.piles[z.id] || []) {
        const c = out.cards[id];
        if (!c) continue;
        const secretHere = side != null && z.side !== side && isSecret(z) && !c.revealed;
        visible[id] = spectator ? c.faceUp && !secretHere : z.side === side || (c.faceUp && (!isSecret(z) || !!c.revealed));
        // Face down, but the owner lets others look (for a moment, for a card shown from a pile).
        if (c.peek && !c.faceUp && (!c.peekUntil || Date.now() < c.peekUntil)) visible[id] = true;
        if (!visible[id]) { delete c.name; delete c.memo; delete c.ygo; delete c.ygoAlt; }
      }
    }
    return { st: out, visible };
  }

  const viewState = () => (replay ? replay.frames[replay.i].state : S);

  function pushViews() {
    if (!host || !host.open) return;
    const st = viewState();
    const updates = {};
    const addImages = (v, sent, path) => {
      for (const [id, c] of Object.entries(v.st.cards)) {
        if (v.visible[id] && c.img && IMG[c.img] && !sent.has(c.img)) {
          updates[`${path}/${c.img}`] = IMG[c.img];
          sent.add(c.img);
        }
      }
    };
    if (host.player) {
      const v = viewFor(st, GUEST_SIDE, false);
      const json = JSON.stringify(v.st);
      const key = json + '|' + host.ack;
      if (key !== host.lastP) {
        addImages(v, host.sentP, 'pimg');
        updates.pview = { json, ack: host.ack, side: GUEST_SIDE };
        host.lastP = key;
      }
    }
    if (host.viewers > 0) {
      const side = hostSide();
      const v = viewFor(st, side, true);
      const json = JSON.stringify(v.st);
      const key = json + '|' + side;
      if (key !== host.lastW) {
        addImages(v, host.sentW, 'wimg');
        updates.wview = { json, side };
        host.lastW = key;
      }
    }
    if (Object.keys(updates).length) host.ref.update(updates).catch(e => toast('送信できませんでした: ' + errText(e)));
  }

  let pushTimer = null;
  function onRender() {
    if (!host || !host.open || pushTimer) return;
    pushTimer = setTimeout(() => { pushTimer = null; pushViews(); }, PUSH_MS);
  }

  function sendEvent(e) {
    if (!host || !host.open) return;
    host.evN++;
    host.ref.child('ev').set(Object.assign({ n: host.evN, by: uid }, e)).catch(() => {});
  }

  function onOp(snap) {
    const op = snap.val();
    snap.ref.remove().catch(() => {});
    if (!op || !host) return;
    const msg = parse(op.json) || {};
    if (msg.kind === 'undo') undo();
    else if (msg.kind === 'redo') redo();
    else if (msg.kind === 'fx' && typeof msg.cid === 'string') {
      if (rec) recordFrame({ label: '発動［相手］', state: clone(S), fx: msg.cid });
      flash(msg.cid, true);
      sendEvent({ t: 'fx', cid: msg.cid });
    } else if (msg.d && typeof msg.d === 'object') {
      const backup = JSON.stringify(S);
      pushUndo();
      try {
        applyDiff(S, msg.d);
      } catch (e) {
        console.warn('could not apply the opponent\'s change', e);
        S = JSON.parse(backup);
        undoStack.pop();
      }
      const label = typeof msg.label === 'string' ? msg.label.slice(0, 80) : '操作';
      host.ack = Math.max(host.ack, +op.seq || 0);
      afterChange(`${label}［相手］`);
    }
    host.ack = Math.max(host.ack, +op.seq || 0);
    onRender();
  }

  async function startHost() {
    if (host) return;
    if (watch) return toast('ほかの人のルームに入っているあいだは作れません');
    let database;
    try { database = await connect(); } catch (e) { return toast(errText(e)); }
    host = { code: null, ref: null, open: false, player: null, viewers: 0, sentP: new Set(), sentW: new Set(), lastP: '', lastW: '', ack: 0, evN: 0, unsub: [] };
    renderDlg();
    // Pick a code no one is using: creating the room fails if it already exists.
    for (let tries = 0; tries < 5 && host; tries++) {
      const code = newCode();
      const ref = database.ref('rooms/' + code);
      try {
        await ref.set({ meta: { host: uid, created: firebase.database.ServerValue.TIMESTAMP } });
        host.code = code;
        host.ref = ref;
        break;
      } catch (e) {
        if (tries === 4 || !/permission/i.test(String(e.code || e.message))) {
          toast('ルームを作れませんでした: ' + errText(e));
          host = null;
          renderDlg();
          return;
        }
      }
    }
    if (!host) return;
    // The room disappears when this page closes or loses its connection for good.
    host.ref.onDisconnect().remove();
    host.open = true;
    listen(host.unsub, host.ref.child('meta/player'), 'value', snap => {
      const p = snap.val();
      if (p === host.player) return;
      const had = host.player;
      host.player = p;
      host.lastP = '';
      if (p) {
        if (replay) replayCmd('close');
        toast('対戦相手が入りました');
      } else if (had) toast('対戦相手が退出しました');
      // Everyone's view changes when the opponent arrives or leaves (hands become hidden or shown).
      host.lastW = '';
      render();
      renderSide();
      renderDlg();
    });
    listen(host.unsub, host.ref.child('watchers'), 'value', snap => {
      const n = snap.numChildren();
      if (n > host.viewers) toast('観戦者が入りました');
      host.viewers = n;
      host.lastW = '';
      onRender();
      renderDlg();
    });
    listen(host.unsub, host.ref.child('up'), 'child_added', snap => {
      const url = snap.val();
      if (isImage(url)) {
        IMG[snap.key] = url;
        host.sentP.add(snap.key);
        Store.putImage(snap.key, url);
        render();
      }
      snap.ref.remove().catch(() => {});
    });
    listen(host.unsub, host.ref.child('ops'), 'child_added', onOp);
    renderDlg();
    onRender();
  }

  function stopHost() {
    if (!host) return;
    const h = host;
    host = null;
    h.unsub.forEach(f => f());
    if (h.ref) {
      h.ref.onDisconnect().cancel();
      h.ref.remove().catch(() => {});
    }
    if (h.player) { render(); renderSide(); }
    renderDlg();
  }

  // ---------- joining someone else's room ----------
  function setStatus(text) {
    if (!watch) return;
    watch.status = text;
    const what = watch.role === 'player' ? '対戦中' : '観戦中';
    $('#wbInfo').textContent = `${what}（${watch.code}）${text ? '　' + text : ''}`;
  }

  function restoreOwnBoard() {
    if (!watch || !watch.own) return;
    S = watch.own.S;
    undoStack = watch.own.undo;
    redoStack = watch.own.redo;
    watch.own = null;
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

  function enterUi(code, role) {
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
  }

  function onState(view) {
    if (!view || typeof view.json !== 'string') return;
    const st = parse(view.json);
    if (!st || !Array.isArray(st.zones)) return;
    if (watch.role === 'player') {
      // Changes the host has not applied yet are put back on top, so our moves do not flicker.
      const ack = +view.ack || 0;
      watch.pending = watch.pending.filter(p => p.seq > ack);
      for (const p of watch.pending) {
        try { applyDiff(st, p.d); } catch (e) { console.warn(e); }
      }
      S = st;
      if (selZone && !zoneById(selZone)) selZone = null;
    } else {
      watch.state = st;
      watch.side = view.side === 0 ? 0 : null;
    }
    setStatus('');
    redraw();
  }

  function listenEvents(me, ref) {
    let first = true;
    listen(me.unsub, ref.child('ev'), 'value', snap => {
      const e = snap.val();
      if (first) { first = false; return; }   // an effect from before we arrived
      if (!e || e.by === uid || watch !== me) return;
      if (e.t === 'fx' && typeof e.cid === 'string') flash(e.cid, true);
      if (e.t === 'banner' && typeof e.text === 'string') showBanner(e.text.slice(0, 60), true);
    });
  }

  async function join(raw, role) {
    const code = String(raw || '').trim().toLowerCase().replace(/^.*(watch|play)=/, '').replace(/[^a-z0-9]/g, '');
    if (!code) return toast('ルームのコードを入力してください');
    if (rec) return toast('記録中は入れません。先に記録を終了してください');
    if (replay) replayCmd('close');
    stopHost();
    leave(true);
    const me = { code, role, state: null, status: '', side: role === 'player' ? GUEST_SIDE : null, pending: [], seq: 0, own: null, unsub: [], ref: null, connected: false };
    watch = me;
    if (role === 'player') {
      // Keep our own board aside; the shared board replaces it until we leave.
      me.own = { S, undo: undoStack, redo: redoStack };
      S = Object.assign(clone(EMPTY_STATE), { bw: boardW(S), bh: boardH(S) });
      undoStack = [];
      redoStack = [];
    }
    enterUi(code, role);

    let database;
    try { database = await connect(); } catch (e) { if (watch === me) setStatus(errText(e)); return; }
    if (watch !== me) return;
    const ref = database.ref('rooms/' + code);
    me.ref = ref;
    let meta;
    try { meta = (await ref.child('meta').once('value')).val(); } catch (e) { if (watch === me) setStatus(errText(e)); return; }
    if (watch !== me) return;
    if (!meta) {
      setStatus('ルームが見つかりません。コードと、相手がルームを開いているかを確認してください');
      return;
    }
    if (role === 'player') {
      // Take the opponent's seat if it is free.
      const seat = ref.child('meta/player');
      let ok = false;
      try {
        const r = await seat.transaction(cur => (cur == null || cur === uid ? uid : undefined));
        ok = r.committed && r.snapshot.val() === uid;
      } catch (e) { console.warn(e); }
      if (watch !== me) return;
      if (ok) {
        seat.onDisconnect().remove();
      } else {
        toast('対戦相手はもういるので、観戦で入りました');
        restoreOwnBoard();
        me.role = 'watch';
        me.side = null;
        role = 'watch';
        enterUi(code, 'watch');
      }
    }
    me.connected = true;
    if (role === 'player') {
      listen(me.unsub, ref.child('pview'), 'value', snap => { if (watch === me) onState(snap.val()); });
      listen(me.unsub, ref.child('pimg'), 'child_added', snap => { if (isImage(snap.val())) { IMG[snap.key] = snap.val(); redraw(); } });
    } else {
      const w = ref.child('watchers/' + uid);
      w.set(true).catch(e => setStatus(errText(e)));
      w.onDisconnect().remove();
      me.unsub.push(() => { w.onDisconnect().cancel(); w.remove().catch(() => {}); });
      listen(me.unsub, ref.child('wview'), 'value', snap => { if (watch === me) onState(snap.val()); });
      listen(me.unsub, ref.child('wimg'), 'child_added', snap => { if (isImage(snap.val())) { IMG[snap.key] = snap.val(); redraw(); } });
    }
    listenEvents(me, ref);
    // The room is gone when the host closes it.
    listen(me.unsub, ref.child('meta/host'), 'value', snap => {
      if (watch === me && snap.val() == null) setStatus('ルームが閉じられました');
    });
    setStatus(me.state || role === 'player' ? '' : '相手の盤面を待っています…');
  }

  function guestSend(path, value) {
    if (!watch || !watch.ref || !watch.connected) { toast('接続していません'); return; }
    watch.ref.child(path).set(value).catch(e => toast('送信できませんでした: ' + errText(e)));
  }

  function guestOp(msg) {
    if (!watch || !watch.ref || !watch.connected) { toast('接続していません'); return 0; }
    watch.seq++;
    watch.ref.child('ops').push({ seq: watch.seq, json: JSON.stringify(msg) })
      .catch(e => toast('送信できませんでした: ' + errText(e)));
    return watch.seq;
  }

  function leave(quiet) {
    if (!watch) return;
    const me = watch;
    restoreOwnBoard();
    watch = null;
    me.unsub.forEach(f => f());
    if (me.ref && me.role === 'player' && me.connected) {
      const seat = me.ref.child('meta/player');
      seat.onDisconnect().cancel();
      // The rules only let us clear the seat while it is ours.
      seat.remove().catch(() => {});
    }
    document.body.classList.remove('watching', 'guest');
    $('#watchBar').hidden = true;
    history.replaceState(null, '', pageUrl());
    previewCid = null;
    selZone = null;
    if (!quiet) { closePileView(); fit(); render(); renderSide(); }
  }

  // ---------- dialog ----------
  function renderDlg() {
    const viewers = host ? host.viewers : 0;
    const hasPlayer = !!(host && host.player);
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
        : 'サーバーに接続しています…';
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
    if (host && host.player && !confirm('ルームを閉じると、対戦相手との接続も切れます。よろしいですか？')) return;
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
    hosting: () => !!host,
    fx: cid => {
      if (host) sendEvent({ t: 'fx', cid });
      else if (watch && watch.role === 'player') guestOp({ kind: 'fx', cid });
    },
    banner: text => { if (host) sendEvent({ t: 'banner', text }); },
    sendOp: (d, label) => {
      const seq = guestOp({ d, label });
      if (seq) watch.pending.push({ seq, d });
    },
    sendImg: (id, url) => guestSend('up/' + id, url),
    remote: kind => guestOp({ kind }),
  };
})();
