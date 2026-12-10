# VidCopy 2.0.0 source audit

## Removed as obsolete

- Full-frame OCR activation and capture path.
- OCR word/line DOM overlay, native selection and DOM-order clipboard extraction.
- `displayMode` and `selectionMode` popup preferences.
- `src/selection-geometry.js`, replaced by `src/region-geometry.js` because selection is now performed before OCR.
- Duplicate progress-message listener and duplicate settings-change listener in the content script; one managed listener for each is retained.
- Obsolete frame-width/frame-height arguments on the OCR prepare message.
- `vendor/ocr/layout-analyzer.js`, which inferred layout across a whole frame after detection. A region crop is now the OCR input, so layout grouping stays within the user-selected area and uses the OCR pipeline's own block metadata.
- The dormant tiled multi-scale detail-pass code (`runAdaptive`, `cropSource`, `mergePassWords` and related helpers) in `vendor/ocr/paddle.js`. It was disabled in production but increased maintenance surface and could accidentally be re-enabled to reprocess overlapping image bands.
- Multi-release legacy changelog/comparison/visual-intelligence documents superseded by the current README and changelog.

## Kept because still used

- `vendor/models/det.onnx`, `rec.onnx`, and `dict.txt`: pretrained PP-OCR detector/recognizer weights and dictionary.
- `vendor/ocr/paddle.js`, `pipeline.js`, `ocrmerge.js`: inference, confidence/engine merge, line/block reconstruction.
- `vendor/ocr/preprocess.js` and Tesseract 7 assets: Accurate-mode OCR and local-contrast preprocessing.
- `src/offscreen.js`, `background.js`, and `ort-loader.js`: isolated local inference, request queue, offscreen lifecycle and progress/cancellation.
- `rust-core` and `rust-loader.js`: optional acceleration in local-contrast preprocessing. Not required by default.

## New data flow

The content script maps the user's rectangle to video pixels, crops the frame before serialization, and sends only the crop data URL in the OCR message. The OCR runtime cannot access or reconstruct pixels outside that crop. For origin-tainted video, the top-level tab screenshot fallback crops the selected screen region locally before sending it to the OCR runtime.

## Update and lifecycle safety

- Content script has a versioned initialization guard and cleanup function. Re-injection removes listeners/timers and the old overlay before initializing the current version.
- The service worker injects `region-geometry.js` before `content.js` when updating already-open tabs.
- If OCR returns no text, the result panel hides its Copy button so its explanatory message cannot accidentally be copied.

## Permissions

The separate `tabs` permission is not needed: Chrome allows `tabs.captureVisibleTab()` with the existing HTTP/HTTPS host permissions. Host matches were narrowed from `<all_urls>` to HTTP and HTTPS sites, which are the supported video-page targets. Direct video-canvas crop is attempted first; screenshot capture is used only when browser origin restrictions block it.
