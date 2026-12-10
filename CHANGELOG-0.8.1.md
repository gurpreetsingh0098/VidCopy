# VidCopy 0.8.1

## Region-first workflow audit and cleanup

- Kept the workflow: pause video → select a visible rectangle → crop that rectangle → run local OCR on the crop → show the result and copy it.
- Removed dormant tiled multi-scale OCR/detail-pass code from `vendor/ocr/paddle.js`; production already disabled it, and it could reintroduce unnecessary passes. `runSceneTextCore` now calls the single-pass detector API directly.
- Consolidated duplicate progress and settings listeners.
- Added versioned content-script cleanup for safe reinjection, including cancellation, timer/listener removal and overlay removal.
- Fixed update-time injection to load `region-geometry.js` before `content.js` in already-open tabs.
- Hide the Copy button when no text was recognized, preventing the explanatory error message from being copied.
- Removed unused frame dimensions from the model-preparation message.
- No OCR model weights or engine versions changed.
