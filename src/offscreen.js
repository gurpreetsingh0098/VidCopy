import { createWorker } from 'tesseract.js';
import * as ortRuntime from 'onnxruntime-web';
const ort = ortRuntime;
globalThis.ort = ort;

// Offscreen document: hosts both OCR engines (extension origin, so Workers + WASM are allowed).
//   - Scene-text engine: ONNX Runtime Web running the PP-OCRv4 detector + recognizer.
//   - Tesseract.js worker on a local-contrast map.
// Fast mode runs scene-text only; Accurate mode runs scene-text and Tesseract concurrently.

const DEFAULT_ENGINE_TIMEOUT_SECONDS = 120;
function normalizeEngineTimeoutSeconds(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(10, Math.min(600, n)) : DEFAULT_ENGINE_TIMEOUT_SECONDS;
}
let queue = Promise.resolve();
let currentId = 0;
// Cancellation is keyed by an arrival counter owned by this page. The sender's request id (msg.id) is only used to route
// progress messages: the service worker restarts whenever Chrome idles it and then numbers requests from 1 again, so
// its ids can repeat, and keying cancellation by them aborted real, user-initiated reads.
const cancelled = new Set();     // arrival numbers whose result nobody wants any more
const arrivalsByRequest = new Map();
const languagesByArrival = new Map();
let arrival = 0;

const progress = (stage) => { try { chrome.runtime.sendMessage({ type: 'ocr-progress', id: currentId, stage }).catch(() => {}); } catch (_) {} };

const withTimeout = (p, ms, label, onTimeout) => new Promise((resolve, reject) => {
  const t = setTimeout(() => { if (onTimeout) onTimeout(); reject(new Error(`${label} timed out after ${ms / 1000}s`)); }, ms);
  p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

// willReadFrequently: the OCR code reads pixels back constantly (ink profiles, preprocessing); this keeps it on the fast CPU path.
// Yield to the event loop without the ~4ms clamping of setTimeout (a MessageChannel round trip is ~microseconds).
const yieldChan = new MessageChannel();
const yieldToEventLoop = () => new Promise((resolve) => { yieldChan.port1.onmessage = () => resolve(); yieldChan.port2.postMessage(0); });

const makeCanvas = (w, h) => { const c = new OffscreenCanvas(w, h); c.getContext('2d', { willReadFrequently: true }); return c; };

// Decode without touching the DOM image pipeline (offscreen documents are never rendered).
async function loadSource(dataUrl) {
  const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
  const c = makeCanvas(bmp.width, bmp.height);
  c.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close();
  return c;
}

// ---------------------------------------------------------------- scene-text engine (ONNX Runtime Web)
// Match VidCopy's stable CPU/WASM initialization order. Session compilation is intentionally
// sequential: compiling detector + recognizer concurrently caused long/opaque startup stalls
// on some Chrome/Windows systems. WebGPU remains disabled until it can be validated separately.
let paddleReady = null;
let paddleBackend = 'wasm';
let paddleWarmPromise = null;
let paddleWarmInfo = null;
let paddleDisabledReason = null;

function getPaddle() {
  if (!paddleReady) {
    paddleReady = (async () => {
      progress('loading scene-text runtime');
      if (globalThis.VC_ORT_RUNTIME_READY) {
        await withTimeout(globalThis.VC_ORT_RUNTIME_READY, 7000, 'ONNX Runtime bootstrap');
      }
      if (globalThis.VC_RUST_READY) {
        // Rust is an optional preprocessing accelerator; do not let it block ONNX startup.
        try { await withTimeout(globalThis.VC_RUST_READY, 1500, 'Rust/WASM bootstrap'); }
        catch (e) { globalThis.VC_RUST = null; console.info('[VidCopy] Rust acceleration unavailable:', e && e.message || e); }
      }
      if (!globalThis.ort || !ort.InferenceSession) throw new Error('ONNX Runtime did not initialize');

      ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/onnxruntime/');
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      try { ort.env.logLevel = 'error'; } catch (_) {}

      const get = async (path, as) => {
        const response = await withTimeout(fetch(chrome.runtime.getURL(path)), 12000, `Loading ${path}`);
        if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
        return response[as]();
      };
      progress('loading detector and recognizer models');
      const [detBuf, recBuf, dictText] = await Promise.all([
        get('vendor/models/det.onnx', 'arrayBuffer'),
        get('vendor/models/rec.onnx', 'arrayBuffer'),
        get('vendor/models/dict.txt', 'text')
      ]);
      const opts = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };

      // Sequential, as in VidCopy: first compile the detector, then the recognizer.
      // Promise.all here made two sizeable WASM graph compilations compete for CPU and memory.
      progress('initializing CPU text detector');
      // Keep the original session-creation promise alive: ONNX Runtime cannot cancel a
      // graph compilation. The content-script watchdog closes the offscreen document if it
      // genuinely hangs, rather than timing out here and starting a duplicate compilation.
      const det = await ort.InferenceSession.create(new Uint8Array(detBuf), opts);
      await yieldToEventLoop();
      progress('initializing CPU text recognizer');
      let recMain;
      try {
        recMain = await ort.InferenceSession.create(new Uint8Array(recBuf), opts);
      } catch (e) {
        try { await det.release(); } catch (_) {}
        throw e;
      }

      paddleBackend = 'wasm';
      paddleDisabledReason = null;
      return { det, mainRec: async () => recMain, dict: [...dictText.split('\n'), ' '], backend: paddleBackend };
    })();
    paddleReady.catch(() => { paddleReady = null; paddleBackend = 'wasm'; });
  }
  return paddleReady;
}

async function runSceneTextCore(src, abort) {
  const m = await getPaddle();
  if (abort && abort()) throw new Error('aborted');
  progress('finding text');
  const infer = async (session, data, dims) => {
    if (abort && abort()) throw new Error('aborted');
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', data, dims) });
    const t = out[session.outputNames[0]];
    return { data: t.data, dims: t.dims };
  };
  const runRec = async (data, dims) => infer(await m.mainRec(), data, dims);
  return VidPaddle.run(src, {
    makeCanvas,
    yield: yieldToEventLoop,
    onProgress: progress,
    runDet: (d, dims) => infer(m.det, d, dims),
    runRec,
    dict: m.dict
  }, { abort, concurrency: 1, detMaxSide: 1920, tinyGlyphHeight: 14, smallCropDualRead: false, recCrop: 'grown' });
}

// Warm only a tiny synthetic 360x60 calibration strip, matching VidCopy's warm-up.
// Never scale the warm-up to the video's native dimensions: that accidentally made the
// old implementation run a full-resolution OCR pass before the user clicked the icon.
function warmPaddle() {
  if (paddleDisabledReason) return Promise.reject(new Error('Scene-text engine disabled: ' + paddleDisabledReason));
  if (!paddleWarmPromise) {
    paddleWarmPromise = (async () => {
      const t0 = performance.now();
      progress('preparing OCR engine');
      await getPaddle();
      const sample = makeCanvas(360, 60);
      const ctx = sample.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 360, 60);
      ctx.fillStyle = '#111'; ctx.font = '28px sans-serif'; ctx.textBaseline = 'middle';
      ctx.fillText('Warm up the text reader', 10, 30);
      progress('warming OCR model');
      await runSceneTextCore(sample, () => false);
      paddleWarmInfo = { ms: Math.round(performance.now() - t0), width: 360, height: 60, backend: paddleBackend };
      return paddleWarmInfo;
    })().catch((e) => {
      paddleWarmPromise = null;
      // A sample warm-up failure is diagnostic, not proof that session initialization failed.
      // Keep sessions available so the real frame gets one genuine attempt.
      paddleWarmInfo = { error: String(e && e.message || e), width: 360, height: 60, backend: paddleBackend };
      console.warn('[VidCopy] Small OCR warm-up failed; retaining initialized sessions:', e && e.message || e);
      return paddleWarmInfo;
    });
  }
  return paddleWarmPromise;
}

async function runSceneText(src, abort) {
  if (abort()) throw new Error('aborted');
  // If a tiny background warm-up is already running, let it finish. It is never full-frame OCR.
  if (paddleWarmPromise) await paddleWarmPromise.catch(() => {});
  if (abort()) throw new Error('aborted');
  return runSceneTextCore(src, abort);
}

// ---------------------------------------------------------------- Tesseract engine
const tessWorkers = new Map();
function getTesseract(language = 'eng') {
  if (!tessWorkers.has(language)) {
    const tessPromise = createWorker(language, 1, {
      workerPath: chrome.runtime.getURL('vendor/tesseract/worker.min.js'),
      corePath: chrome.runtime.getURL('vendor/tesseract-core'),
      langPath: chrome.runtime.getURL('tessdata'),
      workerBlobURL: false,
      logger: () => {}
    });
    tessWorkers.set(language, tessPromise);
    tessPromise.catch(() => { tessWorkers.delete(language); });
  }
  return tessWorkers.get(language);
}
function resetTesseract(language = 'eng') {
  const p = tessWorkers.get(language); tessWorkers.delete(language);
  if (p) p.then((w) => w.terminate()).catch(() => {});
}

async function runTesseract(canvas, sparse, language = 'eng') {
  progress('reading small text');
  try {
    return await runTesseractOnce(canvas, sparse, language);
  } catch (e) {
    resetTesseract(language); // a crashed/aborted WASM worker is unusable: start fresh next time
    throw e;
  }
}

async function runTesseractOnce(canvas, sparse, language = 'eng') {
  const worker = await getTesseract(language);
  await worker.setParameters({ tessedit_pageseg_mode: sparse ? '11' : '3', preserve_interword_spaces: '1' });
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  // Tesseract.js 7 disables structured output by default. Request blocks explicitly for word boxes.
  // v7 returns blocks -> paragraphs -> lines -> words; flattenTesseractWords converts these to our geometry schema.
  const { data } = await worker.recognize(blob, {}, { blocks: true });
  return TesseractOutput.flattenTesseractWords(data);
}

// ---------------------------------------------------------------- request handling
async function runOcr(image, sparse, accurate, rid, language = 'eng', timeoutSeconds = DEFAULT_ENGINE_TIMEOUT_SECONDS) {
  const engineTimeoutMs = normalizeEngineTimeoutSeconds(timeoutSeconds) * 1000;
  const abort = () => cancelled.has(rid);
  progress('decoding frame');
  const src = await loadSource(image);
  if (abort()) throw new Error('aborted');

  // If a user clicked before pause-time preparation finished, let the scene engine
  // finish its tiny synthetic warm-up; no Tesseract worker is started in Fast mode.
  if (!paddleWarmPromise && !paddleWarmInfo && !paddleDisabledReason) warmPaddle().catch(() => {});

  let sceneAbort = false;
  // One shared OCR deadline: if Fast mode uses a Tesseract assist after Paddle,
  // both engines share the configured limit instead of each consuming 120 seconds.
  const engineDeadline = performance.now() + engineTimeoutMs;
  const remainingEngineMs = () => Math.max(1, Math.floor(engineDeadline - performance.now()));
  const deps = {
    makeCanvas,
    recognize: (canvas, recognizeOptions = {}) => withTimeout(
      runTesseract(canvas, sparse || !!recognizeOptions.sparse, language),
      remainingEngineMs(), 'Tesseract', () => resetTesseract(language)
    ),
    paddle: (s, shouldAbort) => withTimeout(
      runSceneText(s, () => abort() || sceneAbort || (shouldAbort && shouldAbort())),
      remainingEngineMs(),
      'Scene-text engine',
      () => { sceneAbort = true; }
    )
  };

  let out;
  if (accurate) {
    out = await VidPipeline.run(src, deps, { accurate: true });
  } else {
    out = await VidPipeline.runFast(src, deps, {});
  }
  if (abort()) throw new Error('aborted');
  out.info.workers = 0; // single-session startup avoids expensive duplicate recognizer initialization
  out.info.ocrBackend = paddleBackend;
  out.info.detMaxSide = 1920;
  out.info.warmup = paddleWarmInfo;
  out.info.sceneTextDisabled = paddleDisabledReason;
  return out;
}

// Model-only initialization may be requested while paused; frame capture and recognition remain click-triggered.

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'ocr-prepare') {
    // Initialize/compile local models only. This does not capture or recognize a video frame.
    Promise.resolve().then(async () => {
      const language = msg.language || 'eng';
      // Warm scene-text models on playback/pause, but do not initialize Tesseract in Fast mode.
      // The actual video frame is never captured or recognized by this preparation message.
      if (globalThis.VC_ORT_RUNTIME_READY) await withTimeout(globalThis.VC_ORT_RUNTIME_READY, 7000, 'ONNX Runtime bootstrap');
      if (globalThis.VC_RUST_READY) {
        try { await withTimeout(globalThis.VC_RUST_READY, 1500, 'Rust/WASM bootstrap'); }
        catch (e) { globalThis.VC_RUST = null; }
      }
      const tasks = [warmPaddle()];
      if (msg.accurate) tasks.push(getTesseract(language));
      const results = await Promise.allSettled(tasks);
      const paddle = results[0];
      const tesseract = msg.accurate ? results[1] : null;
      const paddleReady = paddle.status === 'fulfilled';
      const tesseractReady = !!(tesseract && tesseract.status === 'fulfilled');
      return {
        ready: paddleReady || tesseractReady,
        paddleReady,
        tesseractReady: msg.accurate ? tesseractReady : false,
        paddleWarmup: paddleReady ? paddle.value : null,
        errors: {
          paddle: paddleReady ? null : String(paddle.reason && paddle.reason.message || paddle.reason),
          tesseract: msg.accurate && !tesseractReady ? String(tesseract.reason && tesseract.reason.message || tesseract.reason) : null
        }
      };
    }).then(sendResponse).catch((e) => sendResponse({ error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'ocr-cancel') {
    const rid = arrivalsByRequest.get(msg.id);
    if (rid == null) { sendResponse({ ok: false, reason: 'request-not-found' }); return; }
    cancelled.add(rid);
    const language = languagesByArrival.get(rid);
    if (language) resetTesseract(language);
    sendResponse({ ok: true });
    return;
  }
  if (msg.type !== 'ocr-run') return;
  const rid = ++arrival;
  arrivalsByRequest.set(msg.id, rid);
  languagesByArrival.set(rid, msg.language || 'eng');
  // Explicit reads are serialized to avoid concurrent model sessions fighting for memory.
  // Serialize requests so overlapping runs don't fight over the engines.
  queue = queue
    .then(() => { if (cancelled.has(rid)) throw new Error('aborted'); currentId = msg.id; return runOcr(msg.image, msg.sparse, msg.accurate, rid, msg.language || 'eng', msg.timeoutSeconds); })
    .then((result) => { if (cancelled.has(rid)) sendResponse({ error: 'aborted' }); else sendResponse(result); })
    .catch((e) => sendResponse({ error: String(e && e.message || e) }))
    .finally(() => { cancelled.delete(rid); arrivalsByRequest.delete(msg.id); languagesByArrival.delete(rid); });
  return true;
});

// Uncaught errors (including ones bubbling up from the OCR workers) are forwarded to the service worker,
// which stores the latest one so the popup's "Copy diagnostics" can include it.
function reportError(kind, e) {
  try {
    chrome.runtime.sendMessage({ type: 'diag-error', kind, message: String((e && e.message) || e), stack: String((e && e.stack) || '').slice(0, 1000), when: new Date().toISOString() }).catch(() => {});
  } catch (_) {}
}
addEventListener('error', (ev) => reportError('error', ev.error || ev.message));
addEventListener('unhandledrejection', (ev) => reportError('unhandledrejection', ev.reason));
