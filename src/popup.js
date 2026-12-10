const DEFAULTS = { copyMode: 'normal', accuracy: 'fast', language: 'eng', sparse: false, timeoutSeconds: 120 };
const ids = ['copyMode', 'accuracy', 'language', 'sparse', 'timeoutSeconds'];
const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const saved = document.getElementById('saved');
let saveTimer = 0;

chrome.storage.sync.get(DEFAULTS, (settings) => {
  el.copyMode.value = settings.copyMode === 'oneline' ? 'oneline' : 'normal';
  el.accuracy.value = settings.accuracy === 'best' ? 'best' : 'fast';
  el.language.value = settings.language || 'eng';
  el.sparse.checked = !!settings.sparse;
  el.timeoutSeconds.value = String(clampTimeout(settings.timeoutSeconds));
});
function clampTimeout(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.max(10, Math.min(600, n)) : 120;
}
function save() {
  const language = el.language.value.trim() || 'eng';
  if (!/^[a-z0-9_+-]+$/i.test(language)) {
    saved.textContent = 'Enter a valid language code'; saved.classList.add('show'); return;
  }
  el.timeoutSeconds.value = String(clampTimeout(el.timeoutSeconds.value));
  chrome.storage.sync.set({
    copyMode: el.copyMode.value, accuracy: el.accuracy.value, language,
    sparse: el.sparse.checked, timeoutSeconds: clampTimeout(el.timeoutSeconds.value)
  }, () => {
    saved.textContent = 'Saved'; saved.classList.add('show'); clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saved.classList.remove('show'), 1200);
  });
}
for (const id of ids) el[id].addEventListener('change', save);
el.language.addEventListener('keydown', (event) => { if (event.key === 'Enter') save(); });
document.getElementById('diag').addEventListener('click', async () => {
  const data = await chrome.storage.local.get(['lastRun', 'lastOffscreenError']);
  const text = JSON.stringify({ lastRun: data.lastRun || 'No run recorded yet', lastOffscreenError: data.lastOffscreenError || 'None' }, null, 2);
  try { await navigator.clipboard.writeText(text); saved.textContent = 'Diagnostics copied'; }
  catch (_) { saved.textContent = 'Could not copy diagnostics'; }
  saved.classList.add('show'); clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saved.classList.remove('show'); saved.textContent = 'Saved'; }, 1800);
});
