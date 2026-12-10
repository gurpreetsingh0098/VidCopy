// OcrMerge: combine word lists from several OCR passes and rebuild reading-order lines.
(function (root) {
  const area = (b) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
  const inter = (a, b) => {
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    return w > 0 && h > 0 ? w * h : 0;
  };

  // words: [{t, c, x0,y0,x1,y1}]  (all passes concatenated, same coordinate space)
  function dedupe(words, opts) {
    const o = Object.assign({ minConf: 50, shortConf: 70, symbolConf: 75, overlap: 0.5 }, opts);
    const ok = (w) => {
      const alnum = (w.t.match(/[A-Za-z0-9\u00C0-\uFFFF]/g) || []).length;
      if (!alnum) return w.c >= o.symbolConf && w.t.length <= 3;
      if (w.t === 'I' || w.t === 'a' || w.t === 'A') return w.c >= 55;
      if (alnum <= 2) return w.c >= Math.max(o.minConf, o.shortConf);
      return w.c >= o.minConf;
    };
    const cand = words.filter(ok).sort((a, b) => b.c - a.c), kept = [];
    for (const w of cand) {
      let dup = false;
      for (const k of kept) { if (inter(k, w) / Math.min(area(k), area(w)) > o.overlap) { dup = true; break; } }
      if (!dup) kept.push(w);
    }
    return kept;
  }

  // Preserve Paddle detector-region identity to keep thumbnail captions and distinct labels isolated.
  function toLines(words, gapFactor) {
    const gf = Number.isFinite(gapFactor) ? gapFactor : 2;
    const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] || 0; };
    const regionGroups = new Map();
    const geometric = [];
    for (const w of words) {
      const regionId = w && Number.isFinite(w.regionBox) ? w.regionBox : (w && w.src === 'P' && Number.isFinite(w.box) ? w.box : null);
      if (regionId !== null) {
        const key = `p:${regionId}`;
        if (!regionGroups.has(key)) regionGroups.set(key, []);
        regionGroups.get(key).push(w);
      } else geometric.push(w);
    }
    const lines = [];
    for (const group of regionGroups.values()) {
      const sorted = group.slice().sort((a, b) => a.x0 - b.x0);
      if (!sorted.length) continue;
      lines.push({ cy: median(sorted.map((w) => (w.y0 + w.y1) / 2)), x: sorted[0].x0, words: sorted });
    }
    const ws = geometric.map((w) => Object.assign({ cy: (w.y0 + w.y1) / 2 }, w)).sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
    const bands = [];
    const refresh = (L) => {
      L.y0 = median(L.words.map((m) => m.y0));
      L.y1 = median(L.words.map((m) => m.y1));
      L.cy = (L.y0 + L.y1) / 2;
      L.h = Math.max(1, L.y1 - L.y0);
    };
    for (const w of ws) {
      const wh = Math.max(1, w.y1 - w.y0);
      let best = null, bestScore = 0;
      for (let i = bands.length - 1; i >= 0 && i >= bands.length - 60; i--) {
        const L = bands[i], ov = Math.min(L.y1, w.y1) - Math.max(L.y0, w.y0);
        if (ov < 0.5 * Math.min(L.h, wh)) continue;
        const score = ov / Math.max(L.h, wh);
        if (score > bestScore) { bestScore = score; best = L; }
      }
      if (best) { best.words.push(w); refresh(best); }
      else { const L = { words: [w] }; refresh(L); bands.push(L); }
    }
    for (const L of bands) {
      const sorted = L.words.sort((a, b) => a.x0 - b.x0);
      let cur = [sorted[0]], right = sorted[0].x1;
      for (let i = 1; i < sorted.length; i++) {
        const w = sorted[i];
        if (w.x0 - right > gf * L.h) { lines.push({ cy: L.cy, x: cur[0].x0, words: cur }); cur = []; }
        cur.push(w); right = Math.max(right, w.x1);
      }
      if (cur.length) lines.push({ cy: L.cy, x: cur[0].x0, words: cur });
    }
    lines.sort((a, b) => a.cy - b.cy || a.x - b.x);
    return lines.map((L) => L.words.map(({ t, c, x0, y0, x1, y1 }) => ({ t, c, x0, y0, x1, y1 })));
  }

  const NON_LATIN = /[^\u0020-\u007E\u00A0-\u024F\u2010-\u2027\u2030-\u203A\u20AC]/;
  const alnumCount = (t) => (t.match(/[A-Za-z0-9\u00C0-\u024F]/g) || []).length;
  function dropIcons(words) {
    const keep = [], digits = [], regions = new Map();
    for (const w of words) if (w.src === 'P' && Number.isFinite(w.box)) {
      const key = `P:${w.box}`;
      if (!regions.has(key)) regions.set(key, []);
      regions.get(key).push(w);
    }
    const regionContext = new Map();
    for (const [key, group] of regions) {
      const text = group.map((w) => w.t).join('');
      const hasSeparator = /[_-]/.test(text);
      const hasMixedAlphaNumeric = group.some((w) => /[A-Za-z].*\d|\d.*[A-Za-z]/.test(w.t));
      const hasFilenameContext = hasSeparator || hasMixedAlphaNumeric || (group.length >= 3 && text.length >= 12);
      regionContext.set(key, { hasFilenameContext, hasAlpha: group.some((w) => /[A-Za-z]/.test(w.t)), groupSize: group.length });
    }
    for (const w of words) {
      const t = w.t, n = alnumCount(t);
      const ctx = w.src === 'P' && Number.isFinite(w.box) ? regionContext.get(`P:${w.box}`) : null;
      const filenameContext = !!(ctx && ctx.hasFilenameContext);
      if (NON_LATIN.test(t)) {
        const unicodeLetters = (t.match(/[\p{L}\p{N}]/gu) || []).length;
        if (w.src === 'T' && unicodeLetters >= 2 && w.c >= 55) { keep.push(w); continue; }
        continue;
      }
      if (n === 0) { if (/^[_-]+$/.test(t) && filenameContext) keep.push(w); continue; }
      const lone = w.src === 'P' && w.boxN === 1;
      if (lone) {
        if (n === 1 && /^\d$/.test(t.replace(/[^0-9A-Za-z]/g, ''))) { digits.push(w); continue; }
        if (n === 1 && !filenameContext) continue;
        if (n === 2 && /^\d+$/.test(t.replace(/[^0-9A-Za-z]/g, ''))) { digits.push(w); continue; }
        if (n === 2 && w.c < 90 && !filenameContext) continue;
      } else if (w.src === 'T' && n === 1 && /^[A-Za-z]$/.test(t) && t !== 'I' && t !== 'a' && t !== 'A') continue;
      keep.push(w);
    }
    for (const w of digits) {
      const h = Math.max(1, w.y1 - w.y0), tol = Math.max(3, 0.4 * h);
      const col = (f) => digits.filter((o) => Math.abs(f(o) - f(w)) <= tol && Math.abs((o.y0 + o.y1) / 2 - (w.y0 + w.y1) / 2) > 0.5 * h);
      if (col((o) => o.x0).length >= 2 || col((o) => o.x1).length >= 2) keep.push(w);
    }
    return keep;
  }

  function dropLeadingGlyphs(lines) {
    return lines.map((ws) => {
      let out = ws.filter((w) => !(w.t === '@'));
      if (out.length >= 2) {
        const a = out[0], b = out[1], h = Math.max(1, a.y1 - a.y0);
        const bare = a.t.replace(/[^A-Za-z0-9]/g, '');
        const joined = out.map((w) => w.t).join('');
        const totalChars = out.reduce((n, w) => n + w.t.length, 0);
        const filenameLike = /[_-]/.test(joined) || /[A-Za-z]{2,}\d|\d[A-Za-z]{2,}/.test(joined) || totalChars >= 15;
        if (!filenameLike && a.t === bare && bare.length === 1 && /[A-Za-z]/.test(bare) && !'IaA'.includes(bare) &&
            (b.t.match(/[A-Za-z]/g) || []).length >= 2 && b.x0 - a.x1 <= 2 * h) out = out.slice(1);
      }
      if (out.length) {
        const h = Math.max(1, ...out.map((w) => w.y1 - w.y0)), runs = [[out[0]]];
        for (let i = 1; i < out.length; i++) (out[i].x0 - out[i - 1].x1 > h ? runs.push([out[i]]) : runs[runs.length - 1].push(out[i]));
        out = [].concat(...runs.filter((r) => !(r.every((w) => /^[+\-\u2013\u2014\u00d7*=<>|~^\\/#&%$!?]+$/.test(w.t)) && r.map((w) => w.t).join('').length <= 3)));
      }
      return out;
    }).filter((ws) => ws.length);
  }

  const medianOf = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const pct = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };
  const spread = (a) => Math.max(...a) - Math.min(...a);
  function toBlocks(lines) {
    const M = lines.map((ws) => {
      const x0 = Math.min(...ws.map((w) => w.x0)), x1 = Math.max(...ws.map((w) => w.x1));
      return { ws, h: Math.max(1, pct(ws.map((w) => w.y1 - w.y0), 0.75)), x0, x1, c: (x0 + x1) / 2, cy: medianOf(ws.map((w) => (w.y0 + w.y1) / 2)) };
    }).sort((a, b) => a.cy - b.cy || a.x0 - b.x0);
    const blocks = [];
    for (const L of M) {
      let best = null, bestPitch = Infinity;
      for (const B of blocks) {
        const P = B.items[B.items.length - 1], pitch = L.cy - P.cy, hmax = Math.max(L.h, P.h);
        if (pitch < 0.5 * hmax || pitch > 2.2 * hmax) continue;
        const ratio = L.h / P.h; if (ratio < 0.7 || ratio > 1.43) continue;
        const tol = Math.max(2.5, 0.3 * Math.min(L.h, P.h)) * 2;
        const aligned = Math.abs(L.x0 - P.x0) <= tol || Math.abs(L.x1 - P.x1) <= tol || Math.abs(L.c - P.c) <= tol;
        const overlap = Math.min(L.x1, P.x1) - Math.max(L.x0, P.x0), minW = Math.min(L.x1 - L.x0, P.x1 - P.x0);
        const indented = overlap >= 0.5 * minW && Math.abs(L.x0 - P.x0) <= 4 * hmax;
        if (!(aligned || indented)) continue;
        if (pitch < bestPitch) { bestPitch = pitch; best = B; }
      }
      if (best) best.items.push(L); else blocks.push({ items: [L] });
    }
    for (const B of blocks) {
      const it = B.items, n = it.length; B.align = 'none';
      if (n < 2) continue;
      const tol = Math.max(2.5, 0.3 * medianOf(it.map((i) => i.h)));
      const x0s = it.map((i) => i.x0), x1s = it.map((i) => i.x1), cs = it.map((i) => i.c);
      const Lft = spread(x0s) <= tol, Rgt = spread(x1s) <= tol, Ctr = spread(cs) <= tol;
      const RgtButLast = n >= 3 && spread(x1s.slice(0, -1)) <= tol;
      if (Lft && Rgt) B.align = n >= 3 ? 'justify' : 'left';
      else if (Lft && RgtButLast) B.align = 'justify';
      else if (Lft) B.align = 'left';
      else if (Rgt) B.align = 'right';
      else if (Ctr) B.align = 'center';
      const target = B.align === 'right' ? medianOf(x1s) : B.align === 'center' ? medianOf(cs) : medianOf(x0s);
      if (B.align !== 'none') for (const l of it) {
        const dx = B.align === 'right' ? target - l.x1 : B.align === 'center' ? target - l.c : target - l.x0;
        for (const w of l.ws) { w.x0 += dx; w.x1 += dx; }
      }
    }
    blocks.sort((a, b) => a.items[0].cy - b.items[0].cy || a.items[0].x0 - b.items[0].x0);
    const out = [], meta = [];
    for (const B of blocks) { meta.push({ align: B.align, from: out.length, to: out.length + B.items.length }); for (const l of B.items) out.push(l.ws); }
    return { lines: out, blocks: meta };
  }

  const api = { dedupe, toLines, dropIcons, dropLeadingGlyphs, toBlocks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.OcrMerge = api;
})(typeof self !== 'undefined' ? self : globalThis);
