// Optional Rust/WASM numerical hot paths. A missing compiled package is not fatal:
// the same APIs retain JavaScript fallbacks so ordinary npm builds still work.
globalThis.VC_RUST_READY = (async () => {
  try {
    const rust = await import('./vendor/rust/vidcopy_rust_core.js');
    await rust.default();
    globalThis.VC_RUST = rust;
    console.info('[VidCopy] Rust/WASM acceleration enabled');
    return rust;
  } catch (error) {
    globalThis.VC_RUST = null;
    console.info('[VidCopy] Rust/WASM package not built; using JavaScript pixel-processing fallbacks');
    return null;
  }
})();
