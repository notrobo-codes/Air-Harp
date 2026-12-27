/* eslint-disable no-restricted-globals */
/**
 * Hand tracking worker.
 *
 * MediaPipe's HandLandmarker runs synchronously and, on the CPU delegate,
 * also reads pixels back from the GPU. Keeping it on the main thread blocked
 * rendering and input for tens of milliseconds per frame, which is what made
 * the harp stutter. Running it here keeps the main thread free for drawing
 * at display refresh rate.
 *
 * This is a classic worker (not a module worker) on purpose: MediaPipe's
 * runtime loads its WASM glue with importScripts(), which only works in
 * classic workers. The vision bundle itself is an ES module and is pulled
 * in with a dynamic import().
 */

let handLandmarker = null;
let lastTimestamp = 0;

async function initTracker(message) {
  const { FilesetResolver, HandLandmarker } = await import(message.bundleUrl);
  const vision = await FilesetResolver.forVisionTasks(message.wasmRoot);

  handLandmarker = await HandLandmarker.createFromOptions(vision, {
    // CPU/WASM avoids GPU readback stalls in browsers and is fast enough
    // for two hands at video rate.
    baseOptions: {
      modelAssetPath: message.modelUrl,
      delegate: "CPU",
    },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.55,
    minTrackingConfidence: 0.5,
  });
}

self.onmessage = async (event) => {
  const message = event.data;
  if (!message || typeof message !== "object") return;

  if (message.type === "init") {
    try {
      await initTracker(message);
      self.postMessage({ type: "ready" });
    } catch (error) {
      self.postMessage({
        type: "init-error",
        message: String(error?.message ?? error),
      });
    }
    return;
  }

  if (message.type === "frame") {
    let { timestamp } = message;
    const { bitmap, epoch } = message;

    try {
      if (!handLandmarker) throw new Error("Hand tracker is not ready.");

      // MediaPipe requires strictly increasing timestamps.
      if (!(timestamp > lastTimestamp)) timestamp = lastTimestamp + 1;
      lastTimestamp = timestamp;

      const result = handLandmarker.detectForVideo(bitmap, timestamp);
      const hands = (result?.landmarks ?? []).map((landmarks, index) => ({
        handedness:
          result.handedness?.[index]?.[0]?.categoryName ?? `hand${index}`,
        landmarks: landmarks.map((point) => [point.x, point.y]),
      }));

      self.postMessage({ type: "result", epoch, hands });
    } catch (error) {
      self.postMessage({
        type: "error",
        message: String(error?.message ?? error),
      });
    } finally {
      bitmap?.close?.();
    }
  }
};
