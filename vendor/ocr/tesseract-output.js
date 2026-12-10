// Convert Tesseract.js v6's opt-in block hierarchy into the scene-text word-box schema.
(function (root) {
  function flattenTesseractWords(data) {
    if (!data || typeof data !== 'object') return [];
    const source = [];
    if (Array.isArray(data.words) && data.words.length) source.push(...data.words);
    else if (Array.isArray(data.blocks)) {
      for (const block of data.blocks) {
        for (const paragraph of (block && block.paragraphs) || []) {
          for (const line of (paragraph && paragraph.lines) || []) {
            for (const word of (line && line.words) || []) source.push(word);
          }
        }
      }
    }
    const out = [];
    for (const word of source) {
      const t = String((word && word.text) || '').trim(), b = word && word.bbox;
      if (!t || !b) continue;
      const x0 = Number(b.x0), y0 = Number(b.y0), x1 = Number(b.x1), y1 = Number(b.y1);
      if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) continue;
      const confidence = Number(word.confidence ?? word.conf ?? 0);
      out.push({ t, c: Number.isFinite(confidence) ? confidence : 0, x0, y0, x1, y1 });
    }
    return out;
  }
  const api = { flattenTesseractWords };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TesseractOutput = api;
})(typeof self !== 'undefined' ? self : globalThis);
