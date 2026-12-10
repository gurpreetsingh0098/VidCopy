# VidCopy Rust/WASM hot path

This optional crate moves CPU-heavy, deterministic pixel operations out of JavaScript:

- RGBA -> planar CHW float tensor conversion for PP-OCR.
- 8-connected component labeling over detector probability maps.
- Local-background grayscale normalization for the Tesseract fallback.

The ONNX/Tesseract neural inference engines remain their existing native WebAssembly implementations. Rust does not replace trained OCR models or Chrome APIs.

## Build on Windows

Install Rust with rustup, then:

```powershell
rustup target add wasm32-unknown-unknown
cargo install wasm-pack
npm run build:rust
npm run build
```

The generated files land in `rust-core/pkg` and are copied into the extension as `vendor/rust`. If the Rust package has not been built, VidCopy uses the equivalent JavaScript fallback automatically.

## Public exports

- `localContrastRgba(rgba, width, height, radius, gain) -> Uint8Array`
- `rgbaToTensor(rgba, width, height, norm, bgr) -> Float32Array`
- `connectedComponents(probability, width, height, threshold) -> Float32Array`

This crate has not been compiled in the authoring environment because Rust/cargo/wasm-pack are not installed there. Run `cargo test` and `npm run build:rust` on the target Windows machine before enabling the compiled path.
