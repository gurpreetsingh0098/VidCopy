// VidPipeline: frame -> two OCR engines -> merged, line-grouped words.
(function (root) {
  const req = (name, file) => root[name] || (typeof require !== 'undefined' ? require(file) : null);
  const VidPre = req('VidPre', './preprocess.js');
  const OcrMerge = req('OcrMerge', './ocrmerge.js');
  const TESS_PASS = { mode: 'norm', radius: 60, gain: 2.2 };
  const SOLO_CONF = 65;

  function pickScale(width) { return width >= 3000 ? 1 : width >= 2200 ? 1.5 : 2; }

  async function tesseractWords(src, deps, recognizeOptions = {}) {
    const scale = pickScale(src.width);
    const canvas = VidPre.process(src, Object.assign({}, TESS_PASS, { scale }), deps.makeCanvas);
    const ws = await deps.recognize(canvas, recognizeOptions);
    return ws.map((w) => ({ t: w.t, c: w.c, x0: w.x0 / scale, y0: w.y0 / scale, x1: w.x1 / scale, y1: w.y1 / scale }));
  }

  function overlapFrac(a, b) {
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
  }

  function combine(tess, paddle, haveBoth) {
    const tessWithRegions = tess.map((w) => {
      let regionBox;
      if (haveBoth) {
        let best = null, bestOverlap = 0;
        for (const q of paddle) {
          const f = overlapFrac(w, q);
          if (f > bestOverlap) { bestOverlap = f; best = q; }
        }
        if (best && bestOverlap > 0.3 && Number.isFinite(best.box)) regionBox = best.box;
      }
      return Object.assign({ src: 'T' }, w, regionBox === undefined ? {} : { regionBox });
    });
    const all = tessWithRegions.concat(paddle.map((w) => Object.assign({ src: 'P' }, w)));
    let kept = OcrMerge.dedupe(all);
    if (haveBoth) kept = kept.filter((w) => w.src !== 'T' || w.c >= SOLO_CONF || paddle.some((q) => overlapFrac(w, q) > 0.3));
    return kept;
  }

  const timed = async (fn) => {
    const t0 = Date.now();
    try { const v = await fn(); return { ok: true, v, ms: Date.now() - t0 }; }
    catch (e) { return { ok: false, v: [], ms: Date.now() - t0, error: String((e && e.message) || e) }; }
  };

  function buildOutput(t, p, mode, winner) {
    const haveBoth = !!(t.ok && p.ok && !t.skipped && !p.superseded);
    const kept = OcrMerge.dropIcons(combine(t.v || [], p.v || [], haveBoth));
    const info = {
      mode,
      winner: winner || (p.v && p.v.length ? 'sceneText' : (t.v && t.v.length ? 'tesseract' : 'none')),
      tesseract: { ok: !!t.ok, ms: t.ms || 0, words: (t.v || []).length, error: t.error, skipped: !!t.skipped },
      sceneText: { ok: !!p.ok, ms: p.ms || 0, words: (p.v || []).length, error: p.error, skipped: !!p.skipped, superseded: !!p.superseded, visualPass: p.v && p.v.diagnostics ? p.v.diagnostics : null }
    };
    const { lines, blocks } = OcrMerge.toBlocks(OcrMerge.dropLeadingGlyphs(OcrMerge.toLines(kept)));
    return { lines, blocks, info };
  }

  function assessSceneQuality(words) {
    const ws = (words || []).filter((w) => w && String(w.t || '').trim());
    const chars = ws.reduce((n, w) => n + (String(w.t || '').match(/[\p{L}\p{N}]/gu) || []).length, 0);
    const weighted = ws.reduce((n, w) => n + Math.max(0, Math.min(100, Number(w.c) || 0)) * Math.max(1, String(w.t || '').length), 0);
    const charWeight = ws.reduce((n, w) => n + Math.max(1, String(w.t || '').length), 0);
    const avgConfidence = charWeight ? weighted / charWeight : 0;
    const lowConfidenceShare = ws.length ? ws.filter((w) => (Number(w.c) || 0) < 78).length / ws.length : 1;
    const regions = new Map();
    for (const w of ws) {
      if (!Number.isFinite(w.box) || !(Number(w.boxW) > 0)) continue;
      const key = w.box;
      if (!regions.has(key)) regions.set(key, { width: Number(w.boxW), chars: 0, heights: [] });
      const r = regions.get(key);
      r.width = Math.max(r.width, Number(w.boxW));
      r.chars += (String(w.t || '').match(/[\p{L}\p{N}]/gu) || []).length;
      const h = Number(w.y1) - Number(w.y0);
      if (Number.isFinite(h) && h >= 3) r.heights.push(h);
    }
    const regionFill = [];
    for (const r of regions.values()) {
      if (!r.heights.length) continue;
      const hs = r.heights.slice().sort((a, b) => a - b), glyphH = hs[Math.floor(hs.length / 2)];
      const expectedChars = r.width / Math.max(4, glyphH * 0.55);
      if (expectedChars >= 8 && r.chars >= 4) regionFill.push(Math.min(1.5, r.chars / expectedChars));
    }
    const lowFillShare = regionFill.length ? regionFill.filter((v) => v < 0.68).length / regionFill.length : 0;
    const medianFill = regionFill.length ? regionFill.slice().sort((a, b) => a - b)[Math.floor(regionFill.length / 2)] : null;
    const reasons = [];
    if (!ws.length) reasons.push('no scene-text words');
    if (ws.length && avgConfidence < 80) reasons.push('low average confidence');
    if (ws.length >= 8 && lowConfidenceShare > 0.28) reasons.push('many low-confidence words');
    if (regionFill.length >= 2 && lowFillShare >= 0.35) reasons.push('detected text regions are underfilled');
    if (regionFill.length >= 3 && medianFill < 0.66) reasons.push('recognized characters cover too little of detected lines');
    if (ws.length >= 8 && chars < 0.45 * ws.length * 5) reasons.push('too few readable characters');
    return {
      words: ws.length, characters: chars, averageConfidence: Math.round(avgConfidence * 10) / 10,
      lowConfidenceShare: Math.round(lowConfidenceShare * 1000) / 1000, measuredRegions: regionFill.length,
      medianRegionFill: medianFill == null ? null : Math.round(medianFill * 1000) / 1000,
      lowRegionFillShare: Math.round(lowFillShare * 1000) / 1000, needsFallback: reasons.length > 0, reasons
    };
  }

  async function runFast(src, deps, opts) {
    const p = await timed(() => deps.paddle(src, () => false));
    if (!p.ok && /aborted/.test(p.error || '')) throw new Error('aborted');
    const quality = assessSceneQuality(p.v || []);
    const smallHeights = (p.v || []).filter((w) => Number(w.y1) - Number(w.y0) < 13).length;
    const smallShare = (p.v || []).length ? smallHeights / p.v.length : 1;
    const denseSmallText = (p.v || []).length >= 16 && smallShare >= 0.35;
    const fewWordsOnLargeFrame = src.width >= 900 && src.height >= 500 && (p.v || []).length < 4;
    const assistReasons = [...quality.reasons];
    if (denseSmallText) assistReasons.push('dense small text regions');
    if (fewWordsOnLargeFrame) assistReasons.push('very few words detected on a large frame');
    const needTesseract = !p.ok || !(p.v || []).length || quality.needsFallback || denseSmallText || fewWordsOnLargeFrame;
    let t;
    if (needTesseract && typeof deps.recognize === 'function') {
      t = await timed(() => tesseractWords(src, deps, { sparse: true }));
      if (!t.ok && /aborted/.test(t.error || '')) throw new Error('aborted');
    } else t = { ok: true, v: [], ms: 0, skipped: true, reason: 'scene-text quality was sufficient' };
    const winner = p.ok && p.v && p.v.length && t.ok && t.v && t.v.length ? 'hybrid' : (p.v && p.v.length ? 'sceneText' : (t.v && t.v.length ? 'tesseract' : 'none'));
    const out = buildOutput(t, p, 'fast', winner);
    out.info.sceneQuality = quality;
    out.info.fastModePolicy = needTesseract ? 'scene-text plus quality-triggered Tesseract assist' : 'scene-text-only (quality sufficient)';
    out.info.tesseractAssistReasons = assistReasons;
    out.info.denseSmallTextShare = Math.round(smallShare * 1000) / 1000;
    out.info.fewWordsOnLargeFrame = fewWordsOnLargeFrame;
    return out;
  }

  async function run(src, deps, opts) {
    const accurate = !!(opts && opts.accurate);
    const [t, p] = await Promise.all([
      accurate ? timed(() => tesseractWords(src, deps)) : Promise.resolve({ ok: true, v: [], ms: 0, skipped: true }),
      timed(() => deps.paddle(src, () => false))
    ]);
    if (!p.ok && /aborted/.test(p.error || '')) throw new Error('aborted');
    if (!t.ok && !p.ok) throw new Error('Both OCR engines failed. Scene-text: ' + p.error + ' | Tesseract: ' + t.error);
    return buildOutput(t, p, accurate ? 'accurate' : 'fast', null);
  }

  const api = { run, runFast, combine, pickScale, assessSceneQuality };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VidPipeline = api;
})(typeof self !== 'undefined' ? self : globalThis);
