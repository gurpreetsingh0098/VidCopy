# Third-party notices and provenance

## Legacy VidCopy source

This project retains the user's earlier VidCopy implementation lineage. The archived 1.7.1 bundle supplied for this work did not include a separate license file for its integration source. The repository owner should add an explicit project license before inviting third-party reuse. This migration was requested by the repository owner.

## PaddleOCR PP-OCRv4 models

The bundled PaddleOCR PP-OCRv4 detection/recognition models are attributed to PaddleOCR under Apache License 2.0 in the supplied VidCopy documentation. Verify the exact upstream model release and retain its model-specific notice when distributing the model binaries.

## ONNX Runtime Web

The ONNX Runtime Web runtime is MIT-licensed. The runtime version used by this project is 1.31.1. Retain the upstream MIT notice when redistributing its files.

## Tesseract.js

VidCopy pins `tesseract.js` 7.0.0 and `tesseract.js-core` 7.0.0. Tesseract.js is Apache License 2.0. The generated `dist` folder includes the matching worker and core assets from the installed npm packages, including Relaxed-SIMD and portable fallback builds. Structured block output is enabled to obtain word-level bounding boxes.

## Icons

The extension icons are the original VidCopy icon assets supplied in the earlier VidCopy 1.7.1 archive.

## Rust/WASM helper crate

`rust-core/` is VidCopy-authored helper code licensed under MIT. It uses `wasm-bindgen` (MIT OR Apache-2.0); Cargo resolves the Rust dependency and records exact dependency versions in `Cargo.lock` when the user runs the Rust build.
