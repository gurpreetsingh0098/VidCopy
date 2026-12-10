// VidPre: image preprocessing for OCR. Pure Canvas 2D + typed arrays.
(function (root) {
  function scaleTo(src, scale, makeCanvas) {
    const w = Math.max(1, Math.round(src.width * scale)), h = Math.max(1, Math.round(src.height * scale));
    if (w === src.width && h === src.height) return src;
    const c = makeCanvas(w, h), ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, h);
    return c;
  }
  function toGray(data, n) {
    const g = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    return g;
  }
  function boxMean(g, w, h, r) {
    const W = w + 1, I = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) { row += g[y * w + x]; I[(y + 1) * W + x + 1] = I[y * W + x + 1] + row; }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        out[y * w + x] = (I[y1 * W + x1] - I[y0 * W + x1] - I[y1 * W + x0] + I[y0 * W + x0]) / ((x1 - x0) * (y1 - y0));
      }
    }
    return out;
  }
  function background(g, w, h, radius) {
    const f = Math.max(1, Math.floor(radius / 4));
    const sw = Math.ceil(w / f), sh = Math.ceil(h / f), s = new Float32Array(sw * sh);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      let sum = 0, c = 0;
      for (let dy = 0; dy < f && y * f + dy < h; dy++) for (let dx = 0; dx < f && x * f + dx < w; dx++) { sum += g[(y * f + dy) * w + x * f + dx]; c++; }
      s[y * sw + x] = sum / c;
    }
    const r = Math.max(1, Math.round(radius / f));
    let b = boxMean(s, sw, sh, r); b = boxMean(b, sw, sh, r);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) / f - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) / f - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
        out[y * w + x] = (b[y0 * sw + x0] * (1 - tx) + b[y0 * sw + x1] * tx) * (1 - ty) + (b[y1 * sw + x0] * (1 - tx) + b[y1 * sw + x1] * tx) * ty;
      }
    }
    return out;
  }
  function grayToCanvas(px, w, h, makeCanvas) {
    const c = makeCanvas(w, h), ctx = c.getContext('2d'), img = ctx.createImageData(w, h), d = img.data;
    for (let i = 0, j = 0; i < w * h; i++, j += 4) { const v = px[i]; d[j] = d[j + 1] = d[j + 2] = v; d[j + 3] = 255; }
    ctx.putImageData(img, 0, 0);
    return c;
  }
  function process(src, opts, makeCanvas) {
    const o = Object.assign({ scale: 1, mode: 'raw', radius: 30, gain: 2.2 }, opts);
    const c = scaleTo(src, o.scale, makeCanvas);
    if (o.mode === 'raw') return c;
    const w = c.width, h = c.height, n = w * h;
    const data = c.getContext('2d').getImageData(0, 0, w, h).data;
    const g = toGray(data, n), out = new Uint8ClampedArray(n);
    if (o.mode === 'gray') { for (let i = 0; i < n; i++) out[i] = g[i]; return grayToCanvas(out, w, h, makeCanvas); }
    if (o.mode === 'invert') { for (let i = 0; i < n; i++) out[i] = 255 - g[i]; return grayToCanvas(out, w, h, makeCanvas); }
    if (o.mode === 'light' || o.mode === 'dark') {
      const bgp = background(g, w, h, Math.round(o.radius * o.scale)), sgn = o.mode === 'light' ? 1 : -1;
      for (let i = 0; i < n; i++) out[i] = 255 - Math.min(255, Math.max(0, sgn * (g[i] - bgp[i])) * o.gain);
      return grayToCanvas(out, w, h, makeCanvas);
    }
    if (root.VC_RUST && typeof root.VC_RUST.localContrastRgba === 'function') {
      try {
        const normalized = root.VC_RUST.localContrastRgba(new Uint8Array(data), w, h, Math.round(o.radius * o.scale), o.gain);
        if (normalized && normalized.length === n) return grayToCanvas(normalized, w, h, makeCanvas);
      } catch (err) { console.warn('[VidCopy] Rust local-contrast fallback:', err && err.message || err); }
    }
    const bg = background(g, w, h, Math.round(o.radius * o.scale));
    for (let i = 0; i < n; i++) out[i] = 255 - Math.min(255, Math.abs(g[i] - bg[i]) * o.gain);
    return grayToCanvas(out, w, h, makeCanvas);
  }
  const api = { process, scaleTo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VidPre = api;
})(typeof self !== 'undefined' ? self : globalThis);
