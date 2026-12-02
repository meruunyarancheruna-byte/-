'use strict';
// Cuts cards out of an image the user supplies: found automatically (js/detect.js),
// or from a grid the user sets up by hand.
const Slicer = (() => {
  const ov = $('#slicer');
  const cv = $('#slCanvas');
  const ctx = cv.getContext('2d');
  const F = {
    rows: $('#slRows'), cols: $('#slCols'), x: $('#slX'), y: $('#slY'),
    w: $('#slW'), h: $('#slH'), gx: $('#slGx'), gy: $('#slGy'), inset: $('#slInset'),
  };
  const skip = $('#slSkip');
  const target = $('#slTarget');
  const info = $('#slInfo');
  const GROUP_COLORS = ['#ffd84f', '#4fd1ff', '#ff6bd6', '#7dff6b', '#ffa04f'];
  const SKIP = 'skip';                               // a group's destination: do not import it
  // Last destination of each group, by zone name. Kept separately for each number of groups,
  // so a choice made for main / extra / side does not apply to an image split differently.
  const MEMORY_KEY = 'cardtable-import-targets';
  const memoryKey = () => `${MEMORY_KEY}:${groups.length}`;

  function remembered() {
    try { return JSON.parse(localStorage.getItem(memoryKey())) || []; } catch (e) { return []; }
  }
  function remember() {
    const names = groups.map(g => {
      if (g.target === SKIP) return SKIP;
      const z = App.zones().find(o => o.id === g.target);
      return z ? z.name : null;
    });
    try { localStorage.setItem(memoryKey(), JSON.stringify(names)); } catch (e) { /* not saved: fine */ }
  }

  // Where a group goes when nothing has been chosen yet: what was chosen last time, else the
  // deck; with three groups (main / extra / side deck) the third is not imported.
  function defaultTarget(i) {
    const was = remembered()[i];
    if (was === SKIP) return SKIP;
    if (was) {
      const side = App.mySide();
      const z = App.zones().find(o => o.name === was && o.side === side) || App.zones().find(o => o.name === was);
      if (z) return z.id;
    }
    if (i === 2 && groups.length === 3) return SKIP;
    return null;   // zoneOptions picks the deck
  }

  let img = null;
  let ds = 1;                 // display scale (canvas px per image px)
  let mode = 'auto';          // 'auto' (found cards) or 'manual' (grid)
  let groups = [];            // auto: [{ cells: [{x,y,w,h}], target }]
  const manual = new Map();   // cell key -> true (include) / false (exclude)
  const copies = new Map();   // cell key -> number of copies (default 1)
  let blank = new Set();      // manual cells that look empty
  let drag = null;

  function vals() {
    const v = {};
    for (const k in F) v[k] = +F[k].value || 0;
    v.rows = Math.max(1, Math.round(v.rows));
    v.cols = Math.max(1, Math.round(v.cols));
    return v;
  }

  function cellRect(v, r, c) {
    const cw = (v.w - v.gx * (v.cols - 1)) / v.cols;
    const ch = (v.h - v.gy * (v.rows - 1)) / v.rows;
    const i = Math.min(v.inset, cw / 3, ch / 3);
    return { x: v.x + c * (cw + v.gx) + i, y: v.y + r * (ch + v.gy) + i, w: cw - 2 * i, h: ch - 2 * i };
  }

  // Every cell on screen: { key, rect, group }.
  function cells() {
    if (mode === 'dm') return [];
    if (mode === 'auto') {
      return groups.flatMap((g, gi) => g.cells.map((rect, i) => ({ key: `a${gi},${i}`, rect, group: gi })));
    }
    const v = vals();
    const out = [];
    for (let r = 0; r < v.rows; r++) {
      for (let c = 0; c < v.cols; c++) out.push({ key: `m${r},${c}`, rect: cellRect(v, r, c), group: -1 });
    }
    return out;
  }

  const excluded = k => (manual.has(k) ? !manual.get(k) : blank.has(k));

  function detectBlank() {
    blank = new Set();
    if (!img || !skip.checked || mode !== 'manual') return;
    const oc = document.createElement('canvas');
    oc.width = oc.height = 16;
    const octx = oc.getContext('2d', { willReadFrequently: true });
    for (const { key, rect: R } of cells()) {
      if (R.w < 2 || R.h < 2) continue;
      octx.clearRect(0, 0, 16, 16);
      octx.drawImage(img, R.x, R.y, R.w, R.h, 0, 0, 16, 16);
      const d = octx.getImageData(0, 0, 16, 16).data;
      let sum = 0, sum2 = 0;
      const n = d.length / 4;
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        sum += l;
        sum2 += l * l;
      }
      const sd = Math.sqrt(Math.max(0, sum2 / n - (sum / n) ** 2));
      if (sd < 14) blank.add(key);
    }
  }

  function draw() {
    $('#slModeAuto').classList.toggle('on', mode === 'auto');
    $('#slModeManual').classList.toggle('on', mode === 'manual');
    $('#slModeDm').classList.toggle('on', mode === 'dm');
    $('#slAuto').hidden = mode !== 'auto';
    $('#slDm').hidden = mode !== 'dm';
    // A Duel Masters deck needs no image.
    for (const id of ['#slCanvasWrap', '#slImageRow', '#slClickRow', '#slYgoRow']) $(id).hidden = mode === 'dm';
    $('#slCut').textContent = mode === 'dm' ? 'デッキを追加' : '切り出して追加';
    if (mode === 'dm') { renderDm(); return; }
    cv.style.touchAction = mode === 'manual' ? 'none' : 'pan-y';   // let a swipe scroll unless selecting an area
    $('#slManual').hidden = mode !== 'manual';
    if (!img) {
      cv.width = 10; cv.height = 10;
      info.textContent = '';
      return;
    }
    const wrapW = $('#slCanvasWrap').clientWidth || 800;
    ds = Math.min(1, wrapW / img.width);
    cv.width = Math.round(img.width * ds);
    cv.height = Math.round(img.height * ds);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    const perGroup = groups.map(() => 0);
    let count = 0;
    for (const { key, rect: R, group } of cells()) {
      const x = R.x * ds, y = R.y * ds, w = R.w * ds, h = R.h * ds;
      if (excluded(key)) {
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#ff6b6b';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(x + w, y + h);
        ctx.moveTo(x + w, y); ctx.lineTo(x, y + h);
        ctx.stroke();
        continue;
      }
      if (group >= 0 && groups[group].target === SKIP) {
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(x, y, w, h);
        continue;
      }
      const n = copies.get(key) || 1;
      count += n;
      if (group >= 0) perGroup[group] += n;
      ctx.strokeStyle = group >= 0 ? GROUP_COLORS[group % GROUP_COLORS.length] : '#4fd1ff';
      ctx.lineWidth = group >= 0 ? 2 : 1;
      ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
      if (n > 1) {
        const fs = Math.max(12, Math.min(28, w / 3));
        ctx.font = `bold ${fs}px sans-serif`;
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fillRect(x + 2, y + 2, fs * 1.9, fs * 1.3);
        ctx.fillStyle = '#ffd84f';
        ctx.textBaseline = 'top';
        ctx.fillText('×' + n, x + 5, y + 4);
      }
    }
    if (mode === 'manual') {
      const v = vals();
      ctx.strokeStyle = '#ffd84f';
      ctx.lineWidth = 2;
      ctx.strokeRect(v.x * ds, v.y * ds, v.w * ds, v.h * ds);
    } else {
      document.querySelectorAll('#slGroups .slgcount').forEach((el, i) => {
        el.textContent = groups[i] && groups[i].target === SKIP ? '—' : `${perGroup[i] || 0}枚`;
      });
    }
    info.textContent = `${count}枚を切り出します`;
  }

  function changed() {
    manual.clear();
    copies.clear();
    detectBlank();
    draw();
  }

  // Options: 取り込まない first (for groups), then this player's zones, shared zones, the other side's.
  function zoneOptions(sel, value, allowSkip) {
    sel.textContent = '';
    if (allowSkip) {
      const o = document.createElement('option');
      o.value = SKIP;
      o.textContent = '取り込まない';
      sel.append(o);
    }
    const mine = App.mySide();
    const order = z => (z.side === mine ? 0 : z.side === BOTH ? 1 : 2);
    for (const z of App.zones().slice().sort((a, b) => order(a) - order(b))) {
      const o = document.createElement('option');
      o.value = z.id;
      o.textContent = zn(z);
      sel.append(o);
    }
    if (value && [...sel.options].some(o => o.value === value)) sel.value = value;
    else {
      const side = App.mySide();
      const pile = App.zones().find(z => z.type === 'pile' && z.side === side && z.face === 'down' && !isOutside(z)) ||
        App.zones().find(z => z.type === 'pile' && z.side === side);
      if (pile) sel.value = pile.id;
    }
  }

  function renderGroups() {
    const box = $('#slGroups');
    box.textContent = '';
    if (!groups.length) {
      const p = document.createElement('p');
      p.className = 'note';
      p.textContent = img ? 'カードを見つけられませんでした。「手動で指定」で範囲を指定してください。' : '画像を選ぶと、カードを自動で見つけます。';
      box.append(p);
      return;
    }
    groups.forEach((g, i) => {
      const row = document.createElement('div');
      row.className = 'slgroup';
      const sw = document.createElement('span');
      sw.className = 'slgsw';
      sw.style.background = GROUP_COLORS[i % GROUP_COLORS.length];
      const name = document.createElement('span');
      name.textContent = `まとまり${i + 1}`;
      const cnt = document.createElement('span');
      cnt.className = 'slgcount';
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `まとまり${i + 1}の追加先`);
      zoneOptions(sel, g.target || defaultTarget(i), true);
      g.target = sel.value;
      sel.onchange = () => { g.target = sel.value; remember(); draw(); };
      const arrow = document.createElement('span');
      arrow.textContent = '→';
      row.append(sw, name, cnt, arrow, sel);
      box.append(row);
    });
  }

  function runDetect() {
    groups = [];
    if (!img) return;
    try {
      groups = DetectCards.detect(img).groups.map(g => ({ cells: g.cells, target: null }));
    } catch (e) {
      console.warn('card detection failed', e);
    }
    if (!groups.length && mode === 'auto') App.toast('カードを自動で見つけられませんでした。手動で範囲を指定してください');
  }

  function setMode(m) {
    mode = m;
    manual.clear();
    copies.clear();
    detectBlank();
    renderGroups();
    draw();
  }

  function imgPt(e) {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (cv.width / r.width) / ds, y: (e.clientY - r.top) * (cv.height / r.height) / ds };
  }

  // Only a tap (no movement) includes, excludes or adds copies of a card. In automatic mode a
  // swipe scrolls the page; in manual mode a drag selects the area.
  cv.addEventListener('pointerdown', e => {
    if (!img) return;
    if (mode === 'manual') cv.setPointerCapture(e.pointerId);
    drag = { p: imgPt(e), sx: e.clientX, sy: e.clientY, moved: false, shift: e.shiftKey };
  });

  cv.addEventListener('pointercancel', () => { drag = null; });   // the browser took the touch to scroll

  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 8) return;
    drag.moved = true;
    if (mode !== 'manual') return;
    const p = imgPt(e);
    const x0 = clamp(Math.min(p.x, drag.p.x), 0, img.width);
    const y0 = clamp(Math.min(p.y, drag.p.y), 0, img.height);
    const x1 = clamp(Math.max(p.x, drag.p.x), 0, img.width);
    const y1 = clamp(Math.max(p.y, drag.p.y), 0, img.height);
    F.x.value = Math.round(x0);
    F.y.value = Math.round(y0);
    F.w.value = Math.round(x1 - x0);
    F.h.value = Math.round(y1 - y0);
    manual.clear();
    copies.clear();
    draw();
  });

  cv.addEventListener('pointerup', () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved) { if (mode === 'manual') changed(); return; }
    for (const { key: k, rect: R } of cells()) {
      if (d.p.x >= R.x && d.p.x <= R.x + R.w && d.p.y >= R.y && d.p.y <= R.y + R.h) {
        if (d.shift || $('#slClick').value === 'copies') {
          if (excluded(k)) manual.set(k, true);
          else copies.set(k, (copies.get(k) || 1) % 3 + 1);
        } else manual.set(k, excluded(k));
        draw();
        return;
      }
    }
  });

  for (const k in F) F[k].addEventListener('input', changed);
  skip.addEventListener('change', changed);
  $('#slModeAuto').addEventListener('click', () => setMode('auto'));
  $('#slModeManual').addEventListener('click', () => setMode('manual'));

  $('#slFile').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const url = URL.createObjectURL(f);
    const im = new Image();
    im.onload = () => {
      img = im;
      F.x.value = 0; F.y.value = 0;
      F.w.value = im.width; F.h.value = im.height;
      F.rows.value = 1; F.cols.value = 1;
      info.textContent = 'カードを探しています…';
      setTimeout(() => {
        runDetect();
        setMode(groups.length ? 'auto' : 'manual');
      }, 30);
    };
    im.onerror = () => App.toast('画像を読み込めませんでした');
    im.src = url;
  });

  function cutCell(R) {
    const oc = document.createElement('canvas');
    oc.width = Math.round(R.w);
    oc.height = Math.round(R.h);
    oc.getContext('2d').drawImage(img, R.x, R.y, R.w, R.h, 0, 0, oc.width, oc.height);
    return oc.toDataURL('image/jpeg', 0.9);
  }

  // ---------- Duel Masters decks (js/dmdeck.js) ----------
  const dmDeck = () => {
    const v = $('#dmDeckSel').value;
    if (v === 'text') return DmDeck.parseText($('#dmText').value);
    return DmDeck.savedDecks()[+v] || null;
  };

  async function renderDm() {
    const sel = $('#dmDeckSel');
    const prev = sel.value;
    const decks = DmDeck.savedDecks();
    sel.textContent = '';
    decks.forEach((d, i) => {
      const o = document.createElement('option');
      o.value = String(i);
      o.textContent = `${d.name}（${DmDeck.sum(d.main)}枚）`;
      sel.append(o);
    });
    const t = document.createElement('option');
    t.value = 'text';
    t.textContent = 'テキストで入力する';
    sel.append(t);
    sel.value = [...sel.options].some(o => o.value === prev) ? prev : sel.options[0].value;
    $('#dmText').hidden = sel.value !== 'text';
    const side = $('#dmSide');
    if (!side.dataset.ready) { side.value = String(App.mySide()); side.dataset.ready = '1'; }
    const d = dmDeck();
    const db = await DmDeck.cardData();
    const parts = d ? `メイン ${DmDeck.sum(d.main)}枚・超次元 ${DmDeck.sum(d.hyper || {})}枚・超GR ${DmDeck.sum(d.gr || {})}枚` : '';
    $('#dmInfo').textContent = (parts ? parts + '　' : '') + (db
      ? `カードデータ ${db.size}枚：名前・文明・効果を使います`
      : 'カードデータが未読み込み：名前だけのカードになります（デュエマ一人回しで読み込めます）');
    info.textContent = d ? `${DmDeck.sum(d.main) + DmDeck.sum(d.hyper || {}) + DmDeck.sum(d.gr || {})}枚を追加します` : '';
  }

  // Where each part of a deck goes on the chosen side: 山札, 超次元, 超GR (else the deck).
  function dmZone(side, part) {
    const zs = App.zones().filter(z => z.side === side);
    const deck = zs.find(z => z.type === 'pile' && z.name.replace(/（相手）$/, '') === '山札') ||
      zs.find(z => z.type === 'pile' && z.face === 'down' && !isOutside(z)) || zs.find(z => z.type === 'pile');
    if (part === 'hyper') return zs.find(z => z.name.replace(/（相手）$/, '') === '超次元') || deck;
    if (part === 'gr') return zs.find(z => z.name.replace(/（相手）$/, '') === '超GR') || deck;
    return deck;
  }

  async function dmAdd() {
    const d = dmDeck();
    if (!d) return App.toast('デッキがありません');
    const side = +$('#dmSide').value;
    const done = [], missing = [];
    for (const part of ['main', 'hyper', 'gr']) {
      const r = await DmDeck.items(d[part]);
      if (!r.items.length) continue;
      missing.push(...r.missing);
      const z = dmZone(side, part);
      if (!z) return App.toast('山札のゾーンがありません。盤面編集でデュエマの配置にしてください');
      const n = await App.addCards(z.id, r.items, `デッキ追加: ${d.name}`);
      if ($('#slShuffle').checked && part !== 'hyper') App.shuffleZone(z.id);
      done.push(`「${zn(z)}」に${n}枚`);
    }
    if (!done.length) return App.toast('追加するカードがありません');
    App.toast(done.join('、') + '追加しました' + (missing.length ? `（データに無い名前：${missing.slice(0, 2).join('、')}${missing.length > 2 ? ' ほか' : ''}）` : ''));
    ov.hidden = true;
  }

  $('#slModeDm').addEventListener('click', () => setMode('dm'));
  $('#dmDeckSel').addEventListener('change', () => renderDm());
  $('#dmText').addEventListener('input', () => renderDm());

  // ---------- Yu-Gi-Oh! recognition (js/ygoid.js) ----------
  const YGO_KEY = 'cardtable-import-ygo';
  const ygo = $('#slYgo');
  try { ygo.checked = localStorage.getItem(YGO_KEY) === '1'; } catch (e) { /* off */ }
  ygo.addEventListener('change', () => {
    try { localStorage.setItem(YGO_KEY, ygo.checked ? '1' : '0'); } catch (e) { /* not kept */ }
  });

  // Names each item after the card it is recognised as. False if the user gave up.
  let busy = false;
  async function recognise(items) {
    if (busy) return false;
    busy = true;
    const btn = $('#slCut');
    btn.disabled = true;
    let unsure = 0, missed = 0;
    try {
      info.textContent = 'カードの判定データを読み込んでいます…';
      await YgoId.load();
      for (let i = 0; i < items.length; i++) {
        info.textContent = `カードを判定しています… ${i + 1} / ${items.length}`;
        await new Promise(r => setTimeout(r, 0));   // let the page show the progress
        const r = await YgoId.identify(items[i].url);
        // A card whose art is not in the index scores well under 0.7; a recognised one
        // usually 0.9 or more.
        if (!r.length || r[0].score < YgoId.NO_MATCH) { missed++; continue; }
        items[i].name = r[0].card.name;
        items[i].ygo = r[0].card.id;
        items[i].ygoAlt = r.map(x => x.card.id);
        if (r[0].score < YgoId.SURE) unsure++;
      }
      info.textContent = '';
      const msg = [];
      if (missed) msg.push(`${missed}枚は判定できませんでした（カードを選んで「遊戯王カードを判定」から名前で探せます）`);
      if (unsure) msg.push(`${unsure}枚は判定に自信がありません。違うときは「カードを変更」で直してください`);
      if (msg.length) App.toast(msg.join('。'));
      return true;
    } catch (e) {
      info.textContent = '';
      return confirm('カードの判定データを読み込めませんでした（通信を確認してください）。名前なしで追加しますか？');
    } finally {
      busy = false;
      btn.disabled = false;
    }
  }

  $('#slCut').addEventListener('click', async () => {
    if (mode === 'dm') return dmAdd();
    if (!img) return App.toast('先に画像を選んでください');
    // Cards for each destination, in reading order.
    const byTarget = new Map();
    for (const { key, rect: R, group } of cells()) {
      if (excluded(key) || R.w < 2 || R.h < 2) continue;
      const zid = group >= 0 ? groups[group].target : target.value;
      if (!zid || zid === SKIP) continue;
      if (!byTarget.has(zid)) byTarget.set(zid, []);
      byTarget.get(zid).push({ url: cutCell(R), copies: copies.get(key) || 1 });
    }
    if (!byTarget.size) return App.toast('切り出すカードがありません');
    if (ygo.checked && typeof YgoId !== 'undefined') {
      if (!(await recognise([...byTarget.values()].flat()))) return;
    }
    const done = [];
    for (const [zid, items] of byTarget) {
      const n = await App.addCards(zid, items);
      if ($('#slShuffle').checked) App.shuffleZone(zid);
      const z = App.zones().find(o => o.id === zid);
      done.push(`「${z ? zn(z) : ''}」に${n}枚`);
    }
    App.toast(done.join('、') + '追加しました');
    if (mode === 'auto') ov.hidden = true;
  });

  function open() {
    zoneOptions(target, target.value);
    renderGroups();
    ov.hidden = false;
    draw();
  }

  $('#slClose').addEventListener('click', () => { ov.hidden = true; });
  $('#btnImport').addEventListener('click', open);
  window.addEventListener('resize', () => { if (!ov.hidden) draw(); });

  return { open };
})();
