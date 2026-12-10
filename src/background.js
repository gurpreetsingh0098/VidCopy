// Service worker: routes OCR requests to the offscreen document, relays progress to the tab,
// and provides a tab-capture fallback for videos whose pixels can't be read directly.

const OFFSCREEN_URL = chrome.runtime.getURL('offscreen.html');
let creating = null;
// Unique across service-worker restarts (Chrome idles the worker, which resets in-memory counters).
let seq = 0;
const newId = () => Date.now() * 1000 + (seq++ % 1000);
const inflight = new Map(); // offscreen request id -> { tabId, frameId, clientKey }
const clientRequests = new Map(); // tab/frame/client request token -> offscreen request id
const cancelledRequests = new Set(); // cancellations that arrive while the offscreen document is still being created
const clientKey = (sender, token) => `${sender.tab && sender.tab.id != null ? sender.tab.id : 'none'}:${sender.frameId || 0}:${String(token || '')}`;
let heartbeat = 0;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [OFFSCREEN_URL]
  });
  if (existing.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['WORKERS'],
      justification: 'Run OCR engines (WebAssembly + web worker) off the page.'
    });
  }
  try { await creating; } finally { creating = null; }
}

// Extension API calls reset the service worker's idle timer, so ping while a job is running.
function startHeartbeat() { if (!heartbeat) heartbeat = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000); }
function stopHeartbeat() { if (!inflight.size && heartbeat) { clearInterval(heartbeat); heartbeat = 0; } }

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen') return; // not for us

  if (msg.type === 'ocr-prepare') {
    ensureOffscreen()
      .then(() => chrome.runtime.sendMessage({ target: 'offscreen', type: 'ocr-prepare', accurate: !!msg.accurate, language: msg.language || 'eng' }))
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e && e.message || e) }));
    return true;
  }

  if (msg.type === 'ocr-cancel') {
    const key = clientKey(sender, msg.requestId);
    const id = clientRequests.get(key);
    if (!id) { sendResponse({ ok: false, reason: 'request-not-found' }); return; }
    cancelledRequests.add(id);
    // First ask the offscreen page to stop cooperatively. If this is the only active
    // request, close the document as a hard reset so a hung WASM/ONNX call cannot
    // leave the serialized OCR queue permanently blocked.
    const otherInflight = [...inflight.keys()].some((otherId) => otherId !== id);
    const cooperativeCancel = chrome.runtime.sendMessage({ target: 'offscreen', type: 'ocr-cancel', id }).catch(() => null);
    if (!otherInflight) {
      Promise.race([
        cooperativeCancel,
        new Promise((resolve) => setTimeout(() => resolve(null), 200))
      ]).then(async (result) => {
        try { await chrome.offscreen.closeDocument(); } catch (_) {}
        creating = null;
        sendResponse({ ok: true, reset: true, offscreen: result || null });
      }).catch(() => sendResponse({ ok: true, reset: false }));
    } else {
      cooperativeCancel.then((result) => sendResponse({ ok: true, offscreen: result || null }))
        .catch(() => sendResponse({ ok: true, queued: true }));
    }
    return true;
  }

  if (msg.type === 'ocr') {
    const id = newId();
    const key = clientKey(sender, msg.requestId);
    clientRequests.set(key, id);
    const route = { tabId: sender.tab && sender.tab.id, frameId: sender.frameId, clientKey: key };
    inflight.set(id, route);
    const relayStage = (stage) => {
      if (route.tabId != null) chrome.tabs.sendMessage(route.tabId, { type: 'vc-progress', stage }, { frameId: route.frameId }).catch(() => {});
    };
    relayStage('opening OCR runtime');
    startHeartbeat();
    ensureOffscreen()
      .then(() => {
        if (cancelledRequests.has(id)) return { error: 'aborted' };
        relayStage('starting OCR engines');
        return chrome.runtime.sendMessage({ target: 'offscreen', type: 'ocr-run', id, image: msg.image, sparse: !!msg.sparse, accurate: !!msg.accurate, language: msg.language || 'eng', timeoutSeconds: msg.timeoutSeconds || 120 });
      })
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e && e.message || e) }))
      .finally(() => { inflight.delete(id); cancelledRequests.delete(id); if (clientRequests.get(key) === id) clientRequests.delete(key); stopHeartbeat(); });
    return true; // async response
  }

  if (msg.type === 'ocr-progress') {
    const t = inflight.get(msg.id);
    if (t && t.tabId != null) chrome.tabs.sendMessage(t.tabId, { type: 'vc-progress', stage: msg.stage }, { frameId: t.frameId }).catch(() => {});
    return;
  }

  if (msg.type === 'diag-error') {
    chrome.storage.local.set({ lastOffscreenError: { kind: msg.kind, message: msg.message, stack: msg.stack, when: msg.when } });
    return;
  }

  if (msg.type === 'capture-tab') {
    chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' })
      .then((dataUrl) => sendResponse({ dataUrl }))
      .catch((e) => sendResponse({ error: String(e && e.message || e) }));
    return true;
  }
});

// After an install/update/reload, pages that were already open still hold an orphaned copy of the old content script (or
// none at all). Inject the current one so VidCopy works immediately, with no page refresh. Guarded in content.js against
// double injection, and unavailable on restricted pages (chrome://, the Web Store), which we simply skip.
chrome.runtime.onInstalled.addListener(async () => {
  // Existing installs previously defaulted to dual-engine Best mode. Migrate once to Fast (VidCopy's default),
  // while keeping Best available as an explicit user choice in the popup.
  try {
    const saved = await chrome.storage.sync.get({ ftSettingsRevision: 0, accuracy: 'fast', copyMode: 'normal', timeoutSeconds: 120 });
    if ((saved.ftSettingsRevision || 0) < 2) {
      const timeout = Number.parseInt(saved.timeoutSeconds, 10);
      await chrome.storage.sync.set({
        accuracy: saved.accuracy === 'best' ? 'best' : 'fast',
        copyMode: ['normal', 'oneline'].includes(saved.copyMode) ? saved.copyMode : 'normal',
        timeoutSeconds: Number.isFinite(timeout) ? Math.max(10, Math.min(600, timeout)) : 120,
        ftSettingsRevision: 2
      });
      // These belonged to the removed full-frame text overlay and native-selection UI.
      await chrome.storage.sync.remove(['displayMode', 'selectionMode', 'overlayOpacity']);
    }
  } catch (_) {}
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }); } catch (_) {}
  for (const tab of tabs) {
    if (tab.id == null || tab.discarded) continue;
    try { await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['region-geometry.js', 'content.js'] }); } catch (_) {}
  }
});

