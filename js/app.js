'use strict';
// Generic card table: configurable zones, drag-and-drop cards, undo, record/replay.

const PC_SIZE = [1000, 820];     // board size of saves made before the size was stored
const BOTH = 2;                  // zone side value: used by both players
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
let redoStack = [];
let rec = null;          // { frames: [{label, state, fx?, banner?, dur?}] } while recording
let lastReplay = null;   // frames of the last recording
let replay = null;       // { frames, i, timer } while replaying
// While connected to someone else's room (js/watch.js):
//   { role: 'watch', code, state, side }  spectating: their board is in watch.state
//   { role: 'player', code, side: 1, ... } playing: the shared board is in S
let watch = null;
let scale = 1;
let previewCid = null;
let skipAnim = false;    // skip the move animation for the next render (after a drag)
let speed = 1;
const STEP_MS = 700;     // base time per replay step

// ---------- state helpers ----------
const zoneById = id => S.zones.find(z => z.id === id);
const EMPTY_STATE = { zones: [], cards: {}, piles: {} };
// The state on screen: the watched board, the replay frame, or our own board.
const spectating = () => !!(watch && watch.role !== 'player');
const isGuest = () => !!(watch && watch.role === 'player');
const curState = () => (spectating() ? watch.state || EMPTY_STATE : replay ? replay.frames[replay.i].state : S);
const hook = (name, ...args) => (typeof Watch !== 'undefined' ? Watch[name](...args) : undefined);

// ---------- two players ----------
// A secret zone (a hand by default) shows its cards only to the player whose side it is on.
const isSecret = z => (z.side === BOTH ? false : z.secret != null ? !!z.secret : z.type === 'spread');

// The side this screen plays during a match (0 = room host, 1 = the other player),
// or null when one person plays both sides.
function viewSide() {
  if (watch) return watch.side != null ? watch.side : null;
  return hook('side') ?? null;
}

// Drawn face down on this screen: face-down cards, and the other player's secret zones.
// A card in a secret zone can be shown to the other player (公開): c.revealed.
function hiddenHere(c, z) {
  if (!c.faceUp) return true;
  const side = viewSide();
  return side != null && z.side !== side && isSecret(z) && !c.revealed;
}

// May this screen look at the card's face (large preview, pile view)?
// c.peek: a face-down card the owner lets the other player look at (it stays face down).
// A face-down card in a pile (the deck, for example) is seen only while that pile is open
// with 中身を見る, not by selecting or dragging it, not even by its owner; anyPlace ignores this
// (for a card that is being moved to where it will be seen anyway).
function canSee(c, z, anyPlace) {
  const side = viewSide();
  if (c.peek && !c.faceUp && (!c.peekUntil || replay || Date.now() < c.peekUntil)) return true;
  if (!anyPlace && z.type === 'pile' && !c.faceUp && pileViewZid !== z.id) return false;
  if (spectating()) return !hiddenHere(c, z);
  if (side == null) return true;
  return z.side === side || !hiddenHere(c, z);
}

// Zone name as this screen sees it: the other player sees "（相手）" on the host's zones instead of their own.
function zn(z) {
  if (viewSide() !== 1 || z.side === BOTH) return z.name;
  const base = z.name.replace(/（相手）$/, '');
  return z.side === 1 ? base : base + '（相手）';
}

function locateIn(st, cid) {
  for (const zid in st.piles) {
    if (st.piles[zid].includes(cid)) return st.zones.find(z => z.id === zid) || null;
  }
  return null;
}

// Changes from state a to state b, as small as possible so two players rarely overwrite each other.
function diffState(a, b) {
  const d = {};
  const set = {}, add = {}, del = [];
  for (const id in b.cards) {
    const x = a.cards[id], y = b.cards[id];
    if (!x) { add[id] = y; continue; }
    const ch = {};
    for (const k of new Set(Object.keys(x).concat(Object.keys(y)))) {
      if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) ch[k] = y[k] === undefined ? null : y[k];
    }
    if (Object.keys(ch).length) set[id] = ch;
  }
  for (const id in a.cards) if (!b.cards[id]) del.push(id);
  const piles = {};
  for (const zid of new Set(Object.keys(a.piles).concat(Object.keys(b.piles)))) {
    const x = a.piles[zid] || [], y = b.piles[zid] || [];
    if (JSON.stringify(x) !== JSON.stringify(y)) piles[zid] = y;
  }
  if (Object.keys(set).length) d.set = set;
  if (Object.keys(add).length) d.add = add;
  if (del.length) d.del = del;
  if (Object.keys(piles).length) d.piles = piles;
  return Object.keys(d).length ? d : null;
}

// Applies a diff to st. Each card ends up in exactly one pile: a card the diff does not
// mention stays where it is, even if the sender had an older view of that pile.
function applyDiff(st, d) {
  const before = {};
  for (const zid in st.piles) for (const id of st.piles[zid]) before[id] = zid;
  for (const id of d.del || []) delete st.cards[id];
  for (const [id, c] of Object.entries(d.add || {})) {
    if (c && typeof c === 'object') st.cards[id] = Object.assign({}, c, { id });
  }
  for (const [id, ch] of Object.entries(d.set || {})) {
    if (st.cards[id] && ch && typeof ch === 'object') {
      const { id: _ignore, ...rest } = ch;
      Object.assign(st.cards[id], rest);
    }
  }
  const zoneOk = zid => st.zones.some(z => z.id === zid);
  const changed = Object.keys(d.piles || {}).filter(zoneOk);
  const moved = new Set();
  for (const zid of changed) {
    const arr = Array.isArray(d.piles[zid]) ? d.piles[zid] : [];
    const next = [...new Set(arr)].filter(id => st.cards[id] && !moved.has(id));
    next.forEach(id => moved.add(id));
    st.piles[zid] = next;
  }
  for (const zid in st.piles) {
    if (!zoneOk(zid)) { delete st.piles[zid]; continue; }
    if (!changed.includes(zid)) st.piles[zid] = st.piles[zid].filter(id => st.cards[id] && !moved.has(id));
  }
  const placed = new Set(Object.values(st.piles).flat());
  for (const id in st.cards) {
    if (placed.has(id)) continue;
    const zid = zoneOk(before[id]) ? before[id] : (st.zones[0] && st.zones[0].id);
    if (zid) (st.piles[zid] || (st.piles[zid] = [])).push(id);
    else delete st.cards[id];
  }
}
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

// Board size of a state (older saves have no size and use the PC size).
const boardW = st => st.bw || PC_SIZE[0];
const boardH = st => st.bh || PC_SIZE[1];

function mirrorOf(zones) {
  const BW = boardW(S), BH = boardH(S);
  const map = {};
  const copies = zones.map(z => {
    const c = Object.assign({}, z, {
      id: uid('z'), name: z.name + '（相手）',
      x: BW - z.x - z.w, y: BH - z.y - z.h, side: 1,
    });
    map[z.id] = c.id;
    return c;
  });
  copies.forEach(c => { c.drawTo = c.drawTo === NO_DRAW ? NO_DRAW : c.drawTo ? (map[c.drawTo] || null) : null; });
  return copies;
}

// The default layout: both sides and the shared zones (500 x 650).
function defaultZones() {
  // 500 x 810: the other side 0-370, the middle 370-470, this side 470-810.
  const z = (p) => makeZone(Object.assign({ w: 60, h: 100 }, p));
  const deck = side => ({ type: 'pile', color: '#2f5a4a', side });
  const grave = side => ({ type: 'pile', face: 'up', color: '#5a3a2f', side });
  const extra = side => ({ type: 'pile', face: 'down', role: 'outside', drawTo: NO_DRAW, extraDeck: true, color: '#3a4f5a', side });
  const hand = side => ({ type: 'spread', color: '#4a3b6b', side });
  const spell = { type: 'slot', color: '#2f4a5a' };
  // this side: EXデッキ・メイン1-5・墓地, then 魔罠1-5・山札, then the hand
  const myHand = z(Object.assign(hand(0), { name: '手札', x: 10, y: 700, w: 480 }));
  const zones = [
    myHand,
    z(Object.assign(deck(0), { name: '山札', x: 430, y: 590, drawTo: myHand.id })),
    z(Object.assign(grave(0), { name: '墓地', x: 430, y: 480 })),
    z(Object.assign(extra(0), { name: 'EXデッキ', x: 10, y: 480 })),
  ];
  for (let i = 0; i < 5; i++) zones.push(z({ type: 'slot', name: 'メイン' + (i + 1), x: 80 + i * 70, y: 480 }));
  for (let i = 0; i < 5; i++) zones.push(z(Object.assign({}, spell, { name: '魔罠' + (i + 1), x: 80 + i * 70, y: 590 })));
  // used by both players
  zones.push(z({ type: 'slot', name: 'EXモンスターゾーン', x: 150, y: 370, side: BOTH }));
  zones.push(z({ type: 'slot', name: 'EXモンスターゾーン', x: 290, y: 370, side: BOTH }));
  // the other side, turned around: hand; 山札・魔罠; 墓地・メイン・EXデッキ
  const oppHand = z(Object.assign(hand(1), { name: '手札（相手）', x: 10, y: 40, w: 480 }));
  zones.push(
    oppHand,
    z(Object.assign(deck(1), { name: '山札（相手）', x: 10, y: 150, drawTo: oppHand.id })),
    z(Object.assign(grave(1), { name: '墓地（相手）', x: 10, y: 260 })),
    z(Object.assign(extra(1), { name: 'EXデッキ（相手）', x: 430, y: 260 })),
  );
  for (let i = 0; i < 5; i++) zones.push(z(Object.assign({}, spell, { name: `魔罠${5 - i}（相手）`, x: 80 + i * 70, y: 150, side: 1 })));
  for (let i = 0; i < 5; i++) zones.push(z({ type: 'slot', name: `メイン${5 - i}（相手）`, x: 80 + i * 70, y: 260, side: 1 }));
  return zones;
}

// Duel Masters: this side's half (500 x 430). Rows from the middle outwards:
// battle zone; shields, graveyard, deck; mana, 超次元, 超GR; hand.
// withBanish: a 除外 pile beside the hand (the hand gets shorter).
function dmHalf(withBanish) {
  const z = (p) => makeZone(Object.assign({ w: 60, h: 100, side: 0 }, p));
  const hand = z({ type: 'spread', name: '手札', x: 10, y: 325, w: withBanish ? 410 : 480, color: '#4a3b6b' });
  const extra = withBanish ? [z({ type: 'pile', name: '除外', face: 'up', role: 'outside', drawTo: NO_DRAW, x: 430, y: 325, color: '#4a4a55' })] : [];
  return extra.concat([
    z({ type: 'spread', name: 'バトルゾーン', role: 'battle', face: 'up', secret: false, x: 10, y: 10, w: 480, color: '#2d4a3a' }),
    z({ type: 'spread', name: 'シールド', role: 'shield', face: 'down', secret: false, x: 10, y: 115, w: 340, color: '#3b4a6b' }),
    z({ type: 'pile', name: '墓地', face: 'up', x: 360, y: 115, color: '#5a3a2f' }),
    z({ type: 'pile', name: '山札', face: 'down', x: 430, y: 115, color: '#2f5a4a', drawTo: hand.id }),
    z({ type: 'spread', name: 'マナ', role: 'mana', face: 'up', secret: false, x: 10, y: 220, w: 340, color: '#3a5a3a' }),
    z({ type: 'pile', name: '超次元', face: 'up', role: 'outside', drawTo: NO_DRAW, x: 360, y: 220, color: '#5a3a5a' }),
    z({ type: 'pile', name: '超GR', face: 'down', role: 'outside', drawTo: NO_DRAW, x: 430, y: 220, color: '#3a3a5a' }),
    hand,
  ]);
}

// The other player's copy of a half: turned around within the half, named （相手）.
function oppositeHalf(zones, W, H) {
  const ids = {};
  const out = zones.map(z => {
    const c = Object.assign({}, z, { id: uid('z'), name: z.name + '（相手）', side: 1, x: W - z.x - z.w, y: H - z.y - z.h });
    ids[z.id] = c.id;
    return c;
  });
  out.forEach(c => { c.drawTo = c.drawTo === NO_DRAW ? NO_DRAW : c.drawTo ? ids[c.drawTo] || null : null; });
  return out;
}

// Layout presets, as three bands from the top: the other side, the middle, this side.
// Zone y values are relative to the top of their band.
const PRESETS = {
  ygo: { name: '遊戯王風', build() {
    const all = defaultZones();
    const band = (f, top) => all.filter(f).map(z => Object.assign(z, { y: z.y - top }));
    return { W: 500, opp: { h: 370, zones: band(z => z.side === 1, 0) },
      mid: { h: 100, zones: band(z => z.side === BOTH, 370) }, mine: { h: 340, zones: band(z => z.side === 0, 470) } };
  } },
  ygodm: { name: '遊戯王＋シールド・マナ', build() {
    // This side's half (500 x 425): the 遊戯王 field, then shields, mana and the hand.
    const z = (p) => makeZone(Object.assign({ w: 60, h: 100, side: 0 }, p));
    const hand = z({ type: 'spread', name: '手札', x: 10, y: 320, w: 480, color: '#4a3b6b' });
    const mine = [hand];
    for (let i = 0; i < 5; i++) mine.push(z({ type: 'slot', name: 'メイン' + (i + 1), x: 80 + i * 70, y: 5 }));
    mine.push(
      z({ type: 'pile', name: 'EXデッキ', face: 'down', role: 'outside', drawTo: NO_DRAW, extraDeck: true, x: 10, y: 5, color: '#3a4f5a' }),
      z({ type: 'pile', name: '墓地', face: 'up', x: 430, y: 5, color: '#5a3a2f' }),
      z({ type: 'spread', name: 'シールド', role: 'shield', face: 'down', secret: false, x: 10, y: 110, w: 410, color: '#3b4a6b' }),
      z({ type: 'pile', name: '山札', face: 'down', x: 430, y: 110, color: '#2f5a4a', drawTo: hand.id }),
      z({ type: 'spread', name: 'マナ', role: 'mana', face: 'up', secret: false, x: 10, y: 215, w: 480, color: '#3a5a3a' }),
    );
    const shared = [150, 290].map(x => z({ type: 'slot', name: 'EXモンスターゾーン', x, y: 0, side: BOTH }));
    return { W: 500, opp: { h: 425, zones: oppositeHalf(mine, 500, 425) }, mid: { h: 100, zones: shared }, mine: { h: 425, zones: mine } };
  } },
  dm: { name: 'デュエマ', build() {
    const mine = dmHalf(false);
    return { W: 500, opp: { h: 430, zones: oppositeHalf(mine, 500, 430) }, mid: { h: 20, zones: [] }, mine: { h: 430, zones: mine } };
  } },
  dmx: { name: 'デュエマ＋除外ゾーン', build() {
    const mine = dmHalf(true);
    return { W: 500, opp: { h: 430, zones: oppositeHalf(mine, 500, 430) }, mid: { h: 20, zones: [] }, mine: { h: 430, zones: mine } };
  } },
};

// Room between zones: positions are spread out (sizes kept, so cards still fit); spreads
// (hands, shields, mana) also get wider so they keep reaching their neighbours.
const SPACE_X = 1.06, SPACE_Y = 1.08;
function spaced(L) {
  const band = b => {
    b.h = Math.round(b.h * SPACE_Y);
    for (const z of b.zones) {
      const right = z.x + z.w;
      z.x = Math.round(z.x * SPACE_X);
      if (z.type === 'spread') z.w = Math.round(right * SPACE_X) - z.x - 4;   // keep a clear gap on its right too
      z.y = Math.round(z.y * SPACE_Y);
    }
  };
  [L.opp, L.mid, L.mine].forEach(band);
  L.W = Math.round(L.W * SPACE_X);
  return L;
}

// The layout a new board starts with: 遊戯王風 on both sides.
function defaultLayout() {
  const L = spaced(PRESETS.ygo.build());
  L.mid.zones.forEach(z => { z.y += L.opp.h; });
  L.mine.zones.forEach(z => { z.y += L.opp.h + L.mid.h; });
  return { bw: L.W, bh: L.opp.h + L.mid.h + L.mine.h, zones: L.opp.zones.concat(L.mid.zones, L.mine.zones) };
}

// Puts a preset on the board: on both sides, or on one side only (the other side's zones and
// cards stay, and the board grows or shrinks to fit).
function applyPreset(key, scope) {
  const L = spaced(PRESETS[key].build());
  const shift = (zones, dy) => zones.forEach(z => { z.y += dy; });
  let zones, W = L.W, H;
  if (scope === 'both') {
    shift(L.mid.zones, L.opp.h);
    shift(L.mine.zones, L.opp.h + L.mid.h);
    zones = L.opp.zones.concat(L.mid.zones, L.mine.zones);
    H = L.opp.h + L.mid.h + L.mine.h;
  } else if (scope === 'mine') {
    const keep = clone(S.zones.filter(z => z.side !== 0));
    // The middle zones (EXモンスターゾーン) come along when the board has no shared zones yet.
    const mid = keep.some(z => z.side === BOTH) ? [] : L.mid.zones;
    let top = keep.length ? Math.max(...keep.map(z => z.y + z.h)) + 10 : 0;
    if (mid.length) { shift(mid, top); top += L.mid.h; }
    shift(L.mine.zones, top);
    zones = keep.concat(mid, L.mine.zones);
    H = top + L.mine.h;
    W = Math.max(W, boardW(S));
  } else {
    const keep = clone(S.zones.filter(z => z.side !== 1));
    const mid = keep.some(z => z.side === BOTH) ? [] : L.mid.zones;
    if (mid.length) shift(mid, L.opp.h);
    const minY = keep.length ? Math.min(...keep.map(z => z.y)) : 0;
    const dy = L.opp.h + (mid.length ? L.mid.h : 10) - minY;
    shift(keep, dy);
    zones = L.opp.zones.concat(mid, keep);
    H = Math.max(...zones.map(z => z.y + z.h)) + 10;
    W = Math.max(W, boardW(S));
  }
  replaceZones(zones, W, H);
}

const newState = () => Object.assign(defaultLayout(), { cards: {}, piles: {} });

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
  // An EXデッキ keeps its own cards face down; any other card goes in face up.
  if (z.extraDeck && c.home !== z.id) c.faceUp = true;
  delete c.revealed;   // shown to the opponent only while it stays where it was shown
  delete c.peek;
}

function shuffle(zid) {
  const a = pileOf(zid);
  a.forEach(id => { delete S.cards[id].peek; });   // a card shown from this pile is unknown again
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
}

// NO_DRAW: a pile whose cards are not drawn (EXデッキ, 超次元, 超GR); so are 外部ゾーン piles.
const NO_DRAW = 'none';
const isOutside = z => z.role === 'outside' || z.drawTo === NO_DRAW;

function drawTarget(z) {
  if (isOutside(z)) return null;
  const side = z.side === BOTH ? viewSide() || 0 : z.side;
  if (z.side !== BOTH && z.drawTo && zoneById(z.drawTo)) return zoneById(z.drawTo);
  return S.zones.find(o => o.type === 'spread' && o.side === side) || null;
}

// ---------- undo / record ----------
function pushUndo() {
  undoStack.push(JSON.stringify(S));
  if (undoStack.length > 200) undoStack.shift();
  redoStack = [];
}

function afterChange(label) {
  if (rec) recordFrame({ label, state: clone(S) });
  save();
  render();
  renderSide();
  refreshPileView();
}

function recordFrame(f) {
  rec.frames.push(f);
  updateRecButton();
}

function updateRecButton() {
  const b = $('#btnRec');
  b.textContent = rec ? `記録終了（${rec.frames.length - 1}操作）` : '記録開始';
  b.classList.toggle('rec', !!rec);
}

function act(label, fn) {
  if (spectating()) return;
  if (isGuest()) {
    // The room host keeps the real board: send what changed and show it here right away.
    const before = clone(S);
    fn();
    const d = diffState(before, S);
    if (d) hook('sendOp', d, label);
    render();
    renderSide();
    refreshPileView();
    return;
  }
  pushUndo();
  fn();
  afterChange(label);
}

function undo() {
  if (replay || spectating()) return;
  if (isGuest()) return hook('remote', 'undo');
  const s = undoStack.pop();
  if (!s) return toast('これ以上は戻せません');
  redoStack.push(JSON.stringify(S));
  S = JSON.parse(s);
  if (selZone && !zoneById(selZone)) selZone = null;
  afterChange('元に戻す');
}

function redo() {
  if (replay || spectating()) return;
  if (isGuest()) return hook('remote', 'redo');
  const s = redoStack.pop();
  if (!s) return toast('やり直せる操作がありません');
  undoStack.push(JSON.stringify(S));
  S = JSON.parse(s);
  if (selZone && !zoneById(selZone)) selZone = null;
  afterChange('やり直す');
}

// Effects that do not change the board (activation flash). Recorded, but not undoable.
// A face-down card activated from a pile (the deck, for example) turns face up there for a
// moment on every screen. peekUntil limits how long the other player may see it.
const SHOW_MS = 1500;
function effect(label, cid) {
  const loc = locate(cid), z = loc && zoneById(loc.zid), c = S.cards[cid];
  // A card hidden from the other player is shown when activated: a hand card becomes 公開,
  // a face-down card on the field turns face up (like a set card).
  if (z && c && z.type !== 'pile' && mayReveal(z)) {
    if (!c.faceUp) act(`表向きで発動: ${cardName(c)}（${z.name}）`, () => { S.cards[cid].faceUp = true; delete S.cards[cid].peek; });
    else if (c.faceUp && isSecret(z) && !c.revealed) act(`公開: ${cardName(c)}（${z.name}）`, () => { S.cards[cid].revealed = true; });
  }
  if (z && z.type === 'pile' && c && !c.faceUp) {
    act(`公開: ${cardName(c)}（${z.name}）`, () => { S.cards[cid].peek = true; S.cards[cid].peekUntil = Date.now() + 8000; });
  }
  if (rec) recordFrame({ label, state: clone(S), fx: cid });
  flash(cid);
}

const shownNow = new Map();   // card id -> time until which it shows face up on its pile
// On another screen the card's face may arrive a little after the effect, so it tries again.
function showFromPile(cid, tries = 4) {
  const st = curState(), c = st.cards[cid], z = c && locateIn(st, cid);
  if (!c || !z || z.type !== 'pile' || c.faceUp) return;
  if (!canSee(c, z) || (c.img && !IMG[c.img] && !c.name)) {
    if (tries > 0) setTimeout(() => showFromPile(cid, tries - 1), 400);
    return;
  }
  shownNow.set(cid, Date.now() + SHOW_MS);
  render();
  setTimeout(render, SHOW_MS + 50);
}

// remote: the effect came from another screen, so do not send it on again.
function flash(cid, remote) {
  showFromPile(cid);
  const el = board.querySelector(`.card[data-card="${cid}"]`);
  if (!el) { if (!remote) hook('fx', cid); return; }
  el.classList.remove('fx');
  void el.offsetWidth;
  el.classList.add('fx');
  setTimeout(() => el.classList.remove('fx'), 900);
  if (!remote) hook('fx', cid);
}

function showBanner(text, remote) {
  const b = $('#banner');
  b.textContent = text;
  b.hidden = false;
  b.classList.remove('show');
  void b.offsetWidth;
  b.classList.add('show');
  clearTimeout(showBanner.t);
  showBanner.t = setTimeout(() => { b.hidden = true; }, 1400 / speed);
  if (!remote) hook('banner', text);
}

const cardName = c => c.name || (c.token ? 'トークン' : 'カード');

function save() {
  if (isGuest()) return;   // the shared board belongs to the room host; our own board stays saved as it was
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

// rev: lay a spread out from the right, so it reads left to right on a flipped board.
// cards: the card table (for turned cards, which take more room in a spread).
function cardSlots(z, arr, rev, cards) {
  const n = arr.length, out = [];
  if (!n) return out;
  const cy = z.y + (z.h - CH) / 2;
  if (z.type === 'pile') {
    out.push({ id: arr[n - 1], x: z.x + (z.w - CW) / 2, y: cy });
  } else if (z.type === 'slot') {
    const cx = z.x + (z.w - CW) / 2;
    arr.forEach((id, i) => out.push({ id, x: cx + (i - (n - 1)) * 6, y: cy }));
  } else {
    const cs = cards || S.cards;
    const ws = arr.map(id => (cs[id] && cs[id].rot ? CH : CW));
    const avail = z.w - 8;
    const full = ws.reduce((a, w) => a + w, 0) + 6 * (n - 1);
    // Squeeze the cards together when they do not fit side by side.
    const k = full > avail && n > 1 ? Math.max(0, (avail - ws[n - 1]) / (full - ws[n - 1])) : 1;
    let at = 0;
    arr.forEach((id, i) => {
      const left = rev ? z.x + z.w - 4 - at - ws[i] : z.x + 4 + at;
      out.push({ id, x: left + (ws[i] - CW) / 2, y: cy });
      at += (ws[i] + 6) * k;
    });
  }
  return out;
}

function cardEl(c, x, y, z, n) {
  const el = div('card');
  el.dataset.card = c.id;
  el.dataset.zone = z.id;
  place(el, x, y, CW, CH);
  const hidden = hiddenHere(c, z);
  if (!hidden && IMG[c.img]) el.style.backgroundImage = `url(${IMG[c.img]})`;
  else if (!hidden) {
    el.classList.add('token');
    if (c.tint) el.style.setProperty('--tint', c.tint);
    const t = div('tname');
    t.textContent = cardName(c);
    el.append(t);
  } else {
    el.classList.add('back');
    if (c.peek) { const m = div('peek'); m.textContent = '確認可'; el.append(m); }
  }
  if (c.rot) el.classList.add('rot');
  if (z.type === 'pile' && n > 1) el.classList.add('stack');
  if (c.hl) el.classList.add('hl');
  if (c.neg) el.append(div('neg'));
  if (c.target) el.append(div('target'));
  if (c.revealed && !hidden) { const r = div('revealed'); r.textContent = '公開'; el.append(r); }
  if (c.counter) {
    const b = div('counter');
    b.textContent = c.counter;
    el.append(b);
  }
  if (c.chain) {
    const b = div('chain');
    b.textContent = c.chain;
    el.append(b);
  }
  return el;
}

// 元に戻す / やり直す look faint when there is nothing to undo or redo. The opponent in a room
// cannot know (the room host keeps the history), so for them they stay on.
function updateUndoButtons() {
  const unknown = isGuest();
  $('#btnUndo').disabled = !unknown && (!!replay || spectating() || !undoStack.length);
  $('#btnRedo').disabled = !unknown && (!!replay || spectating() || !redoStack.length);
}

function render() {
  updateUndoButtons();
  const st = curState();
  // The board size can change with undo, a replay frame or the room host's board.
  if (board.style.width !== boardW(st) + 'px' || board.style.height !== boardH(st) + 'px') fit();
  const prev = {};
  if (!skipAnim) {
    board.querySelectorAll('.card').forEach(el => {
      prev[el.dataset.card] = [parseFloat(el.style.left), parseFloat(el.style.top)];
    });
  }
  skipAnim = false;
  board.textContent = '';
  board.classList.toggle('editing', mode === 'edit');
  const labels = [];
  // The other player sees the board upside down, so their own side is at the bottom.
  const flip = viewSide() === 1, W = boardW(st), H = boardH(st);
  const fx = (x, w) => (flip ? W - x - w : x);
  const fy = (y, h) => (flip ? H - y - h : y);
  for (const z of st.zones) {
    const el = div('zone ' + z.type);
    el.dataset.zone = z.id;
    place(el, fx(z.x, z.w), fy(z.y, z.h), z.w, z.h);
    el.style.setProperty('--zc', z.color || '#3b4a6b');
    if (mode === 'edit') {
      if (z.id === selZone) el.classList.add('sel');
      el.append(div('handle'));
    }
    board.append(el);
    const arr = st.piles[z.id] || [];
    if (mode !== 'edit') {
      for (const p of cardSlots(z, arr, flip, st.cards)) board.append(cardEl(st.cards[p.id], fx(p.x, CW), fy(p.y, CH), z, arr.length));
      if (z.type === 'pile') {
        // A card activated from this pile, face up for a moment.
        for (const id of arr) {
          if (!(shownNow.get(id) > Date.now())) continue;
          const face = Object.assign({}, st.cards[id], { faceUp: true, peek: false, rot: false });
          const el = cardEl(face, fx(z.x + (z.w - CW) / 2, CW), fy(z.y + (z.h - CH) / 2, CH), z, 1);
          el.classList.add('fx', 'shown');
          board.append(el);
        }
      }
    }
    labels.push([z, arr.length]);
  }
  for (const [z, n] of labels) {
    const l = div('zlabel');
    l.textContent = zn(z) + (n && (z.type !== 'slot' || n > 1) ? ` ${n}` : '');
    place(l, fx(z.x, z.w) + 2, fy(z.y, z.h) + 2);
    l.style.maxWidth = Math.max(20, z.w - 4) + 'px';   // a long name is cut off instead of covering the next zone
    l.title = l.textContent;
    board.append(l);
  }
  const dur = replay ? Math.min(450, STEP_MS * 0.6 / speed) : 220;
  board.querySelectorAll('.card').forEach(el => {
    const p = prev[el.dataset.card];
    if (!p || !el.animate) return;
    const dx = p[0] - parseFloat(el.style.left), dy = p[1] - parseFloat(el.style.top);
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    el.style.zIndex = 50;
    el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: dur, easing: 'ease-out' })
      .finished.then(() => { el.style.zIndex = ''; }, () => {});
  });
  hook('onRender');
}

function fit() {
  const wrap = $('#boardWrap');
  const w = wrap.clientWidth - 8;
  const top = wrap.getBoundingClientRect().top;
  // Measured from the top of the page, so scrolling does not change the size.
  const h = window.innerHeight - (top + window.scrollY) - (replay || watch ? 60 : 8);
  const st = curState();
  const BW = boardW(st), BH = boardH(st);
  board.style.width = BW + 'px';
  board.style.height = BH + 'px';
  const byW = w / BW;
  const byH = h / BH;
  // The whole board always fits on screen: on a phone a swipe on the board moves cards,
  // so a board taller than the screen could not be scrolled past.
  scale = Math.max(0.2, Math.min(byW, byH));
  const sc = $('#boardScaler');
  sc.style.width = BW * scale + 'px';
  sc.style.height = BH * scale + 'px';
  board.style.transform = `scale(${scale})`;
}

function boardPt(cx, cy) {
  const r = board.getBoundingClientRect();
  const x = (cx - r.left) / scale, y = (cy - r.top) / scale;
  if (viewSide() === 1) return { x: boardW(S) - x, y: boardH(S) - y };
  return { x, y };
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
  $('#historyPanel').hidden = !replay;
  $('#playPanel .help').hidden = !!(replay || spectating());
  if (mode === 'edit') {
    renderZoneForm();
    if (document.activeElement !== $('#bsW')) $('#bsW').value = boardW(S);
    if (document.activeElement !== $('#bsH')) $('#bsH').value = boardH(S);
  }
  renderPreview();
  if (replay) renderHistory();
}

function showPreview(cid) {
  previewCid = cid;
  renderPreview();
}

function renderPreview() {
  const st = curState();
  const pv = $('#preview');
  const info = $('#cardInfo');
  let c = previewCid && st.cards[previewCid];
  const cz = c && locateIn(st, previewCid);
  if (c && (!cz || !canSee(c, cz))) c = null;   // never show a card this screen may not see
  pv.textContent = '';
  if (!c) {
    pv.classList.add('empty');
    pv.textContent = 'カードをクリックすると拡大表示します';
    info.hidden = true;
    renderYgoButtons(null);
    return;
  }
  pv.classList.remove('empty');
  if (IMG[c.img]) {
    const im = document.createElement('img');
    im.src = IMG[c.img];
    im.alt = cardName(c);
    pv.append(im);
  } else {
    const t = div('pvtoken');
    t.textContent = cardName(c);
    pv.append(t);
  }
  info.hidden = false;
  const name = $('#ciName'), memo = $('#ciMemo');
  if (document.activeElement !== name) name.value = c.name || '';
  if (document.activeElement !== memo) memo.value = c.memo || '';
  memo.placeholder = '効果やメモなど';
  // A Duel Masters card added before the card data was loaded: show its text from the data.
  if (!c.memo && c.name && !c.ygo && typeof DmDeck !== 'undefined') {
    const cid = previewCid;
    DmDeck.textFor(c.name).then(t => { if (t && previewCid === cid && !memo.value) memo.placeholder = t; });
  }
  name.disabled = memo.disabled = !!(replay || spectating());
  renderYgoButtons(c);
}

function editCardInfo(key, value) {
  const c = previewCid && S.cards[previewCid];
  if (!c || replay || (c[key] || '') === value) return;
  act('カード情報', () => { S.cards[previewCid][key] = value; });
}
$('#ciName').addEventListener('change', e => editCardInfo('name', e.target.value.trim()));
$('#ciMemo').addEventListener('change', e => editCardInfo('memo', e.target.value));

// ---------- Yu-Gi-Oh! cards: recognised from the image, details from YGOJSON (js/ygoid.js) ----------
// card.ygo: the YGOJSON id of the card; card.ygoAlt: other likely cards from the recognition.
const hasYgo = () => typeof YgoId !== 'undefined';
const canEditCards = () => !(replay || spectating());
let ygoFor = null;   // the card the details dialog is about
let ygoCands = null; // likely cards found for a card that has none yet (ids)

// The card with this id as this screen may see it, or null.
function visibleCard(cid) {
  const st = curState();
  const c = cid && st.cards[cid];
  const z = c && locateIn(st, cid);
  return c && z && canSee(c, z) ? c : null;
}

function renderYgoButtons(c) {
  const ok = hasYgo() && c;
  $('#ciYgoShow').hidden = !(ok && c.ygo);
  $('#ciYgoChange').hidden = !(ok && c.ygo && canEditCards());
  $('#ciYgoFind').hidden = !(ok && !c.ygo && c.img && IMG[c.img] && canEditCards());
  $('#ygoFab').hidden = !(ok && c.ygo) || !$('#ygoDlg').hidden;
  if (ygoFor && !$('#ygoDlg').hidden && !visibleCard(ygoFor)) closeYgo();
}

// Set the recognised card (or none) of a card on the board.
function setYgo(cid, card, alts) {
  if (!S.cards[cid] || replay || spectating()) return;
  act(card ? `カードを変更: ${card.name}` : '判定を外す', () => {
    const c = S.cards[cid];
    if (card) {
      c.ygo = card.id;
      c.name = card.name;
      if (alts) c.ygoAlt = alts;
    } else {
      delete c.ygo;
      delete c.ygoAlt;
    }
  });
}

let ygoSeq = 0;
async function renderYgoView() {
  const c = visibleCard(ygoFor);
  if (!c || !c.ygo) return closeYgo();
  const seq = ++ygoSeq;
  $('#ygoName').textContent = c.name || '';
  $('#ygoStats').textContent = '読み込んでいます…';
  $('#ygoText').textContent = '';
  try {
    const d = await YgoId.details(c.ygo);
    if (seq !== ygoSeq) return;
    $('#ygoName').textContent = d.name || c.name || '';
    $('#ygoStats').textContent = d.stats + (d.ja ? '' : '（日本語のデータがないため英語で表示しています）');
    const t = $('#ygoText');
    t.textContent = '';
    if (d.pendulum) {
      const h = div('ygohead');
      h.textContent = '【ペンデュラム効果】';
      const p = div('ygobody');
      p.textContent = d.pendulum;
      const h2 = div('ygohead');
      h2.textContent = '【モンスター効果】';
      t.append(h, p, h2);
    }
    const b = div('ygobody');
    b.textContent = d.text || '（テキストなし）';
    t.append(b);
  } catch (e) {
    if (seq !== ygoSeq) return;
    $('#ygoStats').textContent = 'カードのテキストを読み込めませんでした（通信を確認してください）';
  }
}

function showYgoMode(pick) {
  $('#ygoView').hidden = pick;
  $('#ygoPick').hidden = !pick;
  $('#ygoChange').hidden = pick || !canEditCards();
  const has = !!visibleCard(ygoFor)?.ygo;
  $('#ygoBack').hidden = !pick || !has;
  $('#ygoClear').hidden = !has;
}

function openYgo(cid, pick, cands) {
  ygoFor = cid;
  ygoCands = cands || null;
  $('#ygoDlg').hidden = false;
  $('#ygoFab').hidden = true;
  showYgoMode(!!pick);
  if (pick) openYgoPick();
  else renderYgoView();
}

function closeYgo() {
  ygoFor = null;
  ygoCands = null;
  ygoSeq++;
  $('#ygoDlg').hidden = true;
  renderYgoButtons(visibleCard(previewCid));
}

function ygoItem(card, note) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.textContent = card.name;
  if (card.en && card.en !== card.name) {
    const en = document.createElement('small');
    en.textContent = card.en;
    b.append(en);
  }
  if (note) {
    const n = document.createElement('small');
    n.className = 'ygonote';
    n.textContent = note;
    b.append(n);
  }
  b.addEventListener('click', () => {
    const cid = ygoFor;
    setYgo(cid, card, ygoCands);
    ygoCands = null;
    showYgoMode(false);
    renderYgoView();
  });
  li.append(b);
  return li;
}

// Other likely cards from the recognition, or the search results.
async function renderYgoList() {
  const list = $('#ygoList');
  const q = $('#ygoQuery').value.trim();
  const seq = ++ygoSeq;
  const c = visibleCard(ygoFor);
  if (!c) return closeYgo();
  try {
    let cards, note;
    if (q) {
      cards = await YgoId.search(q);
      note = cards.length ? '' : '見つかりませんでした';
    } else {
      cards = (await Promise.all((ygoCands || c.ygoAlt || []).filter(id => id !== c.ygo).map(id => YgoId.byId(id)))).filter(Boolean);
      note = cards.length ? (ygoCands ? 'はっきり一致するカードが見つかりませんでした。下は似ている候補です。違うときは名前で検索してください。'
        : '画像から似ていると判定した候補です。違うときは名前で検索してください。') : '名前で検索してください。';
    }
    if (seq !== ygoSeq) return;
    list.textContent = '';
    cards.forEach(k => list.append(ygoItem(k)));
    $('#ygoPickNote').textContent = note;
  } catch (e) {
    if (seq !== ygoSeq) return;
    $('#ygoPickNote').textContent = 'カードの一覧を読み込めませんでした（通信を確認してください）';
  }
}

function openYgoPick() {
  showYgoMode(true);
  $('#ygoQuery').value = '';
  $('#ygoList').textContent = '';
  $('#ygoPickNote').textContent = '読み込んでいます…';
  renderYgoList();
}

if (hasYgo()) {
  $('#ciYgoShow').addEventListener('click', () => previewCid && openYgo(previewCid));
  $('#ygoFab').addEventListener('click', () => previewCid && openYgo(previewCid));
  $('#ciYgoChange').addEventListener('click', () => previewCid && openYgo(previewCid, true));
  $('#ygoChange').addEventListener('click', openYgoPick);
  $('#ygoBack').addEventListener('click', () => { showYgoMode(false); renderYgoView(); });
  $('#ygoClose').addEventListener('click', closeYgo);
  $('#ygoDlg').addEventListener('click', e => { if (e.target.id === 'ygoDlg') closeYgo(); });
  $('#ygoQuery').addEventListener('input', renderYgoList);
  $('#ygoClear').addEventListener('click', () => {
    if (!confirm('このカードの判定を外しますか？（名前は残ります）')) return;
    setYgo(ygoFor, null);
    closeYgo();
  });
  $('#ciYgoFind').addEventListener('click', async () => {
    const cid = previewCid;
    const c = visibleCard(cid);
    if (!c || !IMG[c.img]) return;
    const btn = $('#ciYgoFind');
    btn.disabled = true;
    btn.textContent = '判定しています…';
    try {
      const r = await YgoId.identify(IMG[c.img]);
      if (!r.length) throw new Error('none');
      if (r[0].score < YgoId.NO_MATCH) {
        if (previewCid === cid) openYgo(cid, true, r.map(x => x.card.id));
        return;
      }
      setYgo(cid, r[0].card, r.map(x => x.card.id));
      if (previewCid === cid) openYgo(cid);
    } catch (e) {
      toast('判定できませんでした（通信を確認してください）');
    } finally {
      btn.disabled = false;
      btn.textContent = '遊戯王カードを判定';
    }
  });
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
    const opts = [['', '自動（同じ側の横並び）'], [NO_DRAW, 'なし（引かない）']].concat(S.zones.filter(o => o.id !== z.id).map(o => [o.id, o.name]));
    const dt = selectEl(opts, z.drawTo || '');
    dt.onchange = () => update(o => { o.drawTo = dt.value || null; });
    f.append(field('引いたカードの行き先', dt));
  }

  if (z.type === 'pile') {
    const ex = document.createElement('input');
    ex.type = 'checkbox';
    ex.checked = !!z.extraDeck;
    ex.onchange = () => update(o => { if (ex.checked) o.extraDeck = true; else delete o.extraDeck; });
    const l = document.createElement('label');
    l.className = 'field chkfield';
    l.append(ex, document.createTextNode(' EXデッキとして扱う（シャッフル・上下なし、元から入っていないカードは表向き）'));
    f.append(l);
  }

  const role = selectEl([['', 'なし'], ['mana', 'マナ（タップで捻る）'], ['shield', 'シールド（ブレイクできる）'], ['battle', 'バトルゾーン'], ['outside', '外部ゾーン（引かない）']], z.role || '');
  role.onchange = () => update(o => { if (role.value) o.role = role.value; else delete o.role; });
  f.append(field('役割', role));

  const sec = selectEl([['auto', '自動（横並びなら隠す）'], ['1', '隠す'], ['0', '隠さない']], z.secret == null ? 'auto' : z.secret ? '1' : '0');
  sec.onchange = () => update(o => { if (sec.value === 'auto') delete o.secret; else o.secret = sec.value === '1'; });
  f.append(field('対戦中、持ち主以外には裏向きで見せる', sec));

  const side = selectEl([['0', '自分'], ['1', '相手'], [String(BOTH), '両方']], String(z.side));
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
    n.onchange = () => update(o => { o[k] = clamp(snap(+n.value || 40), 40, k === 'w' ? boardW(S) : boardH(S)); });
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
let longPressAt = 0;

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
}

function closeMenu() { $('#menu').hidden = true; }

// Where a card can be moved: this screen's own side first.
function moveItems(cid, fromZid) {
  const items = [{ header: '移動先' }];
  const mine = viewSide() || 0;
  const order = z => (z.side === mine ? 0 : z.side === BOTH ? 1 : 2);
  const zones = S.zones.slice().sort((a, b) => order(a) - order(b));
  for (const z of zones) {
    if (z.type === 'pile' && z.extraDeck) {
      if (z.id !== fromZid) items.push({ label: `${zn(z)}へ`, fn: () => act(moveLabel(cid, z), () => moveCard(cid, z.id)) });   // no order: no top or bottom
    } else if (z.type === 'pile') {
      items.push({ label: `${zn(z)}の上へ`, fn: () => act(moveLabel(cid, z), () => moveCard(cid, z.id)) });
      if (z.face === 'down') items.push({ label: `${zn(z)}の下へ`, fn: () => act(moveLabel(cid, z) + '（下）', () => moveCard(cid, z.id, 0)) });
    } else if (z.id !== fromZid) {
      items.push({ label: `${zn(z)}へ`, fn: () => act(moveLabel(cid, z), () => moveCard(cid, z.id)) });
    }
  }
  return items;
}

function deleteCards(ids) {
  for (const cid of ids) {
    const l = locate(cid);
    if (l) S.piles[l.zid].splice(l.i, 1);
    delete S.cards[cid];
  }
}

// Removes every card in a zone, after asking.
function clearZone(z) {
  const n = pileOf(z.id).length;
  if (!n || !confirm(`「${zn(z)}」のカード${n}枚を削除します。よろしいですか？（「元に戻す」で戻せます）`)) return;
  act(`すべて削除: ${z.name}（${n}枚）`, () => deleteCards(pileOf(z.id).slice()));
  cleanImages();
}

function pileItems(z) {
  const n = pileOf(z.id).length;
  const t = drawTarget(z);
  const items = [{ header: `${zn(z)}（${n}枚）` }];
  if (n && t) items.push({ label: `1枚引く（→${zn(t)}）`, fn: () => drawFrom(z.id) });
  if (n) {
    if (!z.extraDeck) items.push({ label: 'シャッフル', fn: () => act('シャッフル', () => shuffle(z.id)) });
    items.push({ label: '中身を見る', fn: () => openPileView(z.id) });
    items.push({ label: 'すべて裏向きにする', fn: () => act('裏向き', () => pileOf(z.id).forEach(id => { S.cards[id].faceUp = false; })) });
    items.push({ label: 'すべて表向きにする', fn: () => act('表向き', () => pileOf(z.id).forEach(id => { S.cards[id].faceUp = true; })) });
    items.push({ label: `この山のカードをすべて削除（${n}枚）`, danger: true, fn: () => clearZone(z) });
  }
  const first = Object.values(S.cards).filter(c => c.home === z.id).length;
  if (first && mayReveal(z)) items.push({ label: `最初のデッキの中身を見る（${first}枚）`, fn: () => openPileView(z.id, true) });
  if (z.face === 'down' && t && z.side !== BOTH) {
    if (n && roleZone(z.side, 'shield')) items.push({ label: 'ゲーム開始（シャッフル・シールド5枚・5枚引く）', fn: () => gameStart(z) });
    if (roleZone(z.side, 'mana')) items.push({ label: 'ターン開始（全アンタップして1枚引く）', fn: () => turnStart(z) });
  }
  return items;
}

function cardMenu(cid, x, y) {
  const loc = locate(cid);
  if (!loc) return;
  const z = zoneById(loc.zid);
  const c = S.cards[cid];
  const seen = canSee(c, z);
  const nm = seen ? cardName(c) : 'カード';
  const upd = (label, fn) => act(`${label}: ${nm}`, () => fn(S.cards[cid]));
  const items = [
    { header: `${nm}（${zn(z)}）` },
    { label: '発動', fn: () => effect(`発動: ${nm}`, cid) },
    { label: c.chain ? `チェーンから外す（${c.chain}）` : `チェーンに積む（${nextChain()}）`, fn: () => upd('チェーン', o => { o.chain = o.chain ? 0 : nextChain(); }) },
    { label: c.target ? '対象を外す' : '対象にする', fn: () => upd('対象', o => { o.target = !o.target; }) },
    { label: c.hl ? 'ハイライトを外す' : 'ハイライト', fn: () => upd('ハイライト', o => { o.hl = !o.hl; }) },
    { label: c.neg ? '無効マークを外す' : '無効マーク', fn: () => upd('無効', o => { o.neg = !o.neg; }) },
    { sep: true },
    { label: c.faceUp ? '裏向きにする' : '表向きにする', fn: () => upd('表裏', o => { o.faceUp = !o.faceUp; delete o.peek; }) },
    { label: z.role === 'mana' ? (c.rot ? 'アンタップ' : 'タップ（マナを捻る）') : z.role === 'battle' ? (c.rot ? 'アンタップ' : 'タップ') : c.rot ? '縦向きにする' : '横向きにする',
      fn: () => upd(z.role ? (c.rot ? 'アンタップ' : 'タップ') : '縦横', o => { o.rot = !o.rot; }) },
    { label: `カウンター +1（${c.counter || 0}）`, fn: () => upd('カウンター', o => { o.counter = (o.counter || 0) + 1; }) },
  ];
  if (c.counter) items.push({ label: 'カウンター −1', fn: () => upd('カウンター', o => { o.counter = Math.max(0, (o.counter || 0) - 1); }) });
  if (seen) items.push({ label: '詳細・名前とメモ', fn: () => { showPreview(cid); $('#ciName').focus(); } });
  const mana = roleZone(sideOf(z), 'mana');
  if (mana && z.role !== 'mana') items.push({ label: 'マナチャージ', fn: () => act(`マナチャージ: ${nm}`, () => moveCard(cid, mana.id)) });
  const hand = handOf(sideOf(z));
  if (z.role === 'shield' && hand) items.push({ label: 'ブレイク（手札へ）', fn: () => act(`ブレイク: ${zn(z)}`, () => moveCard(cid, hand.id)) });
  if (!c.faceUp && z.type !== 'pile' && seen && mayReveal(z)) {
    items.push({ label: c.peek ? '相手の確認をやめる' : '裏向きのまま相手に見せる', fn: () => upd(c.peek ? '確認をやめる' : '裏向きのまま見せる', o => { if (o.peek) delete o.peek; else o.peek = true; }) });
  }
  if (isSecret(z) && seen && mayReveal(z)) {
    items.push({ label: c.revealed ? '公開をやめる' : '相手に公開する', fn: () => upd(c.revealed ? '公開をやめる' : '公開', o => { if (o.revealed) delete o.revealed; else o.revealed = true; }) });
  }
  if (isSecret(z) && mayReveal(z) && pileOf(z.id).length > 1) items.push(...revealItems(z));
  if (pileOf(z.id).some(id => S.cards[id].rot)) {
    items.push({ label: `「${zn(z)}」をすべてアンタップ`, fn: () => act('アンタップ', () => pileOf(z.id).forEach(id => { S.cards[id].rot = false; })) });
  }
  if (hasMarks()) items.push({ label: 'すべてのマークを外す', fn: clearMarks });
  items.push(...stackItems(z, x, y));
  items.push({ sep: true });
  items.push({ label: '移動…', fn: () => setTimeout(() => openMenu(moveItems(cid, z.id), x, y), 0) });
  items.push({ label: 'このカードを削除', danger: true, fn: () => { act(`削除: ${nm}`, () => deleteCards([cid])); cleanImages(); } });
  if (z.type !== 'pile' && pileOf(z.id).length > 1) {
    items.push({ label: `「${zn(z)}」のカードをすべて削除`, danger: true, fn: () => clearZone(z) });
  }
  if (z.type === 'pile' && loc.i === pileOf(z.id).length - 1) items.push({ sep: true }, ...pileItems(z));
  openMenu(items, x, y);
}

// Zones by role (Duel Masters): mana, shield and battle zones.
const sideOf = z => (z.side === BOTH ? viewSide() || 0 : z.side);
const roleZone = (side, role) => S.zones.find(o => o.side === side && o.role === role);
const handOf = side => S.zones.find(o => o.type === 'spread' && o.side === side && !o.role);
const sideName = side => (side === (viewSide() || 0) ? '自分' : '相手');

function untapSide(side) {
  const ids = S.zones.filter(o => o.side === side).flatMap(o => pileOf(o.id)).filter(id => S.cards[id].rot);
  if (!ids.length) return toast('タップしているカードはありません');
  act(`全アンタップ: ${sideName(side)}`, () => ids.forEach(id => { S.cards[id].rot = false; }));
}

// ---------- random choices and shuffling stacks ----------
const pickRandom = a => a[Math.floor(Math.random() * a.length)];
// What this screen calls a card it may or may not see.
const shownName = (cid, z) => (canSee(S.cards[cid], z) ? `「${cardName(S.cards[cid])}」` : '裏向きのカード');

// The deck that draws into this hand.
function deckFor(hand) {
  const piles = S.zones.filter(o => o.type === 'pile' && o.side === hand.side && !o.extraDeck && !isOutside(o));
  return piles.find(o => o.face === 'down' && drawTarget(o) && drawTarget(o).id === hand.id) ||
    piles.find(o => drawTarget(o) && drawTarget(o).id === hand.id) || null;
}

// Highlight one card of the zone, chosen at random. The history does not name it (it may be
// a hidden hand card); this screen is told which it is if it may see it.
function randomPick(z) {
  const ids = pileOf(z.id);
  if (!ids.length) return;
  const cid = pickRandom(ids);
  act(`ランダムに選択: ${zn(z)}（${ids.length}枚から）`, () => { S.cards[cid].hl = true; });
  toast(`ランダムに選ばれました: ${shownName(cid, z)}（ハイライトしました）`);
}

// Put one card of a hand, chosen at random, into its deck: on top, at the bottom, or shuffled in.
function randomToDeck(z, deck, where) {
  const ids = pileOf(z.id);
  if (!ids.length) return;
  const cid = pickRandom(ids);
  const name = shownName(cid, z);
  const how = { top: 'の上', bottom: 'の下', shuffle: 'に戻してシャッフル' }[where];
  act(`ランダムに${zn(deck)}${how}: ${zn(z)}から1枚`, () => {
    moveCard(cid, deck.id, where === 'bottom' ? 0 : undefined);
    if (where === 'shuffle') shuffle(deck.id);
  });
  toast(`${name}を${zn(deck)}${how === 'に戻してシャッフル' ? 'に戻してシャッフルしました' : how + 'に戻しました'}`);
}

// Menu items for a zone that is not a pile: random choices, and shuffling its cards.
function stackItems(z, x, y) {
  const n = pileOf(z.id).length;
  if (z.type === 'pile' || !n) return [];
  const items = [{ sep: true }, { label: `ランダムに1枚選ぶ（${zn(z)}）`, fn: () => randomPick(z) }];
  const deck = z.type === 'spread' ? deckFor(z) : null;
  if (deck) {
    items.push({ label: `ランダムに1枚${zn(deck)}に戻す…`, fn: () => setTimeout(() => openMenu([
      { header: `${zn(z)}からランダムに1枚` },
      { label: `${zn(deck)}の上に置く`, fn: () => randomToDeck(z, deck, 'top') },
      { label: `${zn(deck)}の下に置く`, fn: () => randomToDeck(z, deck, 'bottom') },
      { label: `${zn(deck)}に戻してシャッフル`, fn: () => randomToDeck(z, deck, 'shuffle') },
    ], x, y), 0) });
  }
  if (n > 1) {
    items.push({ label: z.type === 'slot' ? `重なったカードをシャッフル（${zn(z)}）` : `並びをシャッフル（${zn(z)}）`,
      fn: () => act(`シャッフル: ${zn(z)}`, () => shuffle(z.id)) });
  }
  return items;
}

// Only the owner shows their hand (anyone may when one person plays both sides).
const mayReveal = z => viewSide() == null || z.side === viewSide();

// Show or stop showing every card of a secret zone (a hand) to the other player.
function revealItems(z) {
  const ids = pileOf(z.id);
  const items = [];
  if (ids.some(id => !S.cards[id].revealed)) {
    items.push({ label: `「${zn(z)}」をすべて公開`, fn: () => act(`すべて公開: ${z.name}`, () => ids.forEach(id => { S.cards[id].revealed = true; })) });
  }
  if (ids.some(id => S.cards[id].revealed)) {
    items.push({ label: `「${zn(z)}」の公開をすべてやめる`, fn: () => act(`公開をやめる: ${z.name}`, () => ids.forEach(id => { delete S.cards[id].revealed; })) });
  }
  return items;
}

// Duel Masters game start: shuffle, 5 shields, draw 5.
function gameStart(deck) {
  const side = deck.side, shield = roleZone(side, 'shield'), hand = drawTarget(deck);
  if (!shield || !hand) return;
  act(`ゲーム開始: ${sideName(side)}`, () => {
    shuffle(deck.id);
    for (let i = 0; i < 5; i++) { const a = pileOf(deck.id); if (a.length) moveCard(a[a.length - 1], shield.id); }
    for (let i = 0; i < 5; i++) { const a = pileOf(deck.id); if (a.length) moveCard(a[a.length - 1], hand.id); }
  });
}

// Turn start: untap this side, then draw one.
function turnStart(deck) {
  const side = deck.side, hand = drawTarget(deck);
  act(`ターン開始: ${sideName(side)}`, () => {
    S.zones.filter(o => o.side === side).forEach(o => pileOf(o.id).forEach(id => { S.cards[id].rot = false; }));
    const a = pileOf(deck.id);
    if (a.length && hand) moveCard(a[a.length - 1], hand.id);
  });
}

function nextChain() {
  return Object.values(S.cards).reduce((m, c) => Math.max(m, c.chain || 0), 0) + 1;
}

const hasMarks = () => Object.values(S.cards).some(c => c.chain || c.target || c.hl || c.neg);

function clearMarks() {
  act('マークをすべて外す', () => {
    for (const c of Object.values(S.cards)) { c.chain = 0; c.target = false; c.hl = false; c.neg = false; }
  });
}

function addToken(zid) {
  const name = prompt('トークン（画像なしのカード）の名前', 'トークン');
  if (name == null) return;
  act(`トークン: ${name.trim() || 'トークン'}`, () => {
    const c = { id: uid('c'), img: null, name: name.trim(), token: true, faceUp: true, rot: false, counter: 0, home: null };
    S.cards[c.id] = c;
    pileOf(zid).push(c.id);
  });
}

function drawFrom(zid) {
  const z = zoneById(zid);
  const arr = pileOf(zid);
  const t = drawTarget(z);
  if (!arr.length || !t) return;
  act(`引く: ${z.name} → ${t.name}`, () => moveCard(arr[arr.length - 1], t.id));
}

function openContext(cid, zid, x, y) {
  if (cid) return cardMenu(cid, x, y);
  const z = zid && zoneById(zid);
  const items = z && z.type === 'pile' ? pileItems(z) : [];
  if (z) items.push({ sep: true }, { label: `トークンを置く（${zn(z)}）`, fn: () => addToken(z.id) });
  if (z && isSecret(z) && mayReveal(z) && pileOf(z.id).length) items.push(...revealItems(z));
  if (z) items.push(...stackItems(z, x, y));
  if (z && z.type !== 'pile' && pileOf(z.id).length) items.push({ label: `「${zn(z)}」のカードをすべて削除`, danger: true, fn: () => clearZone(z) });
  if (hasMarks()) items.push({ sep: true }, { label: 'すべてのマークを外す', fn: clearMarks });
  if (S.zones.some(o => o.role)) {
    const me = viewSide() || 0;
    items.push({ sep: true }, { label: '自分側をすべてアンタップ', fn: () => untapSide(me) });
    if (viewSide() == null) items.push({ label: '相手側をすべてアンタップ', fn: () => untapSide(1 - me) });
  }
  if (items.length && items[0].sep) items.shift();
  if (items.length) openMenu(items, x, y);
}

// ---------- pile view ----------
let pileViewZid = null;

// first: show every card that was put into this pile when it was imported, wherever it is
// now (the deck before any draws), instead of what is in the pile.
let pileViewFirst = false;
// Picking a card at random from the open pile: the cards it may be (null when not picking),
// and the card picked last.
let pvCands = null;
let pvChosen = null;
function openPileView(zid, first) {
  pileViewZid = zid;
  pileViewFirst = !!first;
  pvCands = null;
  pvChosen = null;
  $('#pileView').hidden = false;
  refreshPileView();
}

function refreshPileView() {
  if (!pileViewZid) return;
  const z = zoneById(pileViewZid);
  if (!z) { closePileView(); return; }
  let arr = pileOf(z.id).slice().reverse();
  if (pileViewFirst) {
    // Same cards together: by name, then by picture.
    arr = Object.values(S.cards).filter(c => c.home === z.id)
      .sort((a, b) => (a.name || '').localeCompare(b.name || '') || String(a.img).localeCompare(String(b.img))).map(c => c.id);
  }
  $('#pvTitle').textContent = pileViewFirst ? `最初の「${zn(z)}」（${arr.length}枚）` : `${zn(z)}（${arr.length}枚）`;
  $('#pvNote').textContent = pileViewFirst ? '取り込んだときにこの山に入れたカードです（今どこにあるかに関係なく表示します）。カードをタップすると詳細を表示します。' : '左が一番上です。カードをクリックするとメニューが開きます。';
  renderPvRandom(z, arr);
  const g = $('#pvGrid');
  g.textContent = '';
  for (const cid of arr) {
    const c = S.cards[cid];
    const el = div('pvcard' + (c.faceUp || pileViewFirst ? '' : ' down'));
    if (pileViewFirst) {
      if (IMG[c.img]) el.style.backgroundImage = `url(${IMG[c.img]})`;
      else el.textContent = cardName(c);
      el.onclick = () => showPreview(cid);
      g.append(el);
      continue;
    }
    if (!canSee(c, z)) el.classList.add('back');
    else if (IMG[c.img]) el.style.backgroundImage = `url(${IMG[c.img]})`;
    else el.textContent = cardName(c);
    if (pvCands && pvCands.has(cid)) el.classList.add('cand');
    if (pvChosen === cid) el.classList.add('chosen');
    el.onclick = e => {
      if (!pvCands) return cardMenu(cid, e.clientX, e.clientY);
      if (pvCands.has(cid)) pvCands.delete(cid); else pvCands.add(cid);
      refreshPileView();
    };
    g.append(el);
  }
}

function renderPvRandom(z, arr) {
  const can = !pileViewFirst && !replay && !spectating() && arr.length > 0;
  $('#pvRandRow').hidden = !can;
  if (!can) { pvCands = null; return; }
  if (pvCands) for (const id of [...pvCands]) if (!arr.includes(id)) pvCands.delete(id);
  $('#pvRandMode').textContent = pvCands ? '選ぶのをやめる' : 'ランダムに選ぶ';
  $('#pvRandAll').hidden = !pvCands;
  $('#pvRandGo').hidden = !pvCands;
  $('#pvRandGo').disabled = !pvCands || !pvCands.size;
  $('#pvRandInfo').textContent = pvCands ? `候補にするカードをタップしてください（${pvCands.size}枚）` : '';
}

$('#pvRandMode').addEventListener('click', () => {
  pvCands = pvCands ? null : new Set();
  pvChosen = null;
  refreshPileView();
});
$('#pvRandAll').addEventListener('click', () => {
  if (!pvCands || !pileViewZid) return;
  const all = pileOf(pileViewZid);
  pvCands = pvCands.size === all.length ? new Set() : new Set(all);
  refreshPileView();
});
$('#pvRandGo').addEventListener('click', () => {
  const z = pileViewZid && zoneById(pileViewZid);
  if (!z || !pvCands || !pvCands.size) return;
  const cands = [...pvCands];
  const cid = pickRandom(cands);
  pvCands = null;
  pvChosen = cid;
  act(`ランダムに選択: ${zn(z)}（候補${cands.length}枚から）`, () => { S.cards[cid].hl = true; });
  refreshPileView();
  toast(`ランダムに選ばれました: ${shownName(cid, z)}（光っているカード。タップでメニュー）`);
});

function closePileView() {
  pileViewZid = null;
  pileViewFirst = false;
  pvCands = null;
  pvChosen = null;
  $('#pileView').hidden = true;
  renderPreview();   // a face-down card of that pile may no longer be looked at
}

// ---------- gestures ----------
let g = null;
let ghost = null;
let lastTap = { cid: null, t: 0 };

board.addEventListener('pointerdown', e => {
  if (replay || spectating() || e.button !== 0) return;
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
    if (g === gg && !gg.moved) { gg.long = true; longPressAt = Date.now(); openContext(gg.cid, gg.zid, gg.sx, gg.sy); }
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

// During a replay, clicking a card only shows its details.
board.addEventListener('click', e => {
  if (!replay && !spectating()) return;
  const cEl = e.target.closest('.card');
  if (cEl) showPreview(cEl.dataset.card);
});

board.addEventListener('contextmenu', e => {
  e.preventDefault();
  if (replay || spectating() || mode === 'edit') return;
  if (Date.now() - longPressAt < 700) return;  // the long press already opened the menu
  const cEl = e.target.closest('.card');
  const p = boardPt(e.clientX, e.clientY);
  openContext(cEl ? cEl.dataset.card : null, cEl ? cEl.dataset.zone : (zoneAt(p) || {}).id, e.clientX, e.clientY);
});

function tap(gs, e) {
  const z = gs.zid && zoneById(gs.zid);
  if (z && z.type === 'pile') { openMenu(pileItems(z), e.clientX, e.clientY); return; }
  if (!gs.cid) return;
  if (z && z.role === 'mana') {   // tap a mana card to turn it (マナを捻る) or turn it back
    const c = S.cards[gs.cid];
    act(c.rot ? 'マナをアンタップ' : 'マナを捻る', () => { S.cards[gs.cid].rot = !S.cards[gs.cid].rot; });
    showPreview(gs.cid);
    return;
  }
  const now = Date.now();
  if (lastTap.cid === gs.cid && now - lastTap.t < 350) {
    lastTap = { cid: null, t: 0 };
    act('表裏', () => { const c = S.cards[gs.cid]; c.faceUp = !c.faceUp; delete c.peek; });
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
  // Recent positions, to tell a flick from a drag.
  (g.trail || (g.trail = [])).push({ x: e.clientX, y: e.clientY, t: performance.now() });
  if (g.trail.length > 8) g.trail.shift();
}

// A flick: the finger was moving fast when it let go. Returns the zone the card was
// flicked towards (the first one in that direction), or null.
function flickTarget(e, fromZid) {
  const tr = g.trail || [];
  const now = performance.now();
  const recent = tr.filter(q => now - q.t < 120);
  if (recent.length < 2) return null;
  const a = recent[0], b = { x: e.clientX, y: e.clientY };
  const dt = Math.max(1, now - a.t);
  if (Math.hypot(b.x - a.x, b.y - a.y) / dt < 0.5) return null;   // px per ms: slower is a drag
  // Direction in board units (boardPt also handles the turned-around board).
  const p0 = boardPt(a.x, a.y), p1 = boardPt(b.x, b.y);
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  let best = null, bestT = Infinity;
  for (const z of S.zones) {
    if (z.id === fromZid) continue;
    // Where the line from the release point in that direction enters the zone (slab method).
    let t0 = 0, t1 = Infinity;
    for (const [o, d, lo, hi] of [[p1.x, dx, z.x, z.x + z.w], [p1.y, dy, z.y, z.y + z.h]]) {
      if (Math.abs(d) < 1e-6) { if (o < lo || o > hi) { t0 = Infinity; break; } continue; }
      let u = (lo - o) / d, v = (hi - o) / d;
      if (u > v) [u, v] = [v, u];
      t0 = Math.max(t0, u); t1 = Math.min(t1, v);
    }
    if (t0 <= t1 && t0 < bestT) { bestT = t0; best = z; }
  }
  return best;
}

function endDrag(e) {
  ghost.remove();
  ghost = null;
  const p = boardPt(e.clientX, e.clientY);
  let z = zoneAt(p);
  const cid = g.cid;
  const loc = locate(cid);
  if (loc && (!z || z.id === loc.zid)) {
    // Let go outside any zone, or back where it came from, while moving fast: a flick.
    const f = flickTarget(e, loc.zid);
    if (f) { act(moveLabel(cid, f), () => moveCard(cid, f.id)); return; }   // flies there (animated)
  }
  skipAnim = true;
  if (!z || !loc) { render(); return; }
  if (z.type === 'spread') {
    const rest = pileOf(z.id).filter(id => id !== cid);
    const rev = viewSide() === 1;
    const idx = cardSlots(z, rest, rev).filter(s => (rev ? s.x + CW / 2 > p.x : s.x + CW / 2 < p.x)).length;
    if (loc.zid === z.id && idx === loc.i) { render(); return; }
    act(moveLabel(cid, z), () => moveCard(cid, z.id, idx));
  } else {
    if (loc.zid === z.id) { render(); return; }
    act(moveLabel(cid, z), () => moveCard(cid, z.id));
  }
}

function moveLabel(cid, z) {
  const c = S.cards[cid];
  const from = locateIn(S, cid);
  const known = from && canSee(c, from, true) && (c.faceUp || z.face === 'up');
  return `${known ? cardName(c) : '裏向きのカード'} → ${z.name}`;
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
    z.w = clamp(snap(g.ow + dx), 40, boardW(S) - z.x);
    z.h = clamp(snap(g.oh + dy), 40, boardH(S) - z.y);
  } else {
    z.x = clamp(snap(g.ox + dx), 0, boardW(S) - z.w);
    z.y = clamp(snap(g.oy + dy), 0, boardH(S) - z.h);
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

// New zones go near the middle of the board, between the two sides.
const midY = h => clamp(snap(boardH(S) / 2 - h / 2), 0, boardH(S) - h);

document.querySelectorAll('[data-add]').forEach(b => {
  b.onclick = () => {
    const z = makeZone({ type: b.dataset.add, x: 20 });
    z.w = Math.min(z.w, boardW(S) - 40);
    z.y = midY(z.h);
    addZones([z]);
  };
});

// Changes the board size. Growing taller moves this side's zones down, so the new room
// is in the middle between the two sides. Zones are kept inside the board.
function resizeBoard(nw, nh) {
  // Whole units, not rounded to tens: the default boards are not multiples of 10.
  nw = clamp(Math.round(+nw || boardW(S)), 300, 3000);
  nh = clamp(Math.round(+nh || boardH(S)), 300, 3000);
  if (nw === boardW(S) && nh === boardH(S)) return renderSide();
  act('盤面の大きさ', () => {
    const dy = nh - boardH(S);
    for (const z of S.zones) {
      if (z.side === 0) z.y += dy;
      else if (z.side === BOTH) z.y += Math.round(dy / 2);   // stays in the middle
      z.w = Math.min(z.w, nw);
      z.h = Math.min(z.h, nh);
      z.x = clamp(z.x, 0, nw - z.w);
      z.y = clamp(z.y, 0, nh - z.h);
    }
    S.bw = nw;
    S.bh = nh;
  });
  fit();
  render();
}

$('#bsW').onchange = () => resizeBoard($('#bsW').value, boardH(S));
$('#bsH').onchange = () => resizeBoard(boardW(S), $('#bsH').value);
$('#growMid').onclick = () => resizeBoard(boardW(S), boardH(S) + 120);
$('#growRight').onclick = () => resizeBoard(boardW(S) + 100, boardH(S));

$('#addRow').onclick = () => {
  const n = clamp(+$('#rowCount').value || 1, 1, 12);
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push(makeZone({ type: 'slot', name: '置き場' + (i + 1), x: Math.min(20 + i * 90, boardW(S) - 80), y: midY(106) }));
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
    const mine = S.zones.filter(z => z.side === 0);
    const shared = S.zones.filter(z => z.side === BOTH);   // used by both: kept as they are
    S.zones = mine.concat(shared, mirrorOf(mine));
    selZone = null;
  });
};

// Replaces the layout. Cards move to the zone with the same name on the same side;
// cards with no such zone go to that side's deck.
function replaceZones(zones, bw, bh) {
  const n = Object.keys(S.cards).length;
  if (n && !confirm(`レイアウトを置き換えます。カード${n}枚は、同じ名前の場所（なければ山札）に移します。よろしいですか？`)) return;
  act('レイアウト変更', () => {
    const fallback = side => {
      const s2 = side === BOTH ? 0 : side;
      return zones.find(z => z.side === s2 && z.type === 'pile' && z.face === 'down' && !isOutside(z)) ||
        zones.find(z => z.side === s2 && z.type === 'pile' && z.face === 'down') ||
        zones.find(z => z.side === s2) || zones[0];
    };
    // Renamed zones: EXゾーン → EXモンスターゾーン, 場1 → メイン1 (and the （相手） ones).
    const same = (a, b) => a === b || (a === 'EXゾーン' && b === 'EXモンスターゾーン') || a.replace(/^場(\d)/, 'メイン$1') === b;
    const target = old => zones.find(z => z.id === old.id) || zones.find(z => z.side === old.side && same(old.name, z.name)) ||
      zones.find(z => same(old.name, z.name)) || fallback(old.side);
    const map = {};
    for (const old of S.zones) { const to = target(old); if (to) map[old.id] = to.id; }
    const piles = {};
    for (const old of S.zones) {
      const ids = S.piles[old.id] || [];
      if (!ids.length) continue;
      if (!map[old.id]) { ids.forEach(id => delete S.cards[id]); continue; }
      (piles[map[old.id]] || (piles[map[old.id]] = [])).push(...ids);
    }
    // Where each card came from (its home) follows its zone, wherever the card is now.
    for (const c of Object.values(S.cards)) if (c.home && map[c.home]) c.home = map[c.home];
    S.zones = zones;
    S.bw = bw || PC_SIZE[0];
    S.bh = bh || PC_SIZE[1];
    S.piles = piles;
    selZone = null;
  });
}

// Deletes stored card images that nothing refers to any more (the board, undo/redo, the replay).
function cleanImages() {
  if (watch) return;   // while in someone else's room, the board here is not ours
  const used = new Set();
  const scan = text => { for (const m of text.matchAll(/"img":"([^"]+)"/g)) used.add(m[1]); };
  scan(JSON.stringify(S));
  undoStack.forEach(scan);
  redoStack.forEach(scan);
  if (lastReplay) scan(JSON.stringify(lastReplay));
  if (rec) scan(JSON.stringify(rec.frames));
  for (const id of Object.keys(IMG)) {
    if (used.has(id)) continue;
    delete IMG[id];
    Store.deleteImage(id);
  }
}

$('#layoutDefault').onclick = () => applyPreset($('#presetSel').value, 'both');
$('#presetMine').onclick = () => applyPreset($('#presetSel').value, 'mine');
$('#presetOpp').onclick = () => applyPreset($('#presetSel').value, 'opp');

$('#layoutExport').onclick = () => download('layout.json', { type: 'cardtable-layout', zones: S.zones, bw: boardW(S), bh: boardH(S) });

$('#layoutImport').onclick = () => pickJSON(data => {
  if (!data || !Array.isArray(data.zones)) throw new Error('レイアウトのファイルではありません');
  replaceZones(data.zones, data.bw, data.bh);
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
  if (m === 'edit' && watch) return;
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
$('#btnToBoard').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
$('#btnToSide').onclick = () => $('#side').scrollIntoView({ behavior: 'smooth', block: 'start' });
$('#btnRedo').onclick = redo;

$('#btnReset').onclick = () => {
  if (!confirm('すべてのカードを取り込んだときの場所に戻し、裏向きの山をシャッフルします。トークンとマークは消えます。よろしいですか？')) return;
  act('初期位置に戻す', () => {
    for (const cid of Object.keys(S.cards)) {
      if (S.cards[cid].token) { const l = locate(cid); if (l) S.piles[l.zid].splice(l.i, 1); delete S.cards[cid]; }
    }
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
      c.chain = 0; c.target = false; c.hl = false; c.neg = false;
      delete c.revealed;
      moveCard(cid, target[cid]);
    }
    S.zones.filter(z => z.type === 'pile' && z.face === 'down').forEach(z => shuffle(z.id));
  });
};

// ---------- record / replay ----------
$('#btnRec').onclick = () => {
  if (replay) return;
  if (!rec) {
    if (lastReplay && lastReplay.length > 1 && !confirm('記録を始めると、今あるリプレイは上書きされます。よろしいですか？')) return;
    rec = { frames: [{ label: '記録開始', state: clone(S) }] };
  } else {
    lastReplay = rec.frames;
    rec = null;
    const ok = Store.saveReplay(lastReplay);
    toast(`${lastReplay.length - 1}件の操作を記録しました` + (ok ? '' : '（保存は容量不足で失敗）'));
  }
  updateRecButton();
  $('#btnBanner').hidden = !rec;
};

$('#btnBanner').onclick = () => {
  if (!rec) return;
  const t = prompt('リプレイで大きく表示する文字', 'ターン終了');
  if (!t) return;
  recordFrame({ label: `テキスト: ${t}`, state: clone(S), banner: t, dur: 1500 });
  showBanner(t);
};

$('#btnReplay').onclick = () => {
  if (rec) return toast('記録中はリプレイできません');
  if (hook('side') != null) return toast('対戦中はリプレイできません');
  if (!lastReplay || lastReplay.length < 2) return toast('記録されたリプレイがありません');
  setMode('play');
  closePileView();
  replay = { frames: lastReplay, i: 0, timer: null };
  $('#replayBar').hidden = false;
  gotoFrame(0);
};

function gotoFrame(i) {
  replay.i = clamp(i, 0, replay.frames.length - 1);
  updateReplay();
  const f = replay.frames[replay.i];
  if (f.fx) flash(f.fx);
  if (f.banner) showBanner(f.banner);
}

function updateReplay() {
  const f = replay.frames[replay.i];
  $('#rpInfo').textContent = `${replay.i} / ${replay.frames.length - 1}　${f.label}`;
  $('#rpPlay').textContent = replay.timer ? '一時停止' : '再生';
  fit();
  render();
  renderSide();
}

function stopReplayTimer() {
  if (replay && replay.timer) { clearTimeout(replay.timer); replay.timer = null; }
}

function scheduleNext() {
  const f = replay.frames[replay.i];
  replay.timer = setTimeout(() => {
    if (!replay) return;
    if (replay.i >= replay.frames.length - 1) { replay.timer = null; updateReplay(); return; }
    gotoFrame(replay.i + 1);
    if (replay.i >= replay.frames.length - 1) { replay.timer = null; updateReplay(); return; }
    scheduleNext();
  }, (f.dur || STEP_MS) / speed);
}

function replayCmd(k) {
  if (!replay) return;
  const last = replay.frames.length - 1;
  if (k === 'first') { stopReplayTimer(); gotoFrame(0); }
  if (k === 'prev') { stopReplayTimer(); gotoFrame(replay.i - 1); }
  if (k === 'next') { stopReplayTimer(); gotoFrame(replay.i + 1); }
  if (k === 'play') {
    if (replay.timer) { stopReplayTimer(); updateReplay(); return; }
    if (replay.i >= last) gotoFrame(0);
    scheduleNext();
    updateReplay();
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
    renderSide();
  }
}

$('#replayBar').addEventListener('click', e => {
  const k = e.target.dataset.rp;
  if (k) replayCmd(k);
});
$('#rpSpeed').addEventListener('change', e => { speed = +e.target.value || 1; });

// history list and replay editing
function renderHistory() {
  const ul = $('#historyList');
  ul.textContent = '';
  replay.frames.forEach((f, i) => {
    const li = document.createElement('li');
    li.textContent = `${i}. ${f.label}` + (f.dur && !f.banner ? `（${f.dur / 1000}秒）` : '');
    if (i === replay.i) li.className = 'cur';
    li.onclick = () => { stopReplayTimer(); gotoFrame(i); };
    ul.append(li);
  });
  const cur = ul.querySelector('.cur');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
  const f = replay.frames[replay.i];
  $('#hMerge').disabled = replay.i < 2 || !!f.dur || !!replay.frames[replay.i - 1].dur;
  $('#hDelete').disabled = !f.dur;
}

function editReplay(fn) {
  stopReplayTimer();
  fn(replay.frames);
  lastReplay = replay.frames;
  if (!Store.saveReplay(lastReplay)) toast('リプレイの保存に失敗しました（容量不足の可能性があります）');
  updateReplay();
}

$('#hWait').onclick = () => editReplay(fr => {
  const dur = +$('#hWaitLen').value || 1000;
  fr.splice(replay.i + 1, 0, { label: '待機', state: clone(fr[replay.i].state), dur });
  replay.i++;
});

$('#hText').onclick = () => {
  const t = prompt('リプレイで大きく表示する文字', 'ターン終了');
  if (!t) return;
  editReplay(fr => {
    fr.splice(replay.i + 1, 0, { label: `テキスト: ${t}`, state: clone(fr[replay.i].state), banner: t, dur: 1500 });
    replay.i++;
  });
};

$('#hMerge').onclick = () => editReplay(fr => {
  const i = replay.i;
  if (i < 2) return;
  const a = fr[i - 1], b = fr[i];
  b.label = `${a.label} ＋ ${b.label}`;
  b.fx = b.fx || a.fx;
  fr.splice(i - 1, 1);
  replay.i = i - 1;
});

$('#hDelete').onclick = () => editReplay(fr => {
  if (!fr[replay.i].dur) return;
  fr.splice(replay.i, 1);
  replay.i = Math.min(replay.i, fr.length - 1);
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
  redoStack = [];
  previewCid = null;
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
  if (e.key === 'Escape') closeMenu();
  if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const k = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
  if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); undo(); return; }
  if (replay && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (e.key === ' ') { e.preventDefault(); replayCmd('play'); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); replayCmd('prev'); }
    if (e.key === 'ArrowRight') { e.preventDefault(); replayCmd('next'); }
  }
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
  mySide: () => viewSide() || 0,
  shuffleZone(zid) {
    const z = zoneById(zid);
    if (z && z.type === 'pile' && !z.extraDeck && pileOf(zid).length > 1) act(`シャッフル: ${z.name}`, () => shuffle(zid));
  },
  toast,
  // items: [{ url?, copies, name?, memo?, tint?, ygo?, ygoAlt? }]; a card without url shows its name.
  // Returns the number of cards added.
  async addCards(zid, items, label) {
    const z = zoneById(zid);
    if (!z || !items.length) return 0;
    const list = [];
    for (const it of items) {
      let im = null;
      if (it.url) {
        im = uid('i');
        IMG[im] = it.url;
        if (isGuest()) hook('sendImg', im, it.url);
        else await Store.putImage(im, it.url);
      }
      for (let k = 0; k < (it.copies || 1); k++) list.push([im, it]);
    }
    act(label || 'カード追加', () => {
      for (const [im, it] of list) {
        const c = { id: uid('c'), img: im, faceUp: z.face !== 'down', rot: false, counter: 0, home: zid };
        if (it.name) c.name = it.name;
        if (it.memo) c.memo = it.memo;
        if (it.tint) c.tint = it.tint;
        if (it.ygo) { c.ygo = it.ygo; if (it.ygoAlt) c.ygoAlt = it.ygoAlt; }
        S.cards[c.id] = c;
        pileOf(zid).push(c.id);
      }
    });
    return list.length;
  },
};

// ---------- init ----------
(async () => {
  const saved = Store.loadState();
  S = saved && Array.isArray(saved.zones) ? saved : newState();
  // Boards saved before the EXデッキ setting existed: their EXデッキ piles get it.
  S.zones.forEach(z => { if (z.type === 'pile' && /^EXデッキ/.test(z.name) && z.extraDeck == null) z.extraDeck = true; });
  Object.assign(IMG, await Store.allImages());
  lastReplay = Store.loadReplay();
  fit();
  render();
  renderSide();
  cleanImages();   // images left over from cards deleted earlier
})();
