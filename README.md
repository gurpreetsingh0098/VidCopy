# VidCopy 2.0.0 — Select text from video

VidCopy lets you select a rectangle on a paused video, recognizes only the pixels inside that rectangle, displays the recognized text, and copies it to the clipboard.

## User workflow

1. Pause a video.
2. Click the Live Text icon at the top-left of the video.
3. Drag a visible rectangle around the specific text you want to read.
4. On release, VidCopy crops that rectangle from the native video frame and sends only the crop to its local OCR runtime.
5. The recognized text appears in a result panel and is copied to the clipboard. The panel also has a Copy button and a Select another area button.

No full-frame OCR is performed. Pausing or playing a video may initialize model sessions, but it does not capture, preprocess, or recognize video pixels.

## OCR engines and assets

- PP-OCRv4 detector and recognizer are the bundled pretrained ONNX weights (`vendor/models/det.onnx`, `vendor/models/rec.onnx`).
- The bundled dictionary is `vendor/models/dict.txt`.
- Tesseract.js 7.0.0 is an optional second engine for Accurate mode.
- ONNX Runtime Web 1.31.1 runs the Paddle models using the stable WASM provider.
- English Tesseract trained data is bundled in `vendor/tessdata/eng.traineddata.gz`.
- Rust/WASM remains optional and accelerates local-contrast preprocessing in the Tesseract path when built. It is not required to build or run VidCopy.

No custom OCR model is trained by this project. All OCR model weights are pretrained assets.

## Recognition modes

- **Fast** (default): PP-OCR only against the selected crop.
- **Accurate**: PP-OCR and Tesseract run concurrently against the selected crop and their word detections are merged.
- Non-English Tesseract languages select Accurate mode automatically.

The total OCR operation timeout defaults to 120 seconds and is configurable from 10 to 600 seconds.

## Crop and coordinate handling

`src/region-geometry.js` converts the visible drag rectangle to source-video pixel coordinates. It handles `object-fit: contain`, `cover`, `fill`, `none`, and `scale-down`, along with percentage/keyword `object-position` values.

VidCopy first tries `drawImage(video, sx, sy, sw, sh, ...)`, which reads only the selected source rectangle. If browser origin restrictions taint the video canvas, the extension uses `captureVisibleTab`, immediately crops the selected screen rectangle into a separate canvas, discards the full screenshot, and sends only the cropped image to OCR. Screenshot fallback is only available in the top-level frame; cross-origin embedded frames that block direct video capture will show a clear error.

The selected crop is processed in its own coordinate space. OCR geometry and layout grouping therefore cannot include words outside the selection rectangle.

## Result formatting

- Normal mode preserves OCR line breaks.
- Single-line mode joins lines with spaces.
- The result panel shows the exact string sent to the clipboard.
- If automatic clipboard access is denied, the user can copy from the result panel manually.

## Build on Windows

Install Node.js LTS, then from the project directory:

```powershell
npm install
npm test
npm run build
```

Open `chrome://extensions`, enable Developer mode, select **Load unpacked**, and choose `dist`.

### Optional Rust/WASM acceleration

Rust is optional. To build the local preprocessing accelerator:

```powershell
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
npm run test:rust
npm run build:rust
npm run build
```

The normal extension build uses the JavaScript preprocessing fallback when the Rust package is not compiled.

## Settings

- Copy format: preserve line breaks or convert to one line.
- Recognition quality: Fast or Accurate.
- Total OCR timeout: 10–600 seconds, default 120.
- Tesseract language code.
- Sparse-text recognition mode.
- Copy diagnostics: includes crop dimensions, capture method, elapsed time and engine results. It does not store or upload the original video frame.

## Project structure

```text
src/
  content.js             UI, selection rectangle, selected-region capture, clipboard/result panel
  region-geometry.js     object-fit-aware mapping from screen selection to video pixels
  background.js          offscreen routing, tab screenshot fallback, progress and cancellation
  offscreen.js           local OCR runtime and request queue
  popup.html/js/css      current settings only
  ort-loader.js          local ONNX Runtime loader
  rust-loader.js         optional Rust/WASM loader
vendor/ocr/
  paddle.js              PP-OCR detector/recognizer and preprocessing geometry
  pipeline.js            Fast/Accurate inference pipeline and result assembly
  ocrmerge.js            word deduplication, line and block reconstruction
  preprocess.js          image preprocessing for Tesseract
vendor/models/           pretrained PP-OCRv4 ONNX weights and dictionary
vendor/onnxruntime/      local ONNX Runtime WASM assets
vendor/tessdata/         local Tesseract language data
rust-core/               optional Rust/WASM image preprocessing accelerator
tests/                   OCR, region-geometry and runtime-contract tests
```

## Privacy

OCR is performed locally in the browser. For cross-origin video elements that cannot be drawn to canvas, Chrome's visible-tab screenshot is temporarily captured and cropped locally. Only the selected crop is passed to OCR. The extension does not call a cloud OCR or vision API. It requests access to HTTP and HTTPS pages because the video control must run on the sites where videos are played; it does not request the separate `tabs` permission.

## Known limitations

- A browser/player may prevent direct access to video pixels. Top-level visible-tab screenshot crop is the fallback.
- Embedded cross-origin iframe videos may block both direct canvas capture and the top-frame screenshot fallback.
- A region that is too tight may cut off glyph ascenders, descenders or punctuation. Include a small margin around the desired text.
- OCR can still misread ambiguous characters. The result panel displays the actual model output without silently guessing missing characters.
- The accuracy of the selected crop depends on the source video's encoded resolution and quality.

## Restoring bundled OCR assets

The source repository keeps the pretrained ONNX weights, language data and dictionary out of Git history so the repository stays practical to clone. To build the extension, restore the listed assets from the preserved FrameText 0.8.1 source archive or the earlier VidCopy 1.7.1 source archive (the matching model/runtime assets in those two archives were verified byte-for-byte identical):

- `vendor/models/det.onnx`
- `vendor/models/dict.txt`
- `vendor/models/rec.onnx`
- `vendor/tessdata/eng.traineddata.gz`
- `vendor/onnxruntime/ort-wasm-simd-threaded.wasm`

The ONNX Runtime JavaScript bundle is built from the pinned npm dependency; its WASM glue module is copied from that dependency during the build. Restore the five listed source assets at those paths before running `npm run build`. Their SHA-256 hashes are recorded in `vendor/ASSET-CHECKSUMS.md`.
