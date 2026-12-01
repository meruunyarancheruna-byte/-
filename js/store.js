'use strict';
// Persistence: card images in IndexedDB, board state and replay in localStorage.
const Store = (() => {
  const STATE_KEY = 'cardtable-state';
  const REPLAY_KEY = 'cardtable-replay';
  let dbp = null;

  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open('cardtable', 1);
        req.onupgradeneeded = () => req.result.createObjectStore('images');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }

  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction('images', mode);
      const result = fn(tx.objectStore('images'));
      tx.oncomplete = () => resolve(result && result.result);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function putImage(id, data) {
    try { await run('readwrite', s => s.put(data, id)); } catch (e) { console.warn('image save failed', e); }
  }

  async function deleteImage(id) {
    try { await run('readwrite', s => s.delete(id)); } catch (e) { console.warn(e); }
  }

  async function clearImages() {
    try { await run('readwrite', s => s.clear()); } catch (e) { console.warn(e); }
  }

  async function allImages() {
    const out = {};
    try {
      const d = await db();
      await new Promise((resolve, reject) => {
        const tx = d.transaction('images', 'readonly');
        const req = tx.objectStore('images').openCursor();
        req.onsuccess = () => {
          const cur = req.result;
          if (cur) { out[cur.key] = cur.value; cur.continue(); }
        };
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { console.warn('image load failed', e); }
    return out;
  }

  function readJSON(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function writeJSON(key, value) {
    try {
      if (value == null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) { console.warn('state save failed', e); return false; }
  }

  return {
    putImage, deleteImage, clearImages, allImages,
    loadState: () => readJSON(STATE_KEY),
    saveState: s => writeJSON(STATE_KEY, s),
    loadReplay: () => readJSON(REPLAY_KEY),
    saveReplay: r => writeJSON(REPLAY_KEY, r),
  };
})();
