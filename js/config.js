/*
 * A.EYE showcase settings.
 * The face tracker (MediaPipe) loads from public CDNs by default. For a venue with weak
 * Wi-Fi, download the three files listed in README.md into /vendor and use the local paths.
 * Paths without "http" are relative to the page.
 */
window.AEYE_CONFIG = {
  mediapipe: {
    bundle: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs",
    wasm:   "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm",
    model:  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
    // Offline version:
    // bundle: "vendor/vision_bundle.mjs", wasm: "vendor/wasm", model: "vendor/face_landmarker.task"
  },
  timeScaleDefault: 0.5   // 0.5 = timers run twice as fast as the real system (demo speed)
};
