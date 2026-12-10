const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const content = fs.readFileSync(path.join(root, 'src/content.js'), 'utf8');
const background = fs.readFileSync(path.join(root, 'src/background.js'), 'utf8');
const offscreen = fs.readFileSync(path.join(root, 'src/offscreen.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'src/offscreen.html'), 'utf8');
const build = fs.readFileSync(path.join(root, 'build.mjs'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('manifest injects region geometry before the content script', () => {
  const entry = manifest.content_scripts.find((item) => item.js.includes('content.js'));
  assert.deepEqual(entry.js, ['region-geometry.js', 'content.js']);
  assert.ok(!manifest.permissions.includes('tabs'));
  assert.deepEqual(manifest.host_permissions, ['http://*/*', 'https://*/*']);
});

test('clicking the button activates area selection rather than running full-frame OCR', () => {
  assert.match(content, /btn\.addEventListener\('click',[\s\S]*activate\(\)/);
  assert.match(content, /createSelectionSurface\(\)/);
  assert.doesNotMatch(content, /function buildOverlay\(/);
  assert.doesNotMatch(content, /captureFrame\(/);
});

test('visible drag rectangle is shown and only completed crop is sent to OCR', () => {
  assert.match(content, /\.vc-marquee\{/);
  assert.match(content, /updateMarquee\(rect\)/);
  assert.match(content, /captureSelectedCrop\(v,rect\)/);
  assert.match(content, /image:crop\.dataUrl/);
  assert.match(content, /drawImage\(v,srcRect\.x,srcRect\.y,srcRect\.width,srcRect\.height/);
});

test('cross-origin tab screenshot is immediately cropped before OCR dispatch', () => {
  assert.match(content, /captureVisibleTab|type:'capture-tab'/);
  assert.match(content, /drawImage\(img,sx,sy,sw,sh,0,0,sw,sh\)/);
  assert.match(background, /chrome\.tabs\.captureVisibleTab/);
});

test('recognized crop text is displayed and copied to the clipboard', () => {
  assert.match(content, /resultTextarea\.value=text/);
  assert.match(content, /await writeClipboard\(text\)/);
  assert.match(content, /Select another area/);
});

test('model preparation on pause/play does not capture or OCR the frame', () => {
  assert.match(content, /on\(document,'pause'/);
  assert.match(content, /prepareEngines\(\)/);
  assert.doesNotMatch(content, /showFor\(v\)[\s\S]{0,180}recognizeSelection/);
});

test('full-frame layout analyzer and DOM text-overlay modules are removed', () => {
  assert.doesNotMatch(offscreen, /VidCopyLayout\.analyze/);
  assert.doesNotMatch(html, /layout-analyzer/);
  assert.doesNotMatch(manifest.content_scripts[0].js.join(' '), /selection-geometry/);
  assert.doesNotMatch(content, /\.vc-word|\.vc-block|\.vc-line/);
});

test('OCR uses the existing pretrained detector and recognizer weights against the provided crop', () => {
  assert.match(offscreen, /vendor\/models\/det\.onnx/);
  assert.match(offscreen, /vendor\/models\/rec\.onnx/);
  assert.match(offscreen, /loadSource\(image\)/);
  assert.match(offscreen, /VidPipeline\.runFast\(src/);
});

test('timeout remains user-configurable with 120 second default', () => {
  const popup = fs.readFileSync(path.join(root, 'src/popup.js'), 'utf8');
  const popupHtml = fs.readFileSync(path.join(root, 'src/popup.html'), 'utf8');
  assert.match(content, /timeoutSeconds: 120/);
  assert.match(popup, /timeoutSeconds: 120/);
  assert.match(popupHtml, /id="timeoutSeconds" type="number" min="10" max="600"/);
  assert.match(background, /timeoutSeconds: msg\.timeoutSeconds \|\| 120/);
});

test('build copies only the new region-selection helper, not obsolete selection/layout files', () => {
  assert.match(build, /region-geometry\.js/);
  assert.doesNotMatch(build, /selection-geometry\.js/);
  assert.doesNotMatch(build, /layout-analyzer\.js/);
});

test('onInstalled injects region geometry before content into already-open tabs', () => {
  assert.match(background, /files:\s*\['region-geometry\.js',\s*'content\.js'\]/);
});

test('the content script has one progress listener and a versioned cleanup lifecycle', () => {
  const listenerCount = (content.match(/onMessage\.addListener\(handleProgressMessage\)/g) || []).length;
  assert.equal(listenerCount, 1);
  assert.match(content, /VIDCOPY_VERSION = '2\.0\.0'/);
  assert.match(content, /__vidcopyVersion/);
  assert.match(content, /__vidcopyCleanup/);
  assert.match(content, /onMessage\.removeListener\(handleProgressMessage\)/);
});

test('empty OCR responses cannot copy the explanatory error message', () => {
  assert.match(content, /copy\.style\.display='none'/);
  assert.match(content, /resultTextarea\.value='';panel\.copy\.style\.display='none'/);
});

test('obsolete tiled multi-scale OCR and detail-pass helpers are removed', () => {
  const paddle = fs.readFileSync(path.join(root, 'vendor/ocr/paddle.js'), 'utf8');
  assert.doesNotMatch(paddle, /runAdaptive|needsDetailPass|mergePassWords|cropSource|detailPass/);
  assert.match(offscreen, /VidPaddle\.run\(src/);
  assert.doesNotMatch(offscreen, /VidPaddle\.runAdaptive/);
});
