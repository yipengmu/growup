// Import URLs so Vite fingerprints the original vendor files without rewriting them.
import simdLoader from './assets/mediapipe/wasm/vision_wasm_internal.js?url';
import simdBinary from './assets/mediapipe/wasm/vision_wasm_internal.wasm?url';
import basicLoader from './assets/mediapipe/wasm/vision_wasm_nosimd_internal.js?url';
import basicBinary from './assets/mediapipe/wasm/vision_wasm_nosimd_internal.wasm?url';
import modelAssetPath from './assets/mediapipe/models/pose_landmarker_lite.task?url';

export { modelAssetPath };

// MediaPipe supports explicit filesets when the WASM files have been renamed.
export async function poseFileset(FilesetResolver) {
  return await FilesetResolver.isSimdSupported()
    ? { wasmLoaderPath: simdLoader, wasmBinaryPath: simdBinary }
    : { wasmLoaderPath: basicLoader, wasmBinaryPath: basicBinary };
}
