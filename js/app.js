'use strict';
// Generic card table: configurable zones, drag-and-drop cards, undo, record/replay.

const BW = 1000, BH = 820;   // board size in board units
const CW = 60, CH = 86;      // card size in board units
const SNAP = 10;

const TYPE_LABEL = { slot: '置き場', pile: '山', spread: '横並び' };
const FACE_LABEL = { keep: 'そのまま', up: '表向き', down: '裏向き' };

const $ = s => document.querySelector(s);
const board = $('#board');

const clone = o => JSON.parse(JSON.stringify(o));
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const snap = v => Math.round(v / SNAP) * SNAP;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

let S = null;            // current state: { zones, cards, piles }
const IMG = {};          // image id -> data URL
let mode = 'play';
let selZone = null;
let undoStack = [];
let rec = null;          // { frames: [{label, state}] } while recording
let lastReplay = null;   // frames of the last recording
let replay = null;       // { frames, i, timer } while replaying
let scale = 1;

// ---------- state helpers ----------
const zoneById = id => S.zones.find(z => z.id === id);
const pileOf = zid => S.piles[zid] || (S.piles[zid] = []);

function locate(cid) {
  for (const zid in S.piles) {
    const i = S.piles[zid].indexOf(cid);
    if (i >= 0) return { zid, i };
  }
  return null;
}

function makeZone(p) {
  const base = {
    slot: { w: 80, h: 106, face: 'keep' },
    pile: { w: 80, h: 106, face: 'down' },
    spread: { w: 400, h: 106, face: 'up' },
  }[p.type];
  return Object.assign({ id: uid('z'), name: TYPE_LABEL[p.type], x: 20, y: 20, color: '#3b4a6b', side: 0, drawTo: null }, base, p);
}

function mirrorOf(zones) {
  const map = {};
  const copies = zones.map(z => {
    const c = Object.assign({}, z, {
      id: uid('z'), name: z.name + '（相手）',
      x: BW - z.x - z.w, y: BH - z.y - z.h, side: 1,
    });
    map[z.id] = c.id;
    return c;
  });
  copies.forEach(c => { c.drawTo = c.drawTo ? (map[c.drawTo] || null) : null; });
  return copies;
}

function defaultZones() {
  const hand = makeZone({ type: 'spread', name: '手札', x: 150, y: 700, w: 600, color: '#4a3b6b' });
  const deck = makeZone({ type: 'pile', name: '山札', x: 820, y: 560, color: '#2f5a4a', drawTo: hand.id });
  const discard = makeZone({ type: 'pile', name: '捨て札', x: 820, y: 440, face: 'up', color: '#5a3a2f' });
  const zones = [hand, deck, discard];
  for (let i = 0; i < 4; i++) {
    zones.push(makeZone({ type: 'slot', name: '場' + (i + 1), x: 250 + i * 100, y: 460 }));
  }
  return zones.concat(mirrorOf(zones));
}

const newState = () => ({ zones: defaultZones(), cards: {}, piles: {} });

function moveCard(cid, toZid, index) {
  const loc = locate(cid);
  if (loc) S.piles[loc.zid].splice(loc.i, 1);
  const arr = pileOf(toZid);
  if (index == null || index > arr.length) index = arr.length;
  arr.splice(index, 0, cid);
  const z = zoneById(toZid), c = S.cards[cid];
  if (z.face === 'up') c.faceUp = true;
  else if (z.face === 'down') c.faceUp = false;
  if (z.type !== 'slot') c.rot = false;
}

function shuffle(zid) {
  const a = pileOf(zid);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

function drawTarget(z) {
  return (z.drawTo && zoneById(z.drawTo)) || S.zones.find(o => o.type === 'spread' && o.side === z.side) || null;
}

// ---------- undo / record ----------
function pushUndo() {
  undoStack.push(JSON.stringify(S));
  if (undoStack.length > 200) undoStack.shift();
}

function afterChange(label) {
  if (rec) rec.frames.push({ label, state: clone(S) });
  save();
  render();
  renderSide();
  refreshPileView();
}

function act(label, fn) {
  pushUndo();
  fn();
  afterChange(label);
}

function undo() {
  if (replay) return;
  const s = undoStack.pop();
  if (!s) return toast('これ以上は戻せません');
  S = JSON.parse(s);
  if (selZone && !zoneById(selZone)) selZone = null;
  afterChange('元に戻す');
}

function save() {
  if (!Store.saveState(S)) toast('保存に失敗しました（容量不足の可能性があります）');
}

// ---------- rendering ----------
function div(cls) {
  const d = document.createElement('div');
  if (cls) d.className = cls;
  return d;
}

function place(el, x, y, w, h) {
  el.style.left = x + 'px';
  el.style.top = y + 'px';
  if (w != null) { el.style.width = w + 'px'; el.style.height = h + 'px'; }
}

function cardSlots(z, arr) {
  const n = arr.length, out = [];
  if (!n) return out;
  const cy = z.y + (z.h - CH) / 2;
  if (z.type === 'pile') {
    out.push({ id: arr[n - 1], x: z.x + (z.w - CW) / 2, y: cy });
  } else if (z.type === 'slot') {
    const cx = z.x + (z.w - CW) / 2;
    arr.forEach((id, i) => out.push({ id, x: cx + (i - (n - 1)) * 6, y: cy }));
  } else {
    const avail = z.w - 8 - CW;
    const step = n > 1 ? Math.min(CW + 6, avail / (n - 1)) : 0;
    arr.forEach((id, i) => out.push({ id, x: z.x + 4 + i * step, y: cy }));
  }
  return out;
}

function cardEl(c, x, y, z, n) {
  const el = div('card');
  el.dataset.card = c.id;
  el.dataset.zone = z.id;
  place(el, x, y, CW, CH);
  if (c.faceUp && IMG[c.img]) el.style.backgroundImage = `url(${IMG[c.img]})`;
  else el.classList.add('back');
  if (c.rot) el.classList.add('rot');
  if (z.type === 'pile' && n > 1) el.classList.add('stack');
  if (c.counter) {
    const b = div('counter');
    b.textContent = c.counter;
    el.append(b);
  }
  return el;
}

function render() {
  const st = replay ? replay.frames[replay.i].state : S;
  board.textContent = '';
  board.classList.toggle('editing', mode === 'edit');
  const labels = [];
  for (const z of st.zones) {
    const el = div('zone ' + z.type);
    el.dataset.zone = z.id;
    place(el, z.x, z.y, z.w, z.h);
    el.style.setProperty('--zc', z.color || '#3b4a6b');
    if (mode === 'edit') {
      if (z.id === selZone) el.classList.add('sel');
      el.append(div('handle'));
    }
    board.append(el);
    const arr = st.piles[z.id] || [];
    if (mode !== 'edit') {
      for (const p of cardSlots(z, arr)) board.append(cardEl(st.cards[p.id], p.x, p.y, z, arr.length));
    }
    labels.push([z, arr.length]);
  }
  for (const [z, n] of labels) {
    const l = div('zlabel');
    l.textContent = z.name + (n && (z.type !== 'slot' || n > 1) ? ` ${n}` : '');
    place(l, z.x + 2, z.y + 2);
    board.append(l);
  }
}

function fit() {
  const wrap = $('#boardWrap');
  const w = wrap.clientWidth - 8;
  const top = wrap.getBoundingClientRect().top;
  const h = window.innerHeight - top - (replay ? 60 : 8);
  const byW = w / BW;
  const byH = h / BH;
  scale = Math.max(0.25, window.innerWidth > 800 ? Math.min(byW, byH) : byW);
  const sc = $('#boardScaler');
  sc.style.width = BW * scale + 'px';
  sc.style.height = BH * scale + 'px';
  board.style.transform = `scale(${scale})`;
}

function boardPt(cx, cy) {
  const r = board.getBoundingClientRect();
  return { x: (cx - r.left) / scale, y: (cy - r.top) / scale };
}

function zoneAt(p) {
  for (let i = S.zones.length - 1; i >= 0; i--) {
    const z = S.zones[i];
    if (p.x >= z.x && p.x <= z.x + z.w && p.y >= z.y && p.y <= z.y + z.h) return z;
  }
  return null;
}

// ---------- side panel ----------
function renderSide() {
  $('#playPanel').hidden = mode !== 'play';
  $('#editPanel').hidden = mode !== 'edit';
  if (mode === 'edit') renderZoneForm();
}

function showPreview(cid) {
  const pv = $('#preview');
  const c = S.cards[cid];
  pv.textContent = '';
  if (c && IMG[c.img]) {
    const im = document.createElement('img');
    im.src = IMG[c.img];
    im.alt = 'カード';
    pv.append(im);
    pv.classList.remove('empty');
  }
}

function field(label, input) {
  const l = document.createElement('label');
  l.className = 'field';
  const s = document.createElement('span');
  s.textContent = label;
  l.append(s, input);
  return l;
}

function selectEl(options, value) {
  const s = document.createElement('select');
  for (const [v, t] of options) {
    const o = document.createElement('option');
    o.value = v;
    o.textContent = t;
    if (v === value) o.selected = true;
    s.append(o);
  }
  return s;
}

function renderZoneForm() {
  const f = $('#zoneForm');
  f.textContent = '';
  const z = selZone && zoneById(selZone);
  if (!z) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = 'ゾーンをクリックすると設定を変更できます。';
    f.append(p);
    return;
  }
  const update = (fn) => act('ゾーン変更', () => fn(zoneById(z.id)));

  const name = document.createElement('input');
  name.value = z.name;
  name.onchange = () => update(o => { o.name = name.value || o.name; });
  f.append(field('名前', name));

  const type = selectEl(Object.entries(TYPE_LABEL), z.type);
  type.onchange = () => update(o => { o.type = type.value; });
  f.append(field('種類', type));

  const face = selectEl(Object.entries(FACE_LABEL), z.face);
  face.onchange = () => update(o => { o.face = face.value; });
  f.append(field('置いたときの向き', face));

  if (z.type === 'pile') {
    const opts = [['', '自動（同じ側の横並び）']].concat(S.zones.filter(o => o.id !== z.id).map(o => [o.id, o.name]));
    const dt = selectEl(opts, z.drawTo || '');
    dt.onchange = () => update(o => { o.drawTo = dt.value || null; });
    f.append(field('引いたカードの行き先', dt));
  }

  const side = selectEl([['0', '自分'], ['1', '相手']], String(z.side));
  side.onchange = () => update(o => { o.side = +side.value; });
  f.append(field('所属', side));

  const color = document.createElement('input');
  color.type = 'color';
  color.value = z.color || '#3b4a6b';
  color.onchange = () => update(o => { o.color = color.value; });
  f.append(field('色', color));

  for (const [k, label] of [['w', '幅'], ['h', '高さ']]) {
    const n = document.createElement('input');
    n.type = 'number';
    n.min = 40;
    n.step = SNAP;
    n.value = z[k];
    n.onchange = () => update(o => { o[k] = clamp(snap(+n.value || 40), 40, k === 'w' ? BW : BH); });
    f.append(field(label, n));
  }

  const del = document.createElement('button');
  del.className = 'danger';
  del.textContent = 'このゾーンを削除';
  del.onclick = () => {
    const n = pileOf(z.id).length;
    if (n && !confirm(`このゾーンにあるカード${n}枚も削除されます。よろしいですか？`)) return;
    act('ゾーン削除', () => {
      for (const cid of pileOf(z.id)) delete S.cards[cid];
      delete S.piles[z.id];
      S.zones = S.zones.filter(o => o.id !== z.id);
      S.zones.forEach(o => { if (o.drawTo === z.id) o.drawTo = null; });
      selZone = null;
    });
  };
  const row = div('btnrow');
  row.append(del);
  f.append(row);
}

// ---------- menu ----------
let menuOpenedAt = 0;

function openMenu(items, x, y) {
  const m = $('#menu');
  m.textContent = '';
  for (const it of items) {
    if (it.header) {
      const h = div('mh');
      h.textContent = it.header;
      m.append(h);
    } else if (it.sep) {
      m.append(div('msep'));
    } else {
      const b = document.createElement('button');
      b.textContent = it.label;
      if (it.danger) b.className = 'danger';
      b.onclick = () => { closeMenu(); it.fn(); };
      m.append(b);
    }
  }
  m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = clamp(x, 4, window.innerWidth - r.width - 4) + 'px';
  m.style.top = clamp(y, 4, window.innerHeight - r.height - 4) + 'px';
  menuOpenedAt = Date.now();
}

function closeMenu() { $('#menu').hidden = true; }

function moveItems(cid, fromZid) {
  const items = [{ header: '移動' }];
  for (const z of S.zones) {
    if (z.type === 'pile') {
      items.push({ label: `${z.name}の上へ`, fn: () => act('移動', () => moveCard(cid, z.id)) });
      items.push({ label: `${z.name}の下へ`, fn: () => act('移動', () => moveCard(cid, z.id, 0)) });
    } else if (z.id !== fromZid) {
      items.push({ label: `${z.name}へ`, fn: () => act('移動', () => moveCard(cid, z.id)) });
    }
  }
  return items;
}

function pileItems(z) {
  const n = pileOf(z.id).length;
  const t = drawTarget(z);
  const items = [{ header: `${z.name}（${n}枚）` }];
  if (n && t) items.push({ label: `1枚引く（→${t.name}）`, fn: () => drawFrom(z.id) });
  if (n) {
    items.push({ label: 'シャッフル', fn: () => act('シャッフル', () => shuffle(z.id)) });
    items.push({ label: '中身を見る', fn: () => openPileView(z.id) });
    items.push({ label: 'すべて裏向きにする', fn: () => act('裏向き', () => pileOf(z.id).forEach(id => { S.cards[id].faceUp = false; })) });
    items.push({ label: 'すべて表向きにする', fn: () => act('表向き', () => pileOf(z.id).forEach(id => { S.cards[id].faceUp = true; })) });
  }
  return items;
}

function cardMenu(cid, x, y) {
  const loc = locate(cid);
  if (!loc) return;
  const z = zoneById(loc.zid);
  const c = S.cards[cid];
  const upd = (label, fn) => act(label, () => fn(S.cards[cid]));
  const items = [
    { header: z.name },
    { label: c.faceUp ? '裏向きにする' : '表向きにする', fn: () => upd('表裏', o => { o.faceUp = !o.faceUp; }) },
    { label: c.rot ? '縦向きにする' : '横向きにする', fn: () => upd('縦横', o => { o.rot = !o.rot; }) },
    { label: `カウンター +1（${c.counter || 0}）`, fn: () => upd('カウンター', o => { o.counter = (o.counter || 0) + 1; }) },
    { label: 'カウンター −1', fn: () => upd('カウンター', o => { o.counter = Math.max(0, (o.counter || 0) - 1); }) },
    { label: '拡大表示', fn: () => showPreview(cid) },
  ];
  if (z.type === 'pile' && loc.i === pileOf(z.id).length - 1) items.push({ sep: true }, ...pileItems(z));
  items.push(...moveItems(cid, z.id));
  items.push({ sep: true }, {
    label: 'このカードを削除', danger: true,
    fn: () => act('削除', () => { S.piles[loc.zid].splice(locate(cid).i, 1); delete S.cards[cid]; }),
  });
  openMenu(items, x, y);
}

function drawFrom(zid) {
  const z = zoneById(zid);
  const arr = pileOf(zid);
  const t = drawTarget(z);
  if (!arr.length || !t) return;
  act('引く', () => moveCard(arr[arr.length - 1], t.id));
}

function openContext(cid, zid, x, y) {
  if (cid) return cardMenu(cid, x, y);
  const z = zid && zoneById(zid);
  if (z && z.type === 'pile') openMenu(pileItems(z), x, y);
}

// ---------- pile view ----------
let pileViewZid = null;

function openPileView(zid) {
  pileViewZid = zid;
  $('#pileView').hidden = false;
  refreshPileView();
}

function refreshPileView() {
  if (!pileViewZid) return;
  const z = zoneById(pileViewZid);
  if (!z) { closePileView(); return; }
  const arr = pileOf(z.id).slice().reverse();
  $('#pvTitle').textContent = `${z.name}（${arr.length}枚）`;
  const g = $('#pvGrid');
  g.textContent = '';
  for (const cid of arr) {
    const c = S.cards[cid];
    const el = div('pvcard' + (c.faceUp ? '' : ' down'));
    if (IMG[c.img]) el.style.backgroundImage = `url(${IMG[c.img]})`;
    el.onclick = e => cardMenu(cid, e.clientX, e.clientY);
    g.append(el);
  }
}

function closePileView() {
  pileViewZid = null;
  $('#pileView').hidden = true;
}

// ---------- gestures ----------
let g = null;
let ghost = null;
let lastTap = { cid: null, t: 0 };

board.addEventListener('pointerdown', e => {
  if (replay || e.button !== 0) return;
  closeMenu();
  const p = boardPt(e.clientX, e.clientY);
  if (mode === 'edit') return editDown(e, p);
  const cEl = e.target.closest('.card');
  g = {
    sx: e.clientX, sy: e.clientY,
    cid: cEl ? cEl.dataset.card : null,
    zid: cEl ? cEl.dataset.zone : (zoneAt(p) || {}).id || null,
    moved: false, long: false,
  };
  const gg = g;
  g.timer = setTimeout(() => {
    if (g === gg && !gg.moved) { gg.long = true; openContext(gg.cid, gg.zid, gg.sx, gg.sy); }
  }, 500);
});

window.addEventListener('pointermove', e => {
  if (!g) return;
  if (g.edit) return editMove(e);
  if (!g.moved && Math.hypot(e.clientX - g.sx, e.clientY - g.sy) > 6) {
    g.moved = true;
    clearTimeout(g.timer);
    if (g.cid && !g.long) startDrag(e);
  }
  if (ghost) moveGhost(e);
});

window.addEventListener('pointerup', e => {
  if (!g) return;
  clearTimeout(g.timer);
  if (g.edit) { editUp(); g = null; return; }
  if (ghost) endDrag(e);
  else if (!g.moved && !g.long) tap(g, e);
  g = null;
});

window.addEventListener('pointercancel', () => {
  if (!g) return;
  clearTimeout(g.timer);
  if (ghost) { ghost.remove(); ghost = null; render(); }
  if (g.edit) editUp();
  g = null;
});

board.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (replay || mode === 'edit') return;
  if (Date.now() - menuOpenedAt < 700) return;
  const cEl = e.target.closest('.card');
  const p = boardPt(e.clientX, e.clientY);
  openContext(cEl ? cEl.dataset.card : null, cEl ? cEl.dataset.zone : (zoneAt(p) || {}).id, e.clientX, e.clientY);
});

function tap(gs, e) {
  const z = gs.zid && zoneById(gs.zid);
  if (z && z.type === 'pile') { openMenu(pileItems(z), e.clientX, e.clientY); return; }
  if (!gs.cid) return;
  const now = Date.now();
  if (lastTap.cid === gs.cid && now - lastTap.t < 350) {
    lastTap = { cid: null, t: 0 };
    act('表裏', () => { const c = S.cards[gs.cid]; c.faceUp = !c.faceUp; });
    return;
  }
  lastTap = { cid: gs.cid, t: now };
  showPreview(gs.cid);
}

function startDrag(e) {
  const src = board.querySelector(`.card[data-card="${g.cid}"]`);
  if (!src) return;
  const r = src.getBoundingClientRect();
  g.offX = g.sx - r.left;
  g.offY = g.sy - r.top;
  ghost = src.cloneNode(true);
  ghost.classList.add('ghost');
  ghost.style.width = CW * scale + 'px';
  ghost.style.height = CH * scale + 'px';
  document.body.append(ghost);
  src.classList.add('dragging');
  moveGhost(e);
}

function moveGhost(e) {
  ghost.style.left = e.clientX - g.offX + 'px';
  ghost.style.top = e.clientY - g.offY + 'px';
}

function endDrag(e) {
  ghost.remove();
  ghost = null;
  const p = boardPt(e.clientX, e.clientY);
  const z = zoneAt(p);
  const cid = g.cid;
  const loc = locate(cid);
  if (!z || !loc) { render(); return; }
  if (z.type === 'spread') {
    const rest = pileOf(z.id).filter(id => id !== cid);
    const idx = cardSlots(z, rest).filter(s => s.x + CW / 2 < p.x).length;
    if (loc.zid === z.id && idx === loc.i) { render(); return; }
    act('移動', () => moveCard(cid, z.id, idx));
  } else {
    if (loc.zid === z.id) { render(); return; }
    act('移動', () => moveCard(cid, z.id));
  }
}

// ---------- layout editing ----------
function editDown(e, p) {
  const zEl = e.target.closest('.zone');
  if (!zEl) { selZone = null; render(); renderSide(); return; }
  const z = zoneById(zEl.dataset.zone);
  selZone = z.id;
  g = {
    edit: true, zid: z.id, resize: e.target.classList.contains('handle'),
    sx: p.x, sy: p.y, ox: z.x, oy: z.y, ow: z.w, oh: z.h, pushed: false,
  };
  render();
  renderSide();
}

function editMove(e) {
  const p = boardPt(e.clientX, e.clientY);
  const dx = p.x - g.sx, dy = p.y - g.sy;
  if (!g.pushed) {
    if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
    pushUndo();
    g.pushed = true;
  }
  const z = zoneById(g.zid);
  if (g.resize) {
    z.w = clamp(snap(g.ow + dx), 40, BW - z.x);
    z.h = clamp(snap(g.oh + dy), 40, BH - z.y);
  } else {
    z.x = clamp(snap(g.ox + dx), 0, BW - z.w);
    z.y = clamp(snap(g.oy + dy), 0, BH - z.h);
  }
  render();
}

function editUp() {
  if (g.pushed) afterChange('盤面編集');
}

function addZones(list) {
  act('ゾーン追加', () => {
    S.zones.push(...list);
    selZone = list[list.length - 1].id;
  });
}

document.querySelectorAll('[data-add]').forEach(b => {
  b.onclick = () => addZones([makeZone({ type: b.dataset.add, x: 20, y: 360 })]);
});

$('#addRow').onclick = () => {
  const n = clamp(+$('#rowCount').value || 1, 1, 12);
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push(makeZone({ type: 'slot', name: '置き場' + (i + 1), x: Math.min(20 + i * 90, BW - 80), y: 360 }));
  }
  addZones(list);
};

$('#mirror').onclick = () => {
  const opp = S.zones.filter(z => z.side === 1);
  if (opp.some(z => pileOf(z.id).length)) {
    alert('相手側のゾーンにカードがあります。先にカードを移動または削除してください。');
    return;
  }
  if (opp.length && !confirm('今ある相手側のゾーンを、自分側を反転したものに置き換えます。よろしいですか？')) return;
  act('反転コピー', () => {
    for (const z of opp) delete S.piles[z.id];
    const mine = S.zones.filter(z => z.side !== 1);
    S.zones = mine.concat(mirrorOf(mine));
    selZone = null;
  });
};

function replaceZones(zones) {
  const n = Object.keys(S.cards).length;
  if (n && !confirm(`レイアウトを置き換えると、盤面のカード${n}枚はすべて削除されます。よろしいですか？`)) return;
  act('レイアウト変更', () => {
    S.zones = zones;
    S.cards = {};
    S.piles = {};
    selZone = null;
  });
}

$('#layoutDefault').onclick = () => replaceZones(defaultZones());

$('#layoutExport').onclick = () => download('layout.json', { type: 'cardtable-layout', zones: S.zones });

$('#layoutImport').onclick = () => pickJSON(data => {
  if (!data || !Array.isArray(data.zones)) throw new Error('レイアウトのファイルではありません');
  replaceZones(data.zones);
});

// ---------- files ----------
function download(name, obj) {
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function pickJSON(cb) {
  const inp = $('#filePick');
  inp.value = '';
  inp.onchange = async () => {
    const f = inp.files[0];
    if (!f) return;
    try { await cb(JSON.parse(await f.text())); } catch (err) { alert('読み込めませんでした: ' + err.message); }
  };
  inp.click();
}

// ---------- toolbar ----------
function setMode(m) {
  mode = m;
  $('#modePlay').classList.toggle('on', m === 'play');
  $('#modeEdit').classList.toggle('on', m === 'edit');
  closeMenu();
  render();
  renderSide();
}

$('#modePlay').onclick = () => setMode('play');
$('#modeEdit').onclick = () => { if (!replay) setMode('edit'); };
$('#btnUndo').onclick = undo;

$('#btnReset').onclick = () => {
  if (!confirm('すべてのカードを取り込んだときの場所に戻し、裏向きの山をシャッフルします。よろしいですか？')) return;
  act('初期位置に戻す', () => {
    const order = Object.keys(S.cards);
    const target = {};
    for (const cid of order) {
      const home = S.cards[cid].home;
      target[cid] = home && zoneById(home) ? home : locate(cid).zid;
    }
    S.piles = {};
    for (const cid of order) {
      const c = S.cards[cid];
      c.rot = false;
      c.counter = 0;
      c.faceUp = true;
      moveCard(cid, target[cid]);
    }
    S.zones.filter(z => z.type === 'pile' && z.face === 'down').forEach(z => shuffle(z.id));
  });
};

$('#btnRec').onclick = () => {
  const b = $('#btnRec');
  if (!rec) {
    rec = { frames: [{ label: '記録開始', state: clone(S) }] };
    b.textContent = '記録終了';
    b.classList.add('rec');
  } else {
    lastReplay = rec.frames;
    rec = null;
    b.textContent = '記録開始';
    b.classList.remove('rec');
    const ok = Store.saveReplay(lastReplay);
    toast(`${lastReplay.length - 1}件の操作を記録しました` + (ok ? '' : '（保存は容量不足で失敗）'));
  }
};

$('#btnReplay').onclick = () => {
  if (rec) return toast('記録中はリプレイできません');
  if (!lastReplay || lastReplay.length < 2) return toast('記録されたリプレイがありません');
  setMode('play');
  replay = { frames: lastReplay, i: 0, timer: null };
  $('#replayBar').hidden = false;
  updateReplay();
};

function updateReplay() {
  const f = replay.frames[replay.i];
  $('#rpInfo').textContent = `${replay.i} / ${replay.frames.length - 1}　${f.label}`;
  $('#rpPlay').textContent = replay.timer ? '停止' : '再生';
  fit();
  render();
}

function stopReplayTimer() {
  if (replay && replay.timer) { clearInterval(replay.timer); replay.timer = null; }
}

$('#replayBar').addEventListener('click', e => {
  const k = e.target.dataset.rp;
  if (!k || !replay) return;
  const last = replay.frames.length - 1;
  if (k === 'first') { stopReplayTimer(); replay.i = 0; }
  if (k === 'prev') { stopReplayTimer(); replay.i = Math.max(0, replay.i - 1); }
  if (k === 'next') { stopReplayTimer(); replay.i = Math.min(last, replay.i + 1); }
  if (k === 'play') {
    if (replay.timer) stopReplayTimer();
    else {
      if (replay.i >= last) replay.i = 0;
      replay.timer = setInterval(() => {
        if (replay.i >= last) { stopReplayTimer(); updateReplay(); return; }
        replay.i++;
        updateReplay();
      }, 800);
    }
  }
  if (k === 'here' || k === 'close') {
    stopReplayTimer();
    const st = replay.frames[replay.i].state;
    replay = null;
    $('#replayBar').hidden = true;
    fit();
    if (k === 'here') {
      act('リプレイから再開', () => { S = clone(st); });
      return;
    }
    render();
    return;
  }
  updateReplay();
});

// data dialog
$('#btnData').onclick = () => { $('#dataDlg').hidden = false; };
$('#dataClose').onclick = () => { $('#dataDlg').hidden = true; };
$('#dataExport').onclick = () => {
  const images = {};
  for (const c of Object.values(S.cards)) if (IMG[c.img]) images[c.img] = IMG[c.img];
  download('cardtable-data.json', { type: 'cardtable-data', version: 1, state: S, images, replay: lastReplay });
};
$('#dataImport').onclick = () => pickJSON(async data => {
  if (!data || data.type !== 'cardtable-data' || !data.state) throw new Error('データのファイルではありません');
  if (!confirm('今の盤面を、読み込むデータで置き換えます。よろしいですか？')) return;
  for (const [id, url] of Object.entries(data.images || {})) {
    IMG[id] = url;
    await Store.putImage(id, url);
  }
  lastReplay = data.replay || null;
  Store.saveReplay(lastReplay);
  act('データ読み込み', () => { S = data.state; selZone = null; });
  $('#dataDlg').hidden = true;
});
$('#dataClear').onclick = async () => {
  if (!confirm('カード画像・盤面・リプレイをすべて削除します。元に戻せません。よろしいですか？')) return;
  await Store.clearImages();
  for (const k of Object.keys(IMG)) delete IMG[k];
  lastReplay = null;
  Store.saveReplay(null);
  undoStack = [];
  S = newState();
  selZone = null;
  afterChange('すべて削除');
  $('#dataDlg').hidden = true;
};

$('#pvClose').onclick = closePileView;

document.addEventListener('pointerdown', e => {
  if (!e.target.closest('#menu')) closeMenu();
}, true);

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
    e.preventDefault();
    undo();
  }
  if (e.key === 'Escape') closeMenu();
});

window.addEventListener('resize', fit);

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

// ---------- API for the slicer ----------
const App = {
  zones: () => S.zones,
  toast,
  async addCards(zid, urls) {
    const z = zoneById(zid);
    if (!z || !urls.length) return;
    const imgIds = urls.map(() => uid('i'));
    for (let k = 0; k < urls.length; k++) {
      IMG[imgIds[k]] = urls[k];
      await Store.putImage(imgIds[k], urls[k]);
    }
    act('カード追加', () => {
      for (const im of imgIds) {
        const c = { id: uid('c'), img: im, faceUp: z.face !== 'down', rot: false, counter: 0, home: zid };
        S.cards[c.id] = c;
        pileOf(zid).push(c.id);
      }
    });
  },
};

// ---------- init ----------
(async () => {
  const saved = Store.loadState();
  S = saved && Array.isArray(saved.zones) ? saved : newState();
  Object.assign(IMG, await Store.allImages());
  lastReplay = Store.loadReplay();
  fit();
  render();
  renderSide();
})();
