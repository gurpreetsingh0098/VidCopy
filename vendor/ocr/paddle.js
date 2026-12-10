// VidPaddle: scene-text OCR (DB text detector + CRNN recognizer, PP-OCRv4 ONNX models).
// Runtime-agnostic: model execution and canvas creation are injected via `deps`, so the same code
// runs in the extension's offscreen page (onnxruntime-web) and in Node for tests.
(function (root) {
  const DEFAULTS = {
    detMaxSide: 1920, detThresh: 0.3, boxScore: 0.5, unclip: 3.0, minSide: 4,
    recHeight: 48, recMaxWidth: 1600, smallUp: 30, smallCropDualRead: false,
    tinyGlyphHeight: 14, sharpen: 0.12, snap: true, concurrency: 1,
    skipSmall: true, splitLong: true, spaceThr: 0.15, wordSplit: false,
    gapFactor: 0.18, recCrop: 'grown', recPadY: 0.3, recPadX: 0.45,
    glyphScale: 1.85, detNorm: 'unit', recNorm: 'unit', bgr: true
  };

  function toTensor(data, w, h, norm, bgr) {
    if (root.VC_RUST && typeof root.VC_RUST.rgbaToTensor === 'function') {
      try {
        const code = norm === 'imagenet' ? 1 : norm === 'half' ? 2 : 0;
        const fast = root.VC_RUST.rgbaToTensor(new Uint8Array(data), w, h, code, !!bgr);
        if (fast && fast.length === w * h * 3) return fast;
      } catch (err) { console.warn('[VidCopy] Rust tensor fallback:', err && err.message || err); }
    }
    const n = w * h, out = new Float32Array(3 * n);
    const mean = norm === 'imagenet' ? [0.485, 0.456, 0.406] : norm === 'half' ? [0.5, 0.5, 0.5] : [0, 0, 0];
    const std = norm === 'imagenet' ? [0.229, 0.224, 0.225] : norm === 'half' ? [0.5, 0.5, 0.5] : [1, 1, 1];
    const order = bgr ? [2, 1, 0] : [0, 1, 2];
    for (let c = 0; c < 3; c++) {
      const src = order[c], m = mean[c], s = std[c], base = c * n;
      for (let i = 0, j = src; i < n; i++, j += 4) out[base + i] = (data[j] / 255 - m) / s;
    }
    return out;
  }

  function components(prob, w, h, thresh) {
    if (root.VC_RUST && typeof root.VC_RUST.connectedComponents === 'function') {
      try {
        const flat = root.VC_RUST.connectedComponents(new Float32Array(prob), w, h, thresh);
        if (flat && flat.length % 6 === 0) {
          const boxes = [];
          for (let i = 0; i < flat.length; i += 6) boxes.push({ x0: flat[i], y0: flat[i + 1], x1: flat[i + 2], y1: flat[i + 3], area: flat[i + 4], score: flat[i + 5] });
          return boxes;
        }
      } catch (err) { console.warn('[VidCopy] Rust component fallback:', err && err.message || err); }
    }
    const seen = new Uint8Array(w * h), stack = new Int32Array(w * h), boxes = [];
    for (let s = 0; s < w * h; s++) {
      if (seen[s] || prob[s] <= thresh) continue;
      let sp = 0, x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0, sum = 0;
      stack[sp++] = s; seen[s] = 1;
      while (sp) {
        const p = stack[--sp], x = p % w, y = (p / w) | 0;
        area++; sum += prob[p];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (!seen[q] && prob[q] > thresh) { seen[q] = 1; stack[sp++] = q; }
        }
      }
      boxes.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, area, score: sum / area });
    }
    return boxes;
  }

  async function detect(src, deps, o) {
    const sw = src.width, sh = src.height;
    const r = Math.min(1, o.detMaxSide / Math.max(sw, sh));
    const W = Math.max(32, Math.ceil((sw * r) / 32) * 32), H = Math.max(32, Math.ceil((sh * r) / 32) * 32);
    const c = deps.makeCanvas(W, H), ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;
    const out = await deps.runDet(toTensor(px, W, H, o.detNorm, o.bgr), [1, 3, H, W]);
    const prob = out.data, oh = out.dims[2], ow = out.dims[3];
    const rx = sw / ow, ry = sh / oh;
    const boxes = [];
    for (const b of components(prob, ow, oh, o.detThresh)) {
      const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
      if (Math.min(bw, bh) < o.minSide || b.score < o.boxScore) continue;
      const d = (bw * bh * o.unclip) / (2 * (bw + bh));
      boxes.push({
        score0: b.score, tw0: (b.x1 - b.x0) * rx, th0: (b.y1 - b.y0) * ry,
        x0: Math.max(0, (b.x0 - d) * rx), x1: Math.min(sw, (b.x1 + d) * rx),
        y0: Math.max(0, (b.y0 - d) * ry), y1: Math.min(sh, (b.y1 + d) * ry),
        ty0: b.y0 * ry, ty1: b.y1 * ry, score: b.score
      });
    }
    return boxes;
  }

  function decode(out, dict, spaceThr) {
    const T = out.dims[1], C = out.dims[2], d = out.data, SP = C - 1;
    const chars = []; let prev = 0;
    for (let t = 0; t < T; t++) {
      let best = 0, bp = -1;
      for (let k = 0, base = t * C; k < C; k++) if (d[base + k] > bp) { bp = d[base + k]; best = k; }
      if (best !== 0 && best !== prev) chars.push({ ch: dict[best - 1] === undefined ? '' : dict[best - 1], t, p: bp });
      else if (spaceThr && best === 0 && chars.length && !/\s/.test(chars[chars.length - 1].ch)) {
        const ps = d[t * C + SP];
        if (ps > spaceThr) chars.push({ ch: ' ', t, p: ps });
      }
      prev = best;
    }
    return { chars, T };
  }

  function splitWords(src, box, o) {
    const cy = (box.ty0 + box.ty1) / 2, bandH = (box.ty1 - box.ty0) * o.glyphScale;
    const y0 = Math.max(0, Math.floor(cy - bandH / 2)), y1 = Math.min(src.height, Math.ceil(cy + bandH / 2));
    const x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(src.width, Math.ceil(box.x1));
    const w = x1 - x0, h = y1 - y0;
    if (w < 12 || h < 5) return null;
    const d = src.getContext('2d').getImageData(x0, y0, w, h).data, n = w * h, g = new Uint8Array(n), hist = new Float64Array(256);
    for (let i = 0, j = 0; i < n; i++, j += 4) { const v = (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) | 0; g[i] = v; hist[v]++; }
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
    let wB = 0, sB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; thr = t; } }
    let dark = 0; for (let t = 0; t <= thr; t++) dark += hist[t];
    const textIsDark = dark < n / 2;
    const col = new Uint16Array(w);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = g[y * w + x]; if (textIsDark ? v <= thr : v > thr) col[x]++; }
    const minInk = Math.max(1, Math.round(0.08 * h)), minGap = Math.max(2, Math.round(o.gapFactor * bandH));
    const chunks = []; let start = -1, last = -1;
    for (let x = 0; x < w; x++) {
      if (col[x] >= minInk) { if (start < 0) start = x; else if (x - last - 1 >= minGap) { chunks.push({ x0: x0 + start, x1: x0 + last + 1 }); start = x; } last = x; }
    }
    if (start >= 0) chunks.push({ x0: x0 + start, x1: x0 + last + 1 });
    return chunks.length ? chunks : null;
  }

  function inkProfile(src, box, o) {
    const cy = (box.ty0 + box.ty1) / 2, bandH = (box.ty1 - box.ty0) * o.glyphScale;
    const y0 = Math.max(0, Math.floor(cy - 0.6 * bandH)), y1 = Math.min(src.height, Math.ceil(cy + 0.6 * bandH));
    const x0 = Math.max(0, Math.floor(box.x0)), x1 = Math.min(src.width, Math.ceil(box.x1));
    const w = x1 - x0, h = y1 - y0;
    if (w < 8 || h < 4) return null;
    const d = src.getContext('2d').getImageData(x0, y0, w, h).data, n = w * h, g = new Uint8Array(n), hist = new Float64Array(256);
    for (let i = 0, j = 0; i < n; i++, j += 4) { const v = (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) | 0; g[i] = v; hist[v]++; }
    let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
    let wB = 0, sB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = n - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best) { best = v; thr = t; } }
    let dark = 0; for (let t = 0; t <= thr; t++) dark += hist[t];
    const textIsDark = dark < n / 2, col = new Uint16Array(w);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = g[y * w + x]; if (textIsDark ? v <= thr : v > thr) col[x]++; }
    const minInk = Math.max(1, Math.round(0.08 * h));
    let inked = 0; for (let x = 0; x < w; x++) if (col[x] >= minInk) inked++;
    const rowThr = Math.max(1, Math.round(0.02 * w)); let iy0 = -1, iy1 = -1;
    for (let y = 0; y < h; y++) { let c = 0; for (let x = 0; x < w; x++) { const v = g[y * w + x]; if (textIsDark ? v <= thr : v > thr) c++; } if (c >= rowThr) { if (iy0 < 0) iy0 = y; iy1 = y; } }
    const inkY = iy0 >= 0 && (iy1 - iy0 + 1) >= 0.4 * bandH ? { y0: y0 + iy0, y1: y0 + iy1 + 1 } : null;
    return { x0, w, minInk, col, bandH, inkY, reliable: inked / w < 0.8 && inked > 2, has: (x) => x >= x0 && x < x0 + w && col[x - x0] >= minInk };
  }

  function snapWords(ws, cx, adv, ink) {
    const n = ws.length, lo = ink.x0, hi = ink.x0 + ink.w, cuts = [];
    for (let i = 0; i < n - 1; i++) {
      const cL = cx(ws[i].last), cR = cx(ws[i + 1].first);
      const a = Math.max(lo, Math.floor(cL + 0.3 * adv)), b = Math.min(hi - 1, Math.ceil(cR - 0.3 * adv));
      let bestLen = 0, bestEnd = -1, run = 0;
      for (let x = a; x <= b; x++) { if (!ink.has(x)) { run++; if (run > bestLen) { bestLen = run; bestEnd = x; } } else run = 0; }
      cuts.push(bestLen > 0 ? bestEnd - (bestLen - 1) / 2 : (cL + cR) / 2);
    }
    const out = [];
    const outerL = Math.max(lo, cx(ws[0].first) - 0.75 * adv), outerR = Math.min(hi, cx(ws[n - 1].last) + 0.75 * adv);
    for (let i = 0; i < n; i++) {
      const s0 = i === 0 ? outerL : cuts[i - 1], e0 = i === n - 1 ? outerR : cuts[i];
      let xa = -1, xb = -1;
      for (let x = Math.ceil(s0); x < e0 && x < hi; x++) if (ink.has(x)) { if (xa < 0) xa = x; xb = x; }
      out.push(xa < 0 ? null : { x0: xa, x1: xb + 1 });
    }
    return out;
  }

  const o_gap = 0.5;
  function splitLongTokens(ws, cx, ink) {
    const out = [];
    for (const w of ws) {
      const n = w.t.length;
      if (n < 12 || !w.chars || w.chars.length !== n || /[0-9/\\?&=_@#%:.]/.test(w.t.replace(/[.,;!?]+$/, ''))) { out.push(w); continue; }
      const xa = cx(w.first), xb = cx(w.last), adv = (xb - xa) / (n - 1);
      if (!(adv > 1)) { out.push(w); continue; }
      const minGap = Math.max(3, o_gap * adv), gaps = [];
      let run = 0, runStart = 0;
      for (let x = Math.floor(xa); x <= Math.ceil(xb) + 1; x++) {
        if (!ink.has(x)) { if (!run) runStart = x; run++; }
        else { if (run >= minGap) gaps.push((runStart + x) / 2); run = 0; }
      }
      const cuts = [];
      for (const g of gaps) for (let i = 1; i < n - 1; i++) if (i >= 2 && i <= n - 2 && cx(w.chars[i - 1]) < g && g <= cx(w.chars[i]) && !cuts.includes(i)) cuts.push(i);
      cuts.sort((a, b) => a - b);
      if (!cuts.length) { out.push(w); continue; }
      let from = 0;
      for (const c of cuts.concat([n])) {
        const part = w.chars.slice(from, c);
        if (part.length) out.push({ t: part.map((q) => q.ch).join(''), ps: part.map((q) => q.p), first: part[0], last: part[part.length - 1], chars: part });
        from = c;
      }
    }
    return out;
  }

  async function recCropText(src, crop, deps, o) {
    const x0 = Math.max(0, crop.x0), y0 = Math.max(0, crop.y0), x1 = Math.min(src.width, crop.x1), y1 = Math.min(src.height, crop.y1);
    const cw = x1 - x0, ch = y1 - y0;
    if (cw < 3 || ch < 3) return null;
    const th = o.recHeight, tw = Math.max(16, Math.min(o.recMaxWidth, Math.round((th * cw) / ch)));
    const c = deps.makeCanvas(tw, th), ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    if (o.smallUp && ch < o.smallUp) {
      const factor = ch < 14 ? 3 : 2;
      const mw = Math.round(cw * factor), mh = Math.round(ch * factor), m = deps.makeCanvas(mw, mh), mctx = m.getContext('2d');
      mctx.imageSmoothingQuality = 'high';
      mctx.drawImage(src, x0, y0, cw, ch, 0, 0, mw, mh);
      ctx.drawImage(m, 0, 0, mw, mh, 0, 0, tw, th);
      if (o.sharpen) {
        const id = ctx.getImageData(0, 0, tw, th), d = id.data, o2 = new Uint8ClampedArray(d), a = o.sharpen;
        for (let y = 1; y < th - 1; y++) for (let x = 1; x < tw - 1; x++) for (let k = 0; k < 3; k++) {
          const i = (y * tw + x) * 4 + k;
          o2[i] = d[i] * (1 + 4 * a) - a * (d[i - 4] + d[i + 4] + d[i - tw * 4] + d[i + tw * 4]);
        }
        id.data.set(o2); ctx.putImageData(id, 0, 0);
      }
    } else ctx.drawImage(src, x0, y0, cw, ch, 0, 0, tw, th);
    const out = await deps.runRec(toTensor(ctx.getImageData(0, 0, tw, th).data, tw, th, o.recNorm, o.bgr), [1, 3, th, tw]);
    const { chars, T } = decode(out, deps.dict, o.spaceThr);
    return { chars, T, x0, cw };
  }

  function groupWords(chars) {
    const words = []; let cur = null;
    for (const ch of chars) {
      if (/\s/.test(ch.ch) || ch.ch === '') { if (cur) { words.push(cur); cur = null; } continue; }
      if (!cur) cur = { t: '', ps: [], first: ch, last: ch, chars: [] };
      cur.t += ch.ch; cur.ps.push(ch.p); cur.last = ch; cur.chars.push(ch);
    }
    if (cur) words.push(cur);
    return words;
  }

  async function recognizeBoxWith(src, box, deps, o, cropMode) {
    const bw = box.x1 - box.x0, bh = box.y1 - box.y0;
    if (bw < 4 || bh < 4 || bh > bw * 3) return [];
    const tcy = (box.ty0 + box.ty1) / 2, bandH = (box.ty1 - box.ty0) * o.glyphScale;
    const ty0 = tcy - bandH / 2, ty1 = tcy + bandH / 2;
    const glyphCrop = cropMode === 'glyph';
    const cropY0 = glyphCrop ? tcy - (0.5 + o.recPadY) * bandH : box.y0, cropY1 = glyphCrop ? tcy + (0.5 + o.recPadY) * bandH : box.y1;
    let regions = o.wordSplit ? splitWords(src, box, o) : null;
    const fromInk = !!(regions && regions.length);
    if (!fromInk) regions = [{ x0: box.x0, x1: box.x1 }];
    const padPx = glyphCrop ? o.recPadX * bandH : Math.max(0, (bw - (box.x1 - box.x0)) / 2) + 0.75 * bandH;
    const words = [];
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      const leftRoom = i > 0 ? (r.x0 - regions[i - 1].x1) / 2 : Infinity, rightRoom = i < regions.length - 1 ? (regions[i + 1].x0 - r.x1) / 2 : Infinity;
      const crop = { x0: r.x0 - Math.min(padPx, leftRoom), x1: r.x1 + Math.min(padPx, rightRoom), y0: cropY0, y1: cropY1 };
      const rec = await recCropText(src, crop, deps, o);
      if (!rec || !rec.chars.length) continue;
      const ws = groupWords(rec.chars);
      if (!ws.length) continue;
      if (fromInk && ws.length === 1) {
        words.push({ t: ws[0].t, c: (ws[0].ps.reduce((a, b) => a + b, 0) / ws[0].ps.length) * 100, x0: r.x0, x1: r.x1, y0: ty0, y1: ty1 });
        continue;
      }
      const cell = rec.cw / rec.T, cx = (ch) => rec.x0 + (ch.t + 0.5) * cell;
      const adv = rec.chars.length > 1 ? (cx(rec.chars[rec.chars.length - 1]) - cx(rec.chars[0])) / (rec.chars.length - 1) : cell * 2;
      const half = Math.max(cell, adv / 2);
      const ink = o.snap || o.splitLong ? inkProfile(src, box, o) : null;
      const ws2 = o.splitLong && ink && ink.reliable ? splitLongTokens(ws, cx, ink) : ws;
      const snapped = o.snap && ink && ink.reliable ? snapWords(ws2, cx, adv, ink) : null;
      ws2.forEach((w, k) => {
        const est = { x0: Math.max(r.x0, cx(w.first) - half), x1: Math.min(r.x1, cx(w.last) + half) };
        const sn = snapped && snapped[k];
        words.push({
          t: w.t, c: (w.ps.reduce((a, b) => a + b, 0) / w.ps.length) * 100,
          x0: sn ? sn.x0 : est.x0, x1: sn ? sn.x1 : est.x1,
          y0: ink && ink.reliable && ink.inkY ? ink.inkY.y0 : ty0, y1: ink && ink.reliable && ink.inkY ? ink.inkY.y1 : ty1
        });
      });
    }
    return words;
  }

  async function recognizeBox(src, box, deps, o) {
    const tiny = (box.ty1 - box.ty0) < (o.tinyGlyphHeight || 14);
    const useBoth = o.recCrop === 'both' || (o.smallCropDualRead && tiny);
    const modes = useBoth ? ['glyph', 'grown'] : [o.recCrop];
    let best = null, bestScore = -1;
    for (const m of modes) {
      const ws = await recognizeBoxWith(src, box, deps, o, m);
      if (!ws.length) continue;
      let chars = 0, sum = 0;
      for (const w of ws) { chars += w.t.length; sum += w.c * w.t.length; }
      const score = sum / Math.max(1, chars);
      if (score > bestScore) { bestScore = score; best = ws; }
    }
    return best || [];
  }

  async function run(src, deps, opts) {
    const o = Object.assign({}, DEFAULTS, opts);
    const boxes = await detect(src, deps, o);
    boxes.sort((a, b) => a.ty0 - b.ty0 || a.x0 - b.x0);
    const results = new Array(boxes.length);
    let next = 0, recognizerCalls = 0;
    const lane = async () => {
      for (;;) {
        const bi = next++;
        if (bi >= boxes.length) return;
        if (deps.yield) await deps.yield();
        if (o.abort && o.abort()) throw new Error('aborted');
        if (o.skipSmall) { const b = boxes[bi], asp = b.tw0 / b.th0; if (b.tw0 < 16 && asp >= 0.8 && asp < 3) { results[bi] = []; continue; } }
        recognizerCalls++;
        results[bi] = await recognizeBox(src, boxes[bi], deps, o);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, o.concurrency | 0) }, lane));
    const words = [];
    let recognizedRegions = 0;
    for (let bi = 0; bi < boxes.length; bi++) {
      const ws = results[bi] || [];
      if (ws.length) recognizedRegions++;
      for (const w of ws) words.push(Object.assign(w, { box: bi, boxN: ws.length, boxW: boxes[bi].x1 - boxes[bi].x0, boxH: boxes[bi].y1 - boxes[bi].y0 }));
    }
    Object.defineProperty(words, 'diagnostics', { value: {
      detectedRegions: boxes.length, recognizedRegions, skippedRegions: boxes.length - recognizedRegions, recognizerCalls
    }, enumerable: false, configurable: true });
    return words;
  }

  const api = { run, detect, recognizeBox, DEFAULTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VidPaddle = api;
})(typeof self !== 'undefined' ? self : globalThis);
