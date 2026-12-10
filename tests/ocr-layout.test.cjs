const test = require('node:test');
const assert = require('node:assert/strict');
const OCR = require('../vendor/ocr/ocrmerge.js');
const TesseractOutput = require('../vendor/ocr/tesseract-output.js');
const Pipeline = require('../vendor/ocr/pipeline.js');

function word(t, x0, y0, x1, y1, c = 96, src = 'P', extra = {}) {
  return { t, c, x0, y0, x1, y1, src, ...extra };
}

test('deduplicates overlapping engine detections and keeps the higher-confidence word', () => {
  const input = [word('VidCopy', 10, 10, 110, 32, 88, 'T'), word('VidCopy', 11, 10, 109, 32, 97, 'P')];
  const result = OCR.dedupe(input);
  assert.equal(result.length, 1); assert.equal(result[0].src, 'P'); assert.equal(result[0].c, 97);
});

test('groups words on one baseline and preserves their left-to-right order', () => {
  const result = OCR.toLines([word('world', 90, 10, 140, 28), word('Hello', 20, 10, 75, 28)]);
  assert.equal(result.length, 1); assert.deepEqual(result[0].map((w) => w.t), ['Hello', 'world']);
});

test('splits separated text columns rather than painting one large line', () => {
  const result = OCR.toLines([word('Left', 20, 10, 65, 27), word('column', 70, 10, 130, 27), word('Right', 420, 10, 470, 27), word('column', 475, 10, 535, 27)]);
  assert.equal(result.length, 2); assert.deepEqual(result.map((line) => line.map((w) => w.t).join(' ')), ['Left column', 'Right column']);
});

test('removes a leading one-letter logo glyph before a label', () => {
  const result = OCR.dropLeadingGlyphs([[word('G', 10, 10, 22, 28, 99, 'P'), word('Search', 29, 10, 90, 28, 97, 'P')]]);
  assert.deepEqual(result.map((line) => line.map((w) => w.t)), [['Search']]);
});

test('preserves standalone underscores and one-letter filename prefixes in a detector region', () => {
  const input = [word('d', 10, 10, 16, 20, 88, 'P', { box: 7, boxN: 3 }), word('_', 16, 14, 23, 20, 82, 'P', { box: 7, boxN: 3 }), word('Image_mgf8o', 24, 10, 105, 20, 91, 'P', { box: 7, boxN: 3 })];
  const result = OCR.dropIcons(input);
  assert.deepEqual(result.map((w) => w.t), ['d', '_', 'Image_mgf8o']);
});

test('does not strip a leading single-letter filename fragment when OCR has lost separators', () => {
  const line = [word('d', 10, 10, 16, 20, 88), word('Image', 18, 10, 54, 20, 91), word('mgf8o', 58, 10, 92, 20, 91), word('mmgf8ommgf8', 10, 22, 94, 32, 90)];
  const result = OCR.dropLeadingGlyphs([line]);
  assert.equal(result[0][0].t, 'd');
});

test('keeps confident multi-character Devanagari text from a configured Tesseract language', () => {
  const result = OCR.dropIcons([word('नमस्ते', 10, 10, 70, 30, 88, 'T')]);
  assert.equal(result.length, 1); assert.equal(result[0].t, 'नमस्ते');
});

test('groups aligned multi-line text into a left-aligned paragraph block', () => {
  const lines = [[word('First', 100, 10, 155, 28), word('line', 162, 10, 200, 28)], [word('Second', 100, 34, 165, 52), word('line', 172, 34, 210, 52)], [word('Third', 100, 58, 150, 76), word('line', 157, 58, 195, 76)]];
  const result = OCR.toBlocks(lines);
  assert.equal(result.blocks.length, 1); assert.equal(result.blocks[0].align, 'left'); assert.equal(result.blocks[0].from, 0); assert.equal(result.blocks[0].to, 3);
});

test('flattens Tesseract.js blocks -> paragraphs -> lines -> words', () => {
  const data = { blocks: [{ paragraphs: [{ lines: [{ words: [
    { text: 'VidCopy', confidence: 93.5, bbox: { x0: 11, y0: 12, x1: 82, y1: 34 } },
    { text: 'OCR', confidence: 88, bbox: { x0: 90, y0: 12, x1: 120, y1: 34 } }
  ] }] }] }] };
  assert.deepEqual(TesseractOutput.flattenTesseractWords(data), [
    { t: 'VidCopy', c: 93.5, x0: 11, y0: 12, x1: 82, y1: 34 },
    { t: 'OCR', c: 88, x0: 90, y0: 12, x1: 120, y1: 34 }
  ]);
});

test('accepts legacy flat Tesseract words while ignoring malformed boxes', () => {
  const data = { words: [{ text: 'Legacy', confidence: 90, bbox: { x0: 1, y0: 2, x1: 30, y1: 12 } }, { text: 'broken', confidence: 80, bbox: { x0: 1, y0: 2, x1: 0, y1: 12 } }] };
  assert.deepEqual(TesseractOutput.flattenTesseractWords(data), [{ t: 'Legacy', c: 90, x0: 1, y0: 2, x1: 30, y1: 12 }]);
});

test('fast mode uses the scene-text result without invoking Tesseract when words are found', async () => {
  let paddleCalls = 0, tesseractCalls = 0;
  const result = await Pipeline.run({ width: 1280, height: 720 }, {
    makeCanvas: () => { throw new Error('Tesseract should not run in the fast path'); },
    recognize: async () => { tesseractCalls++; return []; },
    paddle: async () => { paddleCalls++; return [word('Readable', 20, 10, 100, 30, 97, 'P')]; }
  }, { accurate: false });
  assert.equal(paddleCalls, 1); assert.equal(tesseractCalls, 0); assert.equal(result.info.mode, 'fast'); assert.equal(result.info.tesseract.skipped, true); assert.equal(result.lines.length, 1);
});

test('fast mode reports scene-text failure without hanging or falsely invoking Tesseract', async () => {
  let tesseractCalls = 0;
  const result = await Pipeline.run({ width: 1280, height: 720 }, {
    makeCanvas: () => { throw new Error('Tesseract should be deferred to the explicit fallback pass'); },
    recognize: async () => { tesseractCalls++; return []; },
    paddle: async () => { throw new Error('simulated detector failure'); }
  }, { accurate: false });
  assert.equal(tesseractCalls, 0); assert.equal(result.lines.length, 0); assert.equal(result.info.sceneText.ok, false); assert.match(result.info.sceneText.error, /simulated detector failure/);
});

test('fast mode adds a single Tesseract assist for dense small-screen text', async () => {
  let calls = 0, optionsSeen = null;
  const manySmall = Array.from({ length: 20 }, (_, i) => word('Label' + i, 8 + (i % 5) * 80, 8 + Math.floor(i / 5) * 12, 55 + (i % 5) * 80, 17 + Math.floor(i / 5) * 12, 92, 'P'));
  const result = await Pipeline.runFast(canvasStub(640, 480), {
    makeCanvas: canvasStub,
    recognize: async (_canvas, options) => { calls++; optionsSeen = options; return [word('Recovered_Name_1080P', 10, 10, 190, 24, 78, 'T')]; },
    paddle: async () => manySmall
  });
  assert.equal(calls, 1); assert.equal(optionsSeen.sparse, true); assert.equal(result.info.tesseract.words, 1);
  assert.equal(result.info.fastModePolicy, 'scene-text plus quality-triggered Tesseract assist');
});

function canvasStub(width, height) {
  const ctx = {
    imageSmoothingEnabled: true, imageSmoothingQuality: 'high', drawImage() {},
    getImageData() { return { data: new Uint8ClampedArray(width * height * 4) }; },
    createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4) }; }, putImageData() {}
  };
  return { width, height, getContext() { return ctx; } };
}

test('runFast returns scene text without starting CPU-heavy Tesseract fallback', async () => {
  let recognizeCalls = 0;
  const result = await Pipeline.runFast(canvasStub(3200, 20), {
    makeCanvas: canvasStub, recognize: async () => { recognizeCalls++; return []; },
    paddle: async () => [word('Fast', 10, 1, 50, 12, 98, 'P')]
  });
  assert.equal(recognizeCalls, 0); assert.equal(result.info.mode, 'fast'); assert.equal(result.info.winner, 'sceneText');
  assert.equal(result.info.tesseract.skipped, true); assert.equal(result.lines.length, 1);
});

test('Fast mode invokes Tesseract when scene OCR returns no words', async () => {
  let recognizeCalls = 0;
  const result = await Pipeline.runFast(canvasStub(1920, 1080), {
    makeCanvas: canvasStub, recognize: async () => { recognizeCalls++; return [word('Fallback', 10, 1, 80, 12, 95, 'T')]; },
    paddle: async () => []
  });
  assert.equal(recognizeCalls, 1); assert.equal(result.info.mode, 'fast'); assert.equal(result.info.winner, 'tesseract');
  assert.equal(result.info.tesseract.skipped, false); assert.equal(result.info.sceneText.words, 0); assert.equal(result.lines.length, 1);
  assert.equal(result.info.fastModePolicy, 'scene-text plus quality-triggered Tesseract assist');
});

test('fast mode uses Tesseract assist when a large frame yields only a few words', async () => {
  let calls = 0;
  const result = await Pipeline.runFast(canvasStub(1920, 1080), {
    makeCanvas: canvasStub, recognize: async () => { calls++; return [word('MoreText', 10, 1, 90, 14, 80, 'T')]; },
    paddle: async () => [word('Partial', 10, 1, 60, 14, 94, 'P')]
  });
  assert.equal(calls, 1); assert.equal(result.info.fewWordsOnLargeFrame, true); assert.equal(result.info.tesseract.words, 1);
});

test('Accurate mode starts PaddleOCR and Tesseract concurrently', async () => {
  let started = []; let release; const gate = new Promise((resolve) => { release = resolve; });
  const run = Pipeline.run(canvasStub(1920, 1080), {
    makeCanvas: canvasStub,
    recognize: async () => { started.push('tesseract'); await gate; return [word('Tesseract', 10, 1, 80, 12, 96, 'T')]; },
    paddle: async () => { started.push('paddle'); await gate; return [word('Paddle', 10, 1, 80, 12, 96, 'P')]; }
  }, { accurate: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(started.sort(), ['paddle', 'tesseract']); release();
  const result = await run;
  assert.equal(result.info.mode, 'accurate'); assert.equal(result.info.tesseract.words, 1); assert.equal(result.info.sceneText.words, 1);
});

test('high-confidence scene text without region metadata remains on fast path', () => {
  const quality = Pipeline.assessSceneQuality([word('Readable', 10, 10, 90, 30, 97)]);
  assert.equal(quality.needsFallback, false);
});

test('keeps adjacent thumbnail captions as independent selectable blocks', () => {
  const words = [
    word('1', 20, 10, 26, 22, 98, 'P', { box: 1 }), word('feb', 29, 10, 48, 22, 98, 'P', { box: 1 }),
    word('vids', 51, 10, 73, 22, 98, 'P', { box: 1 }), word('of', 76, 10, 88, 22, 98, 'P', { box: 1 }),
    word('videoplayback', 112, 10, 190, 22, 97, 'P', { box: 2 }), word('imraan', 20, 25, 60, 37, 98, 'P', { box: 3 }),
    word('(1)', 112, 25, 128, 37, 97, 'P', { box: 4 })
  ];
  const visualLines = OCR.toLines(words); assert.equal(visualLines.length, 4);
  const grouped = OCR.toBlocks(visualLines);
  assert.deepEqual(grouped.lines.map((line) => line.map((w) => w.t).join(' ')), ['1 feb vids of', 'imraan', 'videoplayback', '(1)']);
  assert.equal(grouped.blocks.length, 2); assert.deepEqual(grouped.blocks.map((b) => [b.from, b.to]), [[0, 2], [2, 4]]);
});

test('preserves Paddle detector-region identity when a stronger Tesseract duplicate wins', () => {
  const paddle = [word('imraan', 20, 25, 60, 37, 92, 'P', { box: 3 })], tess = [word('imraan', 21, 25, 61, 37, 98, 'T')];
  const merged = Pipeline.combine(tess, paddle, true);
  assert.equal(merged.length, 1); assert.equal(merged[0].src, 'T'); assert.equal(merged[0].regionBox, 3);
  const lines = OCR.toLines(merged); assert.equal(lines.length, 1); assert.equal(lines[0][0].t, 'imraan');
});

test('Tesseract words mapped to different Paddle regions stay in separate caption lines', () => {
  const paddle = [word('one', 10, 10, 35, 22, 90, 'P', { box: 1 }), word('two', 100, 10, 125, 22, 90, 'P', { box: 2 })];
  const tess = [word('one', 10, 10, 35, 22, 98, 'T'), word('two', 100, 10, 125, 22, 98, 'T')];
  const merged = Pipeline.combine(tess, paddle, true), lines = OCR.toLines(merged);
  assert.equal(lines.length, 2); assert.deepEqual(lines.map((line) => line[0].t), ['one', 'two']);
});
