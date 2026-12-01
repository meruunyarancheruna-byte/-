'use strict';
// Cuts a grid of cards out of an image the user supplies.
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

  let img = null;
  let ds = 1;                 // display scale (canvas px per image px)
  const manual = new Map();   // "r,c" -> true (include) / false (exclude)
  const copies = new Map();   // "r,c" -> number of copies (default 1)
  let blank = new Set();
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

  const key = (r, c) => r + ',' + c;
  const excluded = k => (manual.has(k) ? !manual.get(k) : blank.has(k));

  function detectBlank() {
    blank = new Set();
    if (!img || !skip.checked) return;
    const v = vals();
    const oc = document.createElement('canvas');
    oc.width = oc.height = 16;
    const octx = oc.getContext('2d', { willReadFrequently: true });
    for (let r = 0; r < v.rows; r++) {
      for (let c = 0; c < v.cols; c++) {
        const R = cellRect(v, r, c);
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
        if (sd < 14) blank.add(key(r, c));
      }
    }
  }

  function draw() {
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
    const v = vals();
    let count = 0;
    for (let r = 0; r < v.rows; r++) {
      for (let c = 0; c < v.cols; c++) {
        const R = cellRect(v, r, c);
        const x = R.x * ds, y = R.y * ds, w = R.w * ds, h = R.h * ds;
        if (excluded(key(r, c))) {
          ctx.fillStyle = 'rgba(0,0,0,0.65)';
          ctx.fillRect(x, y, w, h);
          ctx.strokeStyle = '#ff6b6b';
          ctx.beginPath();
          ctx.moveTo(x, y); ctx.lineTo(x + w, y + h);
          ctx.moveTo(x + w, y); ctx.lineTo(x, y + h);
          ctx.stroke();
        } else {
          count++;
          const n = copies.get(key(r, c)) || 1;
          count += n - 1;
          ctx.strokeStyle = '#4fd1ff';
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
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
      }
    }
    ctx.strokeStyle = '#ffd84f';
    ctx.lineWidth = 2;
    ctx.strokeRect(v.x * ds, v.y * ds, v.w * ds, v.h * ds);
    info.textContent = `${count}枚を切り出します`;
  }

  function changed() {
    manual.clear();
    copies.clear();
    detectBlank();
    draw();
  }

  function fillTargets() {
    const prev = target.value;
    target.textContent = '';
    for (const z of App.zones()) {
      const o = document.createElement('option');
      o.value = z.id;
      o.textContent = z.name;
      target.append(o);
    }
    if ([...target.options].some(o => o.value === prev)) target.value = prev;
    else {
      const pile = App.zones().find(z => z.type === 'pile' && z.side === App.mySide());
      if (pile) target.value = pile.id;
    }
  }

  function imgPt(e) {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (cv.width / r.width) / ds, y: (e.clientY - r.top) * (cv.height / r.height) / ds };
  }

  cv.addEventListener('pointerdown', e => {
    if (!img) return;
    cv.setPointerCapture(e.pointerId);
    drag = { p: imgPt(e), moved: false, shift: e.shiftKey };
  });

  cv.addEventListener('pointermove', e => {
    if (!drag) return;
    const p = imgPt(e);
    if (!drag.moved && Math.hypot(p.x - drag.p.x, p.y - drag.p.y) * ds < 4) return;
    drag.moved = true;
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

  cv.addEventListener('pointerup', e => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (d.moved) { changed(); return; }
    const v = vals();
    for (let r = 0; r < v.rows; r++) {
      for (let c = 0; c < v.cols; c++) {
        const R = cellRect(v, r, c);
        if (d.p.x >= R.x && d.p.x <= R.x + R.w && d.p.y >= R.y && d.p.y <= R.y + R.h) {
          const k = key(r, c);
          if (d.shift || $('#slClick').value === 'copies') {
            if (excluded(k)) manual.set(k, true);
            else copies.set(k, (copies.get(k) || 1) % 3 + 1);
          } else manual.set(k, excluded(k));
          draw();
          return;
        }
      }
    }
  });

  for (const k in F) F[k].addEventListener('input', changed);
  skip.addEventListener('change', changed);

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
      changed();
    };
    im.onerror = () => App.toast('画像を読み込めませんでした');
    im.src = url;
  });

  $('#slCut').addEventListener('click', async () => {
    if (!img) return App.toast('先に画像を選んでください');
    const v = vals();
    const items = [];
    for (let r = 0; r < v.rows; r++) {
      for (let c = 0; c < v.cols; c++) {
        if (excluded(key(r, c))) continue;
        const R = cellRect(v, r, c);
        if (R.w < 2 || R.h < 2) continue;
        const oc = document.createElement('canvas');
        oc.width = Math.round(R.w);
        oc.height = Math.round(R.h);
        oc.getContext('2d').drawImage(img, R.x, R.y, R.w, R.h, 0, 0, oc.width, oc.height);
        items.push({ url: oc.toDataURL('image/jpeg', 0.9), copies: copies.get(key(r, c)) || 1 });
      }
    }
    if (!items.length) return App.toast('切り出すマスがありません');
    const name = target.selectedOptions[0] ? target.selectedOptions[0].textContent : '';
    const n = await App.addCards(target.value, items);
    App.toast(`${n}枚を「${name}」に追加しました`);
  });

  function open() {
    fillTargets();
    ov.hidden = false;
    draw();
  }

  $('#slClose').addEventListener('click', () => { ov.hidden = true; });
  $('#btnImport').addEventListener('click', open);
  window.addEventListener('resize', () => { if (!ov.hidden) draw(); });

  return { open };
})();
