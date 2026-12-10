# VidCopy 0.8.0

## Changed to region-first OCR

- Clicking the Live Text icon now enters region-selection mode; it no longer starts OCR on the whole video.
- Added a visible drag rectangle with pointer, touch and pen support.
- Maps the selected screen rectangle to native video pixels using object-fit and object-position geometry.
- Captures only the selected video crop with `drawImage(video, sx, sy, sw, sh, ...)`.
- When direct video capture is blocked by origin restrictions, captures the visible tab, immediately crops the selected rectangle, and sends only that crop to OCR.
- Displays the recognized string in a result panel and automatically copies it to the clipboard. Includes manual Copy and Select another area actions.
- Keeps the 120-second default total OCR timeout and Fast/Accurate engine selection.

## Audit and cleanup

- Removed the old full-frame text overlay renderer and native DOM text-selection path.
- Removed display-mode and selection-mode settings that no longer apply.
- Removed obsolete selection-geometry and full-frame visual-layout analyzer modules.
- Removed old visual-analysis tests and replaced them with crop-geometry and region-workflow tests.
- Kept pretrained PP-OCRv4 ONNX weights, Tesseract 7, ONNX Runtime, and the optional Rust local-contrast path.
