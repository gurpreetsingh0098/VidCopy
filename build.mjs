import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const nodeModules = path.join(root, 'node_modules');
const tesseractPackage = path.join(nodeModules, 'tesseract.js');
const corePackage = path.join(nodeModules, 'tesseract.js-core');
const onnxWebPackage = path.join(nodeModules, 'onnxruntime-web');
const rustPkg = path.join(root, 'rust-core', 'pkg');
const EXPECTED_ORT_VERSION = '1.31.1';
const EXPECTED_TESSERACT_VERSION = '7.0.0';
const extensionVersion = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8')).version;

async function assertPackageVersion(packageDir, expectedVersion) {
  const pkg = JSON.parse(await fs.readFile(path.join(packageDir, 'package.json'), 'utf8'));
  if (pkg.version !== expectedVersion) {
    throw new Error(`Expected ${pkg.name}@${expectedVersion}, found ${pkg.version}. Run npm install after updating package.json.`);
  }
}

async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

async function copyTree(source, destination) {
  await fs.mkdir(destination, { recursive: true });
  const entries = await fs.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else await fs.copyFile(from, to);
  }
}

await assertPackageVersion(tesseractPackage, EXPECTED_TESSERACT_VERSION);
await assertPackageVersion(corePackage, EXPECTED_TESSERACT_VERSION);
await assertPackageVersion(onnxWebPackage, EXPECTED_ORT_VERSION);

for (const required of [
  path.join(tesseractPackage, 'dist', 'worker.min.js'),
  path.join(corePackage, 'tesseract-core-lstm.wasm.js'),
  path.join(corePackage, 'tesseract-core-lstm.wasm'),
  path.join(corePackage, 'tesseract-core-simd-lstm.wasm.js'),
  path.join(corePackage, 'tesseract-core-simd-lstm.wasm'),
  path.join(corePackage, 'tesseract-core-relaxedsimd-lstm.wasm.js'),
  path.join(corePackage, 'tesseract-core-relaxedsimd-lstm.wasm'),
  path.join(root, 'vendor', 'onnxruntime', 'ort-wasm-simd-threaded.wasm'),
  path.join(onnxWebPackage, 'dist', 'ort-wasm-simd-threaded.mjs'),
  path.join(root, 'vendor', 'models', 'det.onnx'),
  path.join(root, 'vendor', 'models', 'rec.onnx'),
  path.join(root, 'vendor', 'models', 'dict.txt'),
  path.join(root, 'vendor', 'tessdata', 'eng.traineddata.gz')
]) {
  if (!(await exists(required))) {
    throw new Error(`Required file is missing: ${required}`);
  }
}

await fs.rm(dist, { recursive: true, force: true });
await fs.mkdir(dist, { recursive: true });

for (const file of ['manifest.json', 'THIRD-PARTY-NOTICES.md']) {
  await fs.copyFile(path.join(root, file), path.join(dist, file));
}
for (const file of ['content.js', 'region-geometry.js', 'background.js', 'offscreen.html', 'rust-loader.js', 'popup.html', 'popup.css', 'popup.js']) {
  await fs.copyFile(path.join(root, 'src', file), path.join(dist, file));
}

await copyTree(path.join(root, 'assets'), path.join(dist, 'assets'));
await copyTree(path.join(root, 'vendor'), path.join(dist, 'vendor'));
await fs.copyFile(path.join(onnxWebPackage, 'dist', 'ort-wasm-simd-threaded.mjs'), path.join(dist, 'vendor', 'onnxruntime', 'ort-wasm-simd-threaded.mjs'));
await copyTree(path.join(root, 'vendor', 'tessdata'), path.join(dist, 'tessdata'));
// This release deliberately uses the known-stable WASM execution provider, matching VidCopy.
// WebGPU bundle is not copied or initialized until a dedicated A/B benchmark validates it.
// Rust/WASM is optional; when rust-core has been compiled, ship it and activate the hot paths.
if (await exists(path.join(rustPkg, 'vidcopy_rust_core.js')) && await exists(path.join(rustPkg, 'vidcopy_rust_core_bg.wasm'))) {
  await copyTree(rustPkg, path.join(dist, 'vendor', 'rust'));
  console.log('Rust/WASM acceleration: enabled');
} else {
  console.log('Rust/WASM acceleration: not compiled (JavaScript fallback will be used)');
}

await build({
  entryPoints: [path.join(root, 'src', 'offscreen.js')],
  outfile: path.join(dist, 'ocr-runtime.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome117'],
  minify: true,
  legalComments: 'none'
});

await fs.mkdir(path.join(dist, 'vendor', 'tesseract'), { recursive: true });
await fs.mkdir(path.join(dist, 'vendor', 'tesseract-core'), { recursive: true });
// Tesseract writes normal OCR diagnostics to stderr. In worker DevTools these can look
// like extension errors with a stack frame inside tesseract-core-*.wasm.js (often `Zg`).
// Match VidCopy's narrow filter: suppress only known informational messages, never exceptions.
const workerSource = await fs.readFile(path.join(tesseractPackage, 'dist', 'worker.min.js'), 'utf8');
const licenseMatch = workerSource.match(/^(\/\*!@[\s\S]*?\*\/\s*|\/\*![\s\S]*?\*\/\s*)/);
const licenseHeader = licenseMatch ? licenseMatch[0] : '';
const workerBody = licenseHeader ? workerSource.slice(licenseHeader.length) : workerSource;
const tesseractLogFilter = `
/* VidCopy: suppress only known informational Tesseract stderr diagnostics.
 * Tesseract 7 may pass a prefixed string or multiple console arguments, so inspect
 * the normalized argument list instead of requiring an exact first-argument match.
 */
(function(){
  var warn=console.warn, error=console.error;
  var benign=[
    /Estimating\\s+resolution/i,
    /Detected\\b[\\s\\S]{0,120}\\bdiacritics\\b/i,
    /Invalid\\s+resolution/i,
    /Image\\s+too\\s+small/i
  ];
  function isBenign(args){
    var text=Array.prototype.map.call(args,function(value){
      if(typeof value==='string')return value;
      if(value&&typeof value.message==='string')return value.message;
      try{return String(value)}catch(_){return ''}
    }).join(' ');
    return benign.some(function(pattern){return pattern.test(text)});
  }
  console.warn=function(){if(isBenign(arguments))return;return warn.apply(console,arguments)};
  console.error=function(){if(isBenign(arguments))return;return error.apply(console,arguments)};
})();
`;
await fs.writeFile(path.join(dist, 'vendor', 'tesseract', 'worker.min.js'), `${licenseHeader}${tesseractLogFilter}${workerBody}`);
await copyTree(corePackage, path.join(dist, 'vendor', 'tesseract-core'));

console.log(`Built VidCopy ${extensionVersion} at: ${dist}`);
console.log('Load the dist/ folder at chrome://extensions with Developer mode enabled.');
console.log('Recognition remains click-triggered; no video frame is OCR-processed on pause.');
