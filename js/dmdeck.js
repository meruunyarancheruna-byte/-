'use strict';
// Duel Masters decks for the card table: the decks made on the デュエマ一人回し page (dm/),
// or a text list. Card names, colours and text come from the card data that page keeps in
// this browser (if it was loaded); images from the ones set on that page.
const DmDeck = (() => {
  const CIV = { 光: '#f3d34a', 水: '#3d9be9', 闇: '#8a7ba8', 火: '#ef5a4c', 自然: '#3fb46a' };
  const COLOURLESS = '#a3a9b3';
  const norm = s => String(s).normalize('NFKC').toLowerCase().replace(/[\s　・･]/g, '');
  const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

  // Decks saved by the デュエマ一人回し page (same site, so the same browser storage).
  function savedDecks() {
    try {
      const d = JSON.parse(localStorage.getItem('dm_decks'));
      return Array.isArray(d) ? d.filter(x => x && x.main && typeof x.main === 'object') : [];
    } catch (e) { return []; }
  }

  // "4 カード名" per line; lines after [超次元] / [超GR] go to those zones (the dm/ page's format).
  function parseText(text) {
    const d = { name: 'テキスト', main: {}, hyper: {}, gr: {} };
    let z = 'main';
    for (let line of String(text).split('\n')) {
      line = line.trim();
      if (!line) continue;
      if (/超次元/.test(line) && /^\[|^【/.test(line)) { z = 'hyper'; continue; }
      if (/GR/.test(line) && /^\[|^【/.test(line)) { z = 'gr'; continue; }
      const m = line.match(/^(\d+)\s*[x×枚]?\s*(.+)$/);
      if (!m) continue;
      const n = m[2].trim();
      d[z][n] = (d[z][n] || 0) + Math.min(+m[1], 99);
    }
    return d;
  }

  let dbPromise = null;
  // The card data saved by the dm/ page, or null when it was not loaded there.
  function cardData() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(resolve => {
      try {
        const r = indexedDB.open('dm-cards', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onerror = () => resolve(null);
        r.onsuccess = () => {
          try {
            const q = r.result.transaction('kv', 'readonly').objectStore('kv').get('cards');
            q.onsuccess = () => {
              const d = q.result;
              if (!Array.isArray(d)) return resolve(null);
              const by = new Map(), byNorm = new Map();
              for (const c of d) {
                if (!Array.isArray(c) || typeof c[0] !== 'string') continue;
                by.set(c[0], c);
                if (!byNorm.has(norm(c[0]))) byNorm.set(norm(c[0]), c);
              }
              resolve({ size: d.length, by, byNorm, all: d });
            };
            q.onerror = () => resolve(null);
          } catch (e) { resolve(null); }
        };
      } catch (e) { resolve(null); }
    });
    return dbPromise;
  }

  function find(db, name) {
    if (!db) return null;
    return db.by.get(name) || db.byNorm.get(norm(name)) ||
      db.all.find(c => typeof c[0] === 'string' && norm(c[0]).startsWith(norm(name))) || null;
  }

  // The card's text as the dm/ page shows it.
  function cardText(c) {
    const faces = Array.isArray(c[1]) ? c[1] : [];
    return faces.map((f, i) => (faces.length > 1 ? `【${i + 1}面】` : '') +
      [f[0], f[1], f[2] !== '' && f[2] != null ? 'コスト' + f[2] : '', f[3] !== '' && f[3] != null ? 'パワー' + f[3] : '', f[4]]
        .filter(Boolean).join('・') + '\n' + String(f[5] || '').split(' / ').join('\n')).join('\n\n');
  }

  function tint(c) {
    const civ = c && c[1] && c[1][0] ? String(c[1][0][1] || '') : '';
    const first = civ.split('/').map(x => CIV[x]).find(Boolean);
    return first || COLOURLESS;
  }

  const image = name => { try { return localStorage.getItem('dm_img:' + name); } catch (e) { return null; } };

  // Cards to add for one part of a deck: [{ name, memo, tint, url, copies }], plus names not in the data.
  async function items(part) {
    const db = await cardData();
    const out = [], missing = [];
    for (const [name, copies] of Object.entries(part || {})) {
      if (!copies) continue;
      const c = find(db, name);
      if (db && !c) missing.push(name);
      const shown = c ? c[0] : name;
      const url = image(shown);
      out.push({ name: shown, memo: c ? cardText(c) : '', tint: c ? tint(c) : COLOURLESS, url: url && /^data:image\//.test(url) ? url : null, copies });
    }
    return { items: out, missing };
  }

  // The card's text from the card data, or '' (used for cards added before the data was loaded).
  async function textFor(name) {
    const c = find(await cardData(), name);
    return c ? cardText(c) : '';
  }

  return { savedDecks, parseText, cardData, items, textFor, sum };
})();
