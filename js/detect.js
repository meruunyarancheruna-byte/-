'use strict';
// Finds the cards in a deck-list image: a grid of same-size cards on a plain background,
// possibly split into several blocks (for example main deck / extra deck / side deck)
// by headings. Returns { groups: [{ cells: [{ x, y, w, h }] }] } in image pixels.
const DetectCards = (() => {
  const MAX_SIDE = 2000;   // analyse big images at a reduced size

  function median(a) {
    if (!a.length) return 0;
    const s = a.slice().sort((x, y) => x - y);
    return s[s.length >> 1];
  }

  // The background is the most common colour (quantised).
  function backgroundColour(d) {
    const hist = new Map();
    for (let i = 0; i < d.length; i += 16) {
      const k = (d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | (d[i + 2] >> 4);
      hist.set(k, (hist.get(k) || 0) + 1);
    }
    let best = 0, bestN = -1;
    for (const [k, n] of hist) if (n > bestN) { bestN = n; best = k; }
    return [((best >> 8) & 15) * 16 + 8, ((best >> 4) & 15) * 16 + 8, (best & 15) * 16 + 8];
  }

  function analyse(img) {
    const s = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
    const W = Math.max(1, Math.round(img.width * s)), H = Math.max(1, Math.round(img.height * s));
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0, W, H);
    const d = cx.getImageData(0, 0, W, H).data;
    const bg = backgroundColour(d);
    const fg = new Uint8Array(W * H);
    for (let i = 0, j = 0; j < fg.length; i += 4, j++) {
      fg[j] = Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 60 ? 1 : 0;
    }
    return { W, H, s, fg, d };
  }

  // Longest stretch of foreground in each row (thin gaps bridged), and foreground fraction.
  function rowStats({ W, H, fg }) {
    const run = new Float32Array(H), frac = new Float32Array(H);
    for (let y = 0; y < H; y++) {
      let r = 0, gap = 99, best = 0, n = 0;
      const o = y * W;
      for (let x = 0; x < W; x++) {
        if (fg[o + x]) {
          r = gap <= 3 ? r + gap + 1 : 1;
          gap = 0;
          n++;
          if (r > best) best = r;
        } else gap++;
      }
      run[y] = best;
      frac[y] = n / W;
    }
    return { run, frac };
  }

  // 1. Columns: the thin gaps between cards show up as narrow peaks of background
  //    in the rows that are mostly cards.
  function gutterPeaks({ W, fg }, rows) {
    const g = new Float32Array(W);
    for (const y of rows) for (let x = 0; x < W; x++) g[x] += 1 - fg[y * W + x];
    for (let x = 0; x < W; x++) g[x] /= rows.length;
    // Clear gaps: narrow stretches of columns that are much more background than the rest.
    const thr = Math.max(0.3, (median(Array.from(g)) + Math.max(...g)) / 2);
    const runs = [];
    let start = -1;
    for (let x = 0; x <= W; x++) {
      const on = x < W && g[x] >= thr;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        if (start > 0 && x < W && x - start <= W * 0.04) {
          let top = 0;
          for (let k = start; k < x; k++) top = Math.max(top, g[k]);
          runs.push({ x: (start + x - 1) / 2, top });
        }
        start = -1;
      }
    }
    // A card's own border lines can look like extra gaps right beside the real one:
    // of candidates close together, keep the one that is most background.
    const wide = [];
    for (const r of runs) {
      const last = wide[wide.length - 1];
      if (last && r.x - last.x < W * 0.03) { if (r.top > last.top) wide[wide.length - 1] = r; }
      else wide.push(r);
    }
    if (wide.length >= 3) return wide.map(r => r.x);
    // Otherwise faint gaps: narrow peaks that stand out from the columns around them.
    const win = Math.max(8, Math.round(W * 0.02));
    const cand = [];
    for (let x = 2; x < W - 2; x++) {
      if (g[x] < g[x - 1] || g[x] < g[x + 1] || g[x] < g[x - 2] || g[x] < g[x + 2]) continue;
      let sum = 0, cnt = 0;
      for (let k = Math.max(0, x - win); k <= Math.min(W - 1, x + win); k++) {
        if (Math.abs(k - x) > 3) { sum += g[k]; cnt++; }
      }
      if (cnt && g[x] - sum / cnt > 0.15) cand.push(x);
    }
    // Card borders make smaller peaks right next to each gap: keep only the strongest
    // peak nearby (a flat top counts as one peak, at its middle).
    const peaks = [];
    for (const x of cand) {
      let strongest = true;
      for (let k = Math.max(0, x - win); k <= Math.min(W - 1, x + win); k++) {
        if (g[k] > g[x] + 1e-6) { strongest = false; break; }
      }
      if (!strongest) continue;
      if (peaks.length && x - peaks[peaks.length - 1].end <= 3) peaks[peaks.length - 1].end = x;
      else peaks.push({ start: x, end: x });
    }
    return peaks.map(p => (p.start + p.end) / 2);
  }

  function columnGrid(A, peaks) {
    const diffs = [];
    for (let i = 1; i < peaks.length; i++) if (peaks[i] - peaks[i - 1] > A.W * 0.03) diffs.push(peaks[i] - peaks[i - 1]);
    if (diffs.length < 2) return null;
    // Rough spacing from the median gap, then a straight-line fit through every gap
    // position (gap k sits at phase + k * pitch), so the grid does not drift across the image.
    const m = median(diffs);
    const p0 = peaks[0];
    let sk = 0, sx = 0, skk = 0, skx = 0, n = 0;
    for (const x of peaks) {
      const k = Math.round((x - p0) / m);
      if (Math.abs(x - (p0 + k * m)) > m * 0.15) continue;   // not on the grid
      sk += k; sx += x; skk += k * k; skx += k * x; n++;
    }
    const den = n * skk - sk * sk;
    if (n < 3 || !den) return null;
    const pitch = (n * skx - sk * sx) / den;
    let phase = (sx - pitch * sk) / n;
    phase = ((phase % pitch) + pitch) % pitch;
    const gw = Math.max(1, Math.round(pitch * 0.015));
    const cols = [];
    const tol = pitch * 0.1;
    for (let k = Math.floor(-phase / pitch) - 1; ; k++) {
      const x0 = phase + k * pitch + gw, x1 = phase + (k + 1) * pitch - gw;
      if (x0 > A.W) break;
      if (x0 < -tol || x1 > A.W + tol) continue;
      cols.push({ x0: Math.max(0, x0), x1: Math.min(A.W, x1), gap: Math.round(phase + (k + 1) * pitch) });
    }
    return { pitch, cols };
  }

  // 2. Rows of cards: some column is solid, and wherever two neighbouring columns are solid,
  //    a thin line of a different colour separates them. A heading or title bar runs
  //    straight across the gaps, so it is not a card row.
  // Returns a score from 0 to 1, or -1 when only single columns are solid (nothing to compare).
  // solidOut receives which columns are solid on this row.
  function isCardRow({ W, fg, d }, grid, y, solidOut) {
    const o = y * W;
    const solid = grid.cols.map(c => {
      let n = 0;
      const a = Math.round(c.x0 + (c.x1 - c.x0) * 0.05), b = Math.round(c.x1 - (c.x1 - c.x0) * 0.05);
      for (let x = a; x < b; x++) n += fg[o + x];
      return n / Math.max(1, b - a) >= 0.7;
    });
    solid.forEach((v, k) => { solidOut[k][y] = v ? 1 : 0; });
    if (!solid.some(Boolean)) return 0;
    let pairs = 0, open = 0;
    for (let k = 0; k + 1 < grid.cols.length; k++) {
      if (!solid[k] || !solid[k + 1]) continue;
      pairs++;
      const x = grid.cols[k].gap;
      if (x - 7 < 0 || x + 7 >= W) continue;
      const L = (o + x - 6) * 4, R = (o + x + 6) * 4;
      for (let dx = -2; dx <= 2; dx++) {
        const c = (o + x + dx) * 4;
        const dl = Math.abs(d[c] - d[L]) + Math.abs(d[c + 1] - d[L + 1]) + Math.abs(d[c + 2] - d[L + 2]);
        const dr = Math.abs(d[c] - d[R]) + Math.abs(d[c + 1] - d[R + 1]) + Math.abs(d[c + 2] - d[R + 2]);
        if (Math.min(dl, dr) > 45) { open++; break; }
      }
    }
    return pairs === 0 ? -1 : open / pairs;
  }

  function findBlocks(A, grid) {
    const bridge = Math.max(3, Math.round(grid.pitch * 0.15));
    const score = new Float32Array(A.H);
    const solid = grid.cols.map(() => new Uint8Array(A.H));
    for (let y = 0; y < A.H; y++) score[y] = isCardRow(A, grid, y, solid);
    // A row with a single card has no gap to check. It counts when that column stays solid
    // for at least a card's width going down (cards are tall; heading decorations are not).
    const tall = grid.cols.map(() => new Uint8Array(A.H));
    const minTall = grid.pitch * 0.9;
    // Rows already ruled out (solid neighbours without a gap: a bar or heading) break the stretch.
    const ok = y => !(score[y] >= 0 && score[y] < 0.5);
    solid.forEach((col, k) => {
      let y = 0;
      while (y < A.H) {
        if (!col[y] || !ok(y)) { y++; continue; }
        let end = y;
        while (end + 1 < A.H && col[end + 1] && ok(end + 1)) end++;
        if (end - y + 1 >= minTall) for (let r = y; r <= end; r++) tall[k][r] = 1;
        y = end + 1;
      }
    });
    const card = new Uint8Array(A.H);
    for (let y = 0; y < A.H; y++) {
      if (score[y] >= 0.5) card[y] = 1;
      else if (score[y] < 0) card[y] = tall.some(t => t[y]) ? 1 : 0;
      if (score[y] < 0) score[y] = card[y] ? 0.75 : 0;
    }
    const blocks = [];
    let y = 0;
    while (y < A.H) {
      if (!card[y]) { y++; continue; }
      let end = y, gapRows = 0, k = y;
      while (k < A.H) {
        if (card[k]) { end = k; gapRows = 0; } else if (++gapRows > bridge) break;
        k++;
      }
      blocks.push({ y0: y, y1: end });
      y = end + 1;
    }
    for (const b of blocks) b.h = b.y1 - b.y0 + 1;
    return { blocks: blocks.filter(b => b.h >= grid.pitch * 0.6), score };
  }

  // A block taller than its whole rows of cards also holds part of a heading: slide a
  // window of the exact height to where the rows look most like cards.
  function snapBlock(b, rows, ch, score) {
    const want = Math.round(rows * ch);
    const extra = b.h - want;
    if (extra <= 2) return;
    let best = 0, bestSum = -1;
    for (let t = 0; t <= extra; t++) {
      let sum = 0;
      for (let y = b.y0 + t; y < b.y0 + t + want; y++) sum += score[y];
      if (sum > bestSum) { bestSum = sum; best = t; }
    }
    b.y0 += best;
    b.h = want;
    b.y1 = b.y0 + want - 1;
  }

  // Shrinks a cell to its card when the grid cell also holds some background around it.
  function tighten({ W, fg }, x0, y0, x1, y1) {
    x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
    const rowFill = y => { let n = 0; for (let x = x0; x < x1; x++) n += fg[y * W + x]; return n / Math.max(1, x1 - x0); };
    const colFill = x => { let n = 0; for (let y = y0; y < y1; y++) n += fg[y * W + x]; return n / Math.max(1, y1 - y0); };
    const maxY = Math.round((y1 - y0) * 0.15), maxX = Math.round((x1 - x0) * 0.15);
    for (let k = 0; k < maxY && rowFill(y0) < 0.5; k++) y0++;
    for (let k = 0; k < maxY && rowFill(y1 - 1) < 0.5; k++) y1--;
    for (let k = 0; k < maxX && colFill(x0) < 0.5; k++) x0++;
    for (let k = 0; k < maxX && colFill(x1 - 1) < 0.5; k++) x1--;
    return { x0, y0, x1, y1 };
  }

  function detect(img) {
    const A = analyse(img);
    const { run, frac } = rowStats(A);
    // Rows that are mostly covered (full rows of cards) show the column gaps best.
    let maxFrac = 0;
    for (let y = 0; y < A.H; y++) if (frac[y] > maxFrac) maxFrac = frac[y];
    let rows = [];
    for (let y = 0; y < A.H; y++) if (frac[y] >= maxFrac * 0.6 && run[y] >= A.W * 0.05) rows.push(y);
    if (rows.length < 20) { rows = []; for (let y = 0; y < A.H; y++) if (run[y] >= A.W * 0.05) rows.push(y); }
    if (!rows.length) return { groups: [] };
    const peaks = gutterPeaks(A, rows);
    const grid = columnGrid(A, peaks);
    if (!grid) return { groups: [], debug: { peaks } };
    const { blocks, score } = findBlocks(A, grid);
    if (!blocks.length) return { groups: [], debug: { peaks, grid } };
    const pitch = grid.pitch;

    // 3. How many rows each block has: pick the card shape that fits every block best.
    let bestR = 1.43, bestErr = Infinity;
    for (let r = 1.25; r <= 1.65; r += 0.005) {
      let err = 0;
      for (const b of blocks) {
        const q = b.h / (pitch * r);
        err += q < 0.6 ? 1 : Math.abs(q - Math.round(q));
      }
      err += Math.abs(r - 1.43) * 0.01;   // on a tie, prefer the usual card shape
      if (err < bestErr) { bestErr = err; bestR = r; }
    }

    const groups = [];
    for (const b of blocks) {
      const q = b.h / (pitch * bestR);
      if (q < 0.6) continue;
      const nRows = Math.max(1, Math.round(q));
      snapBlock(b, nRows, pitch * bestR, score);
      const rh = b.h / nRows;
      const cells = [];
      for (let r = 0; r < nRows; r++) {
        const y0 = b.y0 + r * rh, y1 = y0 + rh;
        for (const { x0, x1 } of grid.cols) {
          // Keep cells that are mostly foreground (a card), not empty background.
          let n = 0, t = 0;
          const ix0 = Math.round(x0 + (x1 - x0) * 0.1), ix1 = Math.round(x1 - (x1 - x0) * 0.1);
          const iy0 = Math.round(y0 + rh * 0.1), iy1 = Math.round(y1 - rh * 0.1);
          for (let y = iy0; y < iy1; y += 2) for (let x = ix0; x < ix1; x += 2) { n += A.fg[y * A.W + x]; t++; }
          if (t && n / t >= 0.6) {
            const c = tighten(A, x0, y0, x1, y1);
            cells.push({ x: c.x0 / A.s, y: c.y0 / A.s, w: (c.x1 - c.x0) / A.s, h: (c.y1 - c.y0) / A.s });
          }
        }
      }
      if (cells.length) groups.push({ cells });
    }
    return { groups, pitch: pitch / A.s, ratio: bestR };
  }

  return { detect };
})();
