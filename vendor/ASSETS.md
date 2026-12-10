# Binary OCR assets

The model and runtime binary payloads are intentionally excluded from Git history. Restore the following files from the preserved source archive before building:

- `models/det.onnx`
- `models/dict.txt`
- `models/rec.onnx`
- `onnxruntime/ort-wasm-simd-threaded.wasm`
- `tessdata/eng.traineddata.gz`

The dictionary and four large binary assets are excluded; exact sizes and SHA-256 hashes are recorded in `ASSET-CHECKSUMS.md`. Do not substitute a different PP-OCR export without benchmarking it against this project's preprocessing and decoder.
