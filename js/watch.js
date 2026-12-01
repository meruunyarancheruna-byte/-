'use strict';
// Live spectating over WebRTC (PeerJS). The host sends what is on their board;
// viewers only watch. Nothing goes through a server except the connection setup.
const Watch = (() => {
  const PREFIX = 'cardtable-';
  const ALPHA = 'abcdefghjkmnpqrstuvwxyz23456789';
  const dlg = $('#watchDlg');
  let peer = null;
  let host = null;      // { code, open, conns: Map(conn -> Set of image ids sent) }
  let lastSent = '';

  const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHA[b % ALPHA.length]).join('');
  const pageUrl = () => location.href.split(/[?#]/)[0];
  const watchUrl = code => `${pageUrl()}?watch=${code}`;
  const hasLib = () => typeof Peer !== 'undefined';

  // ---------- host ----------
  const viewState = () => (replay ? replay.frames[replay.i].state : S);

  function push(conn, sent, st) {
    // Only images of face-up cards are sent, so viewers cannot see face-down cards.
    for (const c of Object.values(st.cards)) {
      if (c.faceUp && c.img && IMG[c.img] && !sent.has(c.img)) {
        conn.send({ t: 'img', id: c.img, url: IMG[c.img] });
        sent.add(c.img);
      }
    }
    conn.send({ t: 'state', state: st });
  }

  function onRender() {
    if (!host || !host.conns.size) return;
    const st = viewState();
    const json = JSON.stringify(st);
    if (json === lastSent) return;
    lastSent = json;
    for (const [conn, sent] of host.conns) push(conn, sent, st);
  }

  function sendAll(msg) {
    if (!host) return;
    for (const conn of host.conns.keys()) conn.send(msg);
  }

  function startHost() {
    if (!hasLib()) return toast('通信ライブラリを読み込めませんでした。ネット接続を確認してください');
    stopHost();
    const code = newCode();
    host = { code, open: false, conns: new Map() };
    peer = new Peer(PREFIX + code);
    peer.on('open', () => { host.open = true; renderDlg(); });
    peer.on('connection', conn => {
      conn.on('open', () => {
        const sent = new Set();
        host.conns.set(conn, sent);
        push(conn, sent, viewState());
        toast('観戦者が入りました');
        renderDlg();
      });
      conn.on('close', () => { host && host.conns.delete(conn); renderDlg(); });
      conn.on('error', () => { host && host.conns.delete(conn); renderDlg(); });
    });
    peer.on('disconnected', () => { if (peer && !peer.destroyed) peer.reconnect(); });
    peer.on('error', err => {
      if (err.type === 'unavailable-id') { startHost(); return; }   // code already taken: pick another
      toast('観戦の通信でエラーが起きました: ' + err.type);
      if (!host || !host.open) { stopHost(); }
      renderDlg();
    });
    renderDlg();
  }

  function stopHost() {
    if (peer) peer.destroy();
    peer = null;
    host = null;
    lastSent = '';
    renderDlg();
  }

  // ---------- viewer ----------
  function setStatus(text) {
    if (!watch) return;
    watch.status = text;
    $('#wbInfo').textContent = `観戦中（${watch.code}）　${text}`;
  }

  function join(raw) {
    const code = String(raw || '').trim().toLowerCase().replace(/^.*watch=/, '').replace(/[^a-z0-9]/g, '');
    if (!code) return toast('ルームのコードを入力してください');
    if (!hasLib()) return toast('通信ライブラリを読み込めませんでした。ネット接続を確認してください');
    if (rec) return toast('記録中は観戦できません');
    if (replay) replayCmd('close');
    stopHost();
    leave(true);
    watch = { code, state: null, status: '' };
    dlg.hidden = true;
    closeMenu();
    closePileView();
    if (mode !== 'play') setMode('play');
    document.body.classList.add('watching');
    $('#watchBar').hidden = false;
    history.replaceState(null, '', watchUrl(code));
    setStatus('接続しています…');
    fit();
    render();
    renderSide();

    const me = watch;
    peer = new Peer();
    const timer = setTimeout(() => {
      if (watch === me && !me.state) setStatus('つながりません。コードと相手の画面を確認してください');
    }, 15000);
    peer.on('open', () => {
      const conn = peer.connect(PREFIX + code, { reliable: true });
      conn.on('open', () => { if (watch === me) setStatus('接続しました'); });
      conn.on('data', msg => { if (watch === me) onData(msg); });
      conn.on('close', () => { if (watch === me) setStatus('接続が切れました'); });
    });
    peer.on('error', err => {
      clearTimeout(timer);
      if (watch !== me) return;
      setStatus(err.type === 'peer-unavailable'
        ? 'ルームが見つかりません。コードと、相手が観戦ルームを開いているかを確認してください'
        : '通信エラー: ' + err.type);
    });
  }

  let renderQueued = false;
  function onData(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'img' && typeof msg.id === 'string' && /^data:image\//.test(msg.url)) {
      IMG[msg.id] = msg.url;   // kept in memory only, never saved
    } else if (msg.t === 'state' && msg.state && Array.isArray(msg.state.zones)) {
      watch.state = msg.state;
      setStatus('');
      if (!renderQueued) {
        renderQueued = true;
        requestAnimationFrame(() => { renderQueued = false; if (watch) { fit(); render(); renderSide(); } });
      }
    } else if (msg.t === 'fx' && typeof msg.cid === 'string') {
      flash(msg.cid);
    } else if (msg.t === 'banner' && typeof msg.text === 'string') {
      showBanner(msg.text.slice(0, 60));
    }
  }

  function leave(quiet) {
    if (!watch) return;
    watch = null;
    if (peer) peer.destroy();
    peer = null;
    document.body.classList.remove('watching');
    $('#watchBar').hidden = true;
    history.replaceState(null, '', pageUrl());
    previewCid = null;
    if (!quiet) { fit(); render(); renderSide(); }
  }

  // ---------- dialog ----------
  function renderDlg() {
    const n = host ? host.conns.size : 0;
    const b = $('#btnWatch');
    b.textContent = host ? `観戦ルーム（${n}人）` : '観戦';
    b.classList.toggle('live', !!host);
    $('#wHostOff').hidden = !!host;
    $('#wHostOn').hidden = !host;
    if (host) {
      $('#wCode').textContent = host.open ? host.code : '準備中…';
      $('#wUrl').value = host.open ? watchUrl(host.code) : '';
      $('#wCount').textContent = host.open ? `観戦者 ${n}人` : 'つなぎ役のサーバーに接続しています…';
      $('#wShare').hidden = !navigator.share;
    }
  }

  $('#btnWatch').onclick = () => { renderDlg(); dlg.hidden = false; };
  $('#wClose').onclick = () => { dlg.hidden = true; };
  $('#wStart').onclick = startHost;
  $('#wStop').onclick = stopHost;
  $('#wCopy').onclick = async () => {
    try { await navigator.clipboard.writeText($('#wUrl').value); toast('URLをコピーしました'); } catch (e) { $('#wUrl').select(); }
  };
  $('#wShare').onclick = () => navigator.share({ title: 'Card Table 観戦', url: $('#wUrl').value }).catch(() => {});
  $('#wJoin').onclick = () => join($('#wJoinCode').value);
  $('#wbLeave').onclick = () => leave(false);

  const q = new URLSearchParams(location.search).get('watch');
  if (q) setTimeout(() => join(q), 0);

  return {
    onRender,
    fx: cid => sendAll({ t: 'fx', cid }),
    banner: text => sendAll({ t: 'banner', text }),
    hosting: () => !!host,
  };
})();
