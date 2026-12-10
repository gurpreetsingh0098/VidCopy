// Stable baseline: use ONNX Runtime's local WASM backend, matching VidCopy 1.7.1.
// WebGPU stays opt-in for a future benchmarked release; probing it and then recompiling
// both graphs for CPU delayed recognition on Windows machines where the GPU EP was unstable.
(() => {
  const selfRef = globalThis;
  selfRef.VC_ORT_PREFERRED_EP = 'wasm';
  selfRef.VC_ORT_RUNTIME_DIR = 'vendor/onnxruntime/';
  selfRef.VC_ORT_RUNTIME_READY = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'vendor/onnxruntime/ort.wasm.min.js';
    script.async = true;
    script.onload = () => {
      if (!selfRef.ort || !selfRef.ort.InferenceSession) {
        reject(new Error('ONNX Runtime WASM bundle loaded without exposing InferenceSession'));
        return;
      }
      resolve({ backend: 'wasm', directory: selfRef.VC_ORT_RUNTIME_DIR });
    };
    script.onerror = () => reject(new Error('Could not load vendor/onnxruntime/ort.wasm.min.js'));
    document.head.appendChild(script);
  });
  selfRef.VC_ORT_RUNTIME_READY.catch((error) => {
    console.error('[VidCopy] ONNX Runtime bootstrap failed:', error);
  });
})();
