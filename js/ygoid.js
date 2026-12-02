'use strict';
// Recognises Yu-Gi-Oh! cards in card images by their artwork, and fetches their Japanese
// name and text.
//
// The index (data/ygo/) holds, for every artwork known to YGOPRODeck, a small colour
// thumbnail of the art (feat.bin) and the card it belongs to (index.json: YGOJSON id and
// names). It is built by tools/ygo_index.py. Card text is not kept in this site: it is read
// from YGOJSON on GitHub (or, for the newest cards, in English from YGOPRODeck) when a card's
// details are opened.
//
// Recognition: the art of a card in a deck image is cut out at a few likely places (card
// layouts differ between sources), each cut is reduced to the same thumbnail, and the
// closest thumbnail in the index wins. It can be wrong; the card can then be changed by hand.
const YgoId = (() => {
  const BASE = 'data/ygo/';
  const TEXT_URL = id => `https://raw.githubusercontent.com/iconmaster5326/YGOJSON/v1/individual/cards/${id}.json`;
  // Cards YGOJSON does not have yet (index id "p<number>"): English text from YGOPRODeck.
  const YPD_URL = n => `https://db.ygoprodeck.com/api/v7/cardinfo.php?id=${n}`;
  const INNER = 0.06;   // trimmed off each side of the art before sampling (same as the index)
  // Possible art squares in a card cell, as fractions of the cell height: [left, top, side].
  // The first is the printed card layout; the others are deck images from the official app
  // (narrower frame, larger art) with the card at slightly different places in the cell.
  const PLACES = [];
  for (const [top, side] of [[0.185, 0.521], [0.19, 0.54]]) {
    for (const left of [0.025, 0.04, 0.055, 0.07, 0.085]) PLACES.push([left, top, side]);
  }

  let index = null;       // Promise of { G, D, rows, feat, cards }
  const texts = new Map();

  function load() {
    if (index) return index;
    index = (async () => {
      const [meta, bin] = await Promise.all([
        fetch(BASE + 'index.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }),
        fetch(BASE + 'feat.bin').then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
      ]);
      const D = meta.G * meta.G * 3;
      const feat = new Int8Array(bin);
      if (feat.length !== meta.rows.length * D) throw new Error('index size');
      // Each row is stored scaled to fill -127..127; 1 / its length turns a dot product into
      // a similarity from -1 to 1.
      const inv = new Float32Array(meta.rows.length);
      for (let r = 0; r < inv.length; r++) {
        let s = 0;
        for (let k = r * D; k < (r + 1) * D; k++) s += feat[k] * feat[k];
        inv[r] = s ? 1 / Math.sqrt(s) : 0;
      }
      // cards: [id, ja name, en name]; rows: card number of each artwork
      return { G: meta.G, D, rows: meta.rows, feat, inv, cards: meta.cards, made: meta.made };
    })();
    index.catch(() => { index = null; });   // try again next time
    return index;
  }

  // Mean colour of each of G x G cells of a square [x0, x0+s) x [y0, y0+s) of RGBA pixels,
  // centred per channel and scaled to length 1. Must match tools/ygo_index.py.
  function sample(px, w, x0, y0, s, G) {
    const v = new Float32Array(G * G * 3);
    const d = s * INNER;
    const ax = x0 + d, ay = y0 + d, as = s - 2 * d;
    for (let j = 0; j < G; j++) {
      const ya = Math.floor(ay + as * j / G);
      const yb = Math.max(ya + 1, Math.floor(ay + as * (j + 1) / G));
      for (let i = 0; i < G; i++) {
        const xa = Math.floor(ax + as * i / G);
        const xb = Math.max(xa + 1, Math.floor(ax + as * (i + 1) / G));
        let r = 0, g = 0, b = 0, n = 0;
        for (let y = ya; y < yb; y++) {
          let p = (y * w + xa) * 4;
          for (let x = xa; x < xb; x++, p += 4) { r += px[p]; g += px[p + 1]; b += px[p + 2]; n++; }
        }
        const o = (j * G + i) * 3;
        v[o] = r / n; v[o + 1] = g / n; v[o + 2] = b / n;
      }
    }
    const m = [0, 0, 0];
    for (let k = 0; k < v.length; k++) m[k % 3] += v[k];
    for (let c = 0; c < 3; c++) m[c] /= G * G;
    let len = 0;
    for (let k = 0; k < v.length; k++) { v[k] -= m[k % 3]; len += v[k] * v[k]; }
    len = Math.sqrt(len) || 1;
    for (let k = 0; k < v.length; k++) v[k] /= len;
    return v;
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('image'));
      im.src = url;
    });
  }

  // Best matches for one card image (a data URL of one card): [{ card, score }], best first,
  // one entry per card.
  async function identify(url, top = 5) {
    const ix = await load();
    const im = await loadImage(url);
    const w = im.naturalWidth, h = im.naturalHeight;
    if (w < 8 || h < 8) return [];
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(im, 0, 0);
    const px = cx.getImageData(0, 0, w, h).data;
    const qs = [];
    for (const [l, t, s] of PLACES) {
      const x0 = l * h, y0 = t * h, side = s * h;
      if (x0 + side > w || y0 + side > h) continue;
      qs.push(sample(px, w, x0, y0, side, ix.G));
    }
    if (!qs.length) qs.push(sample(px, w, 0, 0, Math.min(w, h), ix.G));
    // Best score of each card over all places.
    const best = new Map();
    const { feat, D, rows, inv } = ix;
    for (let r = 0; r < rows.length; r++) {
      const o = r * D;
      let hi = -Infinity;
      for (const q of qs) {
        let s = 0;
        for (let k = 0; k < D; k++) s += q[k] * feat[o + k];
        if (s > hi) hi = s;
      }
      hi *= inv[r];
      const c = rows[r];
      if (!(best.get(c) >= hi)) best.set(c, hi);
    }
    return [...best].sort((a, b) => b[1] - a[1]).slice(0, top)
      .map(([c, s]) => ({ card: card(ix, c), score: s }));
  }

  const card = (ix, c) => ({ id: ix.cards[c][0], name: ix.cards[c][1] || ix.cards[c][2], en: ix.cards[c][2] });

  const norm = s => String(s).normalize('NFKC').toLowerCase().replace(/[\s　・･\-－‐ー「」"'.,]/g, '');

  // Cards whose Japanese or English name contains the words typed.
  async function search(q, max = 30) {
    const ix = await load();
    const n = norm(q);
    if (!n) return [];
    const out = [];
    for (let c = 0; c < ix.cards.length && out.length < max * 4; c++) {
      const ja = norm(ix.cards[c][1] || ''), en = norm(ix.cards[c][2] || '');
      const at = Math.min(...[ja.indexOf(n), en.indexOf(n)].filter(i => i >= 0));
      if (at !== Infinity) out.push([at === 0 ? 0 : 1, (ix.cards[c][1] || ix.cards[c][2]).length, c]);
    }
    out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return out.slice(0, max).map(x => card(ix, x[2]));
  }

  async function byId(id) {
    const ix = await load();
    const c = ix.cards.findIndex(x => x[0] === id);
    return c >= 0 ? card(ix, c) : null;
  }

  const ATTR = { light: '光', dark: '闇', earth: '地', water: '水', fire: '炎', wind: '風', divine: '神' };
  const RACE = {
    warrior: '戦士', machine: '機械', fiend: '悪魔', dragon: 'ドラゴン', spellcaster: '魔法使い', fairy: '天使',
    beast: '獣', wingedbeast: '鳥獣', cyberse: 'サイバース', aqua: '水', rock: '岩石', insect: '昆虫',
    beastwarrior: '獣戦士', zombie: 'アンデット', plant: '植物', psychic: 'サイキック', reptile: '爬虫類',
    pyro: '炎', thunder: '雷', dinosaur: '恐竜', fish: '魚', seaserpent: '海竜', wyrm: '幻竜',
    illusion: '幻想魔', divinebeast: '幻神獣', creatorgod: '創造神',
  };
  const KIND = {
    fusion: '融合', synchro: 'シンクロ', xyz: 'エクシーズ', link: 'リンク', ritual: '儀式', pendulum: 'ペンデュラム',
    tuner: 'チューナー', effect: '効果', normal: '通常', flip: 'リバース', gemini: 'デュアル', spirit: 'スピリット',
    union: 'ユニオン', toon: 'トゥーン',
  };
  const SUB = { normal: '通常', continuous: '永続', quickplay: '速攻', field: 'フィールド', equip: '装備', counter: 'カウンター', ritual: '儀式' };

  // The card's line of stats, e.g. 「★4 地属性 戦士族／効果 ATK 1500 / DEF 1000」.
  function stats(d) {
    if (d.cardType === 'spell' || d.cardType === 'trap') {
      return `${SUB[d.subcategory] || ''}${d.cardType === 'spell' ? '魔法' : '罠'}`;
    }
    if (d.cardType !== 'monster' && d.cardType !== 'token') return '';
    const p = [];
    if (d.linkArrows) p.push(`LINK-${d.linkArrows.length}`);
    else if (d.rank != null) p.push(`ランク${d.rank}`);
    else if (d.level != null) p.push(`★${d.level}`);
    if (d.attribute) p.push(`${ATTR[d.attribute] || d.attribute}属性`);
    const kinds = [...new Set([...(d.monsterCardTypes || []), ...(d.abilities || []), ...(d.classifications || [])])]
      .map(k => KIND[k] || k);
    if (d.type) p.push(`${RACE[d.type] || d.type}族` + (kinds.length ? '／' + kinds.join('／') : ''));
    if (d.scale != null) p.push(`スケール${d.scale}`);
    if (d.atk != null) p.push(`ATK ${d.atk}` + (d.def != null ? ` / DEF ${d.def}` : ''));
    return p.join(' ');
  }

  // A card from YGOPRODeck (cards YGOJSON does not have yet), in YGOJSON's terms for stats().
  const key = s => String(s || '').toLowerCase().replace(/[\s-]/g, '');
  function fromYpd(c) {
    const t = String(c.type || '');
    const d = { cardType: /Spell/.test(t) ? 'spell' : /Trap/.test(t) ? 'trap' : /Token/.test(t) ? 'token' : 'monster' };
    if (d.cardType === 'spell' || d.cardType === 'trap') { d.subcategory = key(c.race); return d; }
    d.attribute = key(c.attribute);
    d.type = key(c.race);
    const kinds = (c.typeline || []).map(key);
    d.monsterCardTypes = kinds.filter(k => ['fusion', 'synchro', 'xyz', 'link', 'ritual'].includes(k));
    d.classifications = kinds.filter(k => !d.monsterCardTypes.includes(k) && KIND[k]);
    if (c.linkval != null) d.linkArrows = new Array(c.linkval).fill(0);
    else if (/XYZ/.test(t)) d.rank = c.level;
    else d.level = c.level;
    d.scale = c.scale;
    d.atk = c.atk;
    if (c.linkval == null) d.def = c.def;
    return d;
  }

  // { name, stats, text, pendulum, ja } of a card, in Japanese where YGOJSON has it.
  function details(id) {
    if (texts.has(id)) return texts.get(id);
    let p;
    if (/^[0-9a-f-]{36}$/.test(id)) {
      p = fetch(TEXT_URL(id)).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(d => {
        const t = (d.text && (d.text.ja || d.text.en)) || {};
        return { name: t.name || '', stats: stats(d), text: t.effect || '', pendulum: t.pendulumEffect || '', ja: !!(d.text && d.text.ja) };
      });
    } else if (/^p\d+$/.test(id)) {
      p = fetch(YPD_URL(id.slice(1))).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(j => {
        const c = j.data[0];
        return { name: c.name, stats: stats(fromYpd(c)), text: c.monster_desc || c.desc || '', pendulum: c.pend_desc || '', ja: false };
      });
    } else {
      return Promise.reject(new Error('id'));
    }
    texts.set(id, p);
    p.catch(() => texts.delete(id));
    return p;
  }

  // Scores: below NO_MATCH the card is taken as not found; below SURE as unsure.
  return { load, identify, search, byId, details, NO_MATCH: 0.7, SURE: 0.85 };
})();
