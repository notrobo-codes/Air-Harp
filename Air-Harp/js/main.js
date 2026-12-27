import { HarpSynth } from "./audio.js";
import {
  HARP_NOTES,
  KEY_TO_STRING,
  buildStrings,
  findStringCrossings,
  xAtY,
} from "./harp.js";

const TAU = Math.PI * 2;
const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

const dom = {
  stage: document.querySelector("#stage"),
  canvas: document.querySelector("#scene"),
  camera: document.querySelector("#camera"),
  startScreen: document.querySelector("#start-screen"),
  beginButton: document.querySelector("#begin-button"),
  beginLabel: document.querySelector(".begin-label"),
  startStatus: document.querySelector("#start-status"),
  statusPill: document.querySelector("#status-pill"),
  statusText: document.querySelector("#status-text"),
  cameraButton: document.querySelector("#camera-button"),
  soundButton: document.querySelector("#sound-button"),
  helpButton: document.querySelector("#help-button"),
  helpDialog: document.querySelector("#help-dialog"),
  helpClose: document.querySelector("#help-close"),
  toast: document.querySelector("#toast"),
  hint: document.querySelector("#hint"),
  brand: document.querySelector("#brand"),
};

const ctx = dom.canvas.getContext("2d", { alpha: true });
const audio = new HarpSynth();
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const state = {
  live: false,
  starting: false,
  pointerMode: false,
  liveAt: 0,
  width: window.innerWidth,
  height: window.innerHeight,
  dpr: 1,
  strings: [],
  hands: 0,
  handReady: false,
  handWorkerReady: false,
  handBusy: false,
  trackerLoading: false,
  trackerCrashing: false,
  cameraBusy: false,
  cameraEpoch: 0,
  cameraStream: null,
  lastHandSeen: 0,
  lastDetection: 0,
  lastFrameAt: 0,
  lastVideoTime: -1,
  lastPluck: null,
  hasPlayed: false,
  currentStatus: "",
  currentStatusMode: "",
  mousePoint: null,
  reducedMotion: reducedMotion.matches,
  pointerSamples: 0,
  crossingsSeen: 0,
  resizeCount: 0,
};

const visuals = {
  plucks: [],
  particles: [],
  ripples: [],
  flashes: [],
  dust: [],
};

// Pre-rendered drawing resources. Everything expensive (blurred string glows,
// gradients, labels, pointer rings) is built once per resize and then blitted.
const sprites = {
  glows: [],
  gradients: [],
  paths: [],
  staticLayer: null,
  tip: null,
  pointer: null,
};

// Adaptive render resolution: if frames start running long, the canvas backing
// store is scaled down (CSS size stays the same) so the stage keeps up.
const quality = {
  scale: 1,
  ema: 0,
  last: 0,
  slowSince: 0,
  fastSince: 0,
  cooldownUntil: 0,
  changes: 0,
};

const MAX_CANVAS_PIXELS = 2_600_000;

const pointerStates = new Map();
const stringCooldowns = new Map();
const trails = new Map();
const handVisuals = new Map();

let handLandmarker = null;
let handWorker = null;
let toastTimer = 0;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - clamp(t, 0, 1), 3);
}

function mod(value, length) {
  return ((value % length) + length) % length;
}

function tint(index, alpha = 1) {
  const t = HARP_NOTES.length > 1 ? index / (HARP_NOTES.length - 1) : 0;
  const r = Math.round(243 + (143 - 243) * t);
  const g = Math.round(199 + (244 - 199) * t);
  const b = Math.round(122 + (220 - 122) * t);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/* --------------------------------------------------------------------------
   Setup
   -------------------------------------------------------------------------- */

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;

  state.resizeCount += 1;
  state.width = width;
  state.height = height;
  state.strings = buildStrings(width, height);

  buildStringSprites();
  applyCanvasScale();
  makeDust();
  pointerStates.clear();
  stringCooldowns.clear();
}

/** Effective backing-store scale: device pixel ratio, capped by a pixel budget
 *  and by the adaptive quality controller. */
function targetCanvasScale() {
  const device = Math.min(window.devicePixelRatio || 1, 2) * quality.scale;
  const pixels = state.width * state.height * device * device;
  const capped =
    pixels > MAX_CANVAS_PIXELS
      ? device * Math.sqrt(MAX_CANVAS_PIXELS / pixels)
      : device;
  return Math.max(0.5, Math.min(capped, 2));
}

function applyCanvasScale() {
  const scale = targetCanvasScale();
  state.dpr = scale;
  dom.canvas.width = Math.max(1, Math.floor(state.width * scale));
  dom.canvas.height = Math.max(1, Math.floor(state.height * scale));
  dom.canvas.style.width = `${state.width}px`;
  dom.canvas.style.height = `${state.height}px`;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  buildStaticLayer(scale);
}

function makeRingSprite(strokeColor, glowColor) {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) return null;

  const c = size / 2;
  const halo = g.createRadialGradient(c, c, 2, c, c, 30);
  halo.addColorStop(0, "rgba(255, 226, 160, 0.3)");
  halo.addColorStop(0.5, "rgba(255, 226, 160, 0.07)");
  halo.addColorStop(1, "rgba(255, 226, 160, 0)");
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);

  g.strokeStyle = strokeColor;
  g.lineWidth = 1.8;
  g.shadowColor = glowColor;
  g.shadowBlur = 10;
  g.beginPath();
  g.arc(c, c, 12.5, 0, TAU);
  g.stroke();

  g.shadowBlur = 0;
  g.fillStyle = "rgba(255, 240, 203, 0.95)";
  g.beginPath();
  g.arc(c, c, 2.5, 0, TAU);
  g.fill();
  return canvas;
}

/** Rebuild the per-string gradients, straight paths and soft glow sprites. */
function buildStringSprites() {
  sprites.glows = [];
  sprites.gradients = [];
  sprites.paths = [];

  for (const string of state.strings) {
    const gradient = ctx.createLinearGradient(0, string.top, 0, string.bottom);
    gradient.addColorStop(0, tint(string.index, 0));
    gradient.addColorStop(0.08, tint(string.index, 0.28));
    gradient.addColorStop(0.36, tint(string.index, 1));
    gradient.addColorStop(0.8, tint(string.index, 0.55));
    gradient.addColorStop(1, tint(string.index, 0.08));
    sprites.gradients[string.index] = gradient;

    const path = new Path2D();
    path.moveTo(string.xTop, string.top);
    path.lineTo(string.xBottom, string.bottom);
    sprites.paths[string.index] = path;

    // The blurry glow is rendered once at CSS resolution into its own small
    // canvas. Blitted each frame it looks identical to a live shadowBlur
    // stroke, at a fraction of the cost.
    const pad = 44;
    const x0 = Math.min(string.xTop, string.xBottom) - pad;
    const y0 = string.top - pad;
    const w = Math.ceil(Math.abs(string.xBottom - string.xTop) + pad * 2);
    const h = Math.ceil(string.bottom - string.top + pad * 2);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d");
    if (!g) continue;

    const lineGradient = g.createLinearGradient(0, pad, 0, h - pad);
    lineGradient.addColorStop(0, tint(string.index, 0));
    lineGradient.addColorStop(0.1, tint(string.index, 0.35));
    lineGradient.addColorStop(0.4, tint(string.index, 1));
    lineGradient.addColorStop(0.82, tint(string.index, 0.55));
    lineGradient.addColorStop(1, tint(string.index, 0.05));

    g.lineCap = "round";
    g.beginPath();
    g.moveTo(string.xTop - x0, string.top - y0);
    g.lineTo(string.xBottom - x0, string.bottom - y0);
    g.strokeStyle = lineGradient;
    g.lineWidth = 2.4;
    g.shadowColor = tint(string.index, 0.85);
    g.shadowBlur = 18;
    g.stroke();
    g.shadowBlur = 0;
    g.lineWidth = 1;
    g.strokeStyle = tint(string.index, 0.55);
    g.stroke();

    sprites.glows[string.index] = { canvas, x: x0, y: y0, w, h };
  }
}

/** Tuning pins and note labels, drawn once per resize / scale change. */
function buildStaticLayer(scale) {
  const layer = document.createElement("canvas");
  layer.width = Math.max(1, Math.floor(state.width * scale));
  layer.height = Math.max(1, Math.floor(state.height * scale));
  const g = layer.getContext("2d");
  if (!g) {
    sprites.staticLayer = null;
    return;
  }

  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.textAlign = "center";
  g.textBaseline = "top";
  const labelSize = state.width >= 1000 ? 12 : 10;
  g.font = `500 ${labelSize}px "Manrope", sans-serif`;

  for (const string of state.strings) {
    g.fillStyle = tint(string.index, 0.3);
    g.beginPath();
    g.arc(string.xTop, string.top, 1.35, 0, TAU);
    g.fill();
    g.beginPath();
    g.arc(string.xBottom, string.bottom, 1.35, 0, TAU);
    g.fill();

    const labelY = Math.min(string.bottom + 17, state.height - 48);
    g.fillStyle = tint(string.index, 0.5);
    g.fillText(string.name, string.xBottom, labelY);
  }

  sprites.staticLayer = layer;
}

function makeDust() {
  const count = state.reducedMotion ? 20 : Math.round(clamp(state.width / 25, 28, 56));
  visuals.dust = Array.from({ length: count }, (_, index) => ({
    x: Math.random() * state.width,
    y: Math.random() * state.height,
    radius: 0.5 + Math.random() * 1.35,
    speed: 1.2 + Math.random() * 4.8,
    drift: 0.16 + Math.random() * 0.55,
    phase: Math.random() * TAU,
    alpha: 0.08 + Math.random() * 0.22,
    warm: index % 5 !== 0,
  }));
}

function setStatus(text, mode = "idle") {
  if (text === state.currentStatus && mode === state.currentStatusMode) return;
  state.currentStatus = text;
  state.currentStatusMode = mode;
  dom.statusText.textContent = text;
  dom.statusPill.dataset.mode = mode;
  dom.statusPill.title = text;
}

function syncSoundButton() {
  const muted = audio.muted;
  document.body.classList.toggle("is-muted", muted);
  dom.soundButton.setAttribute("aria-pressed", String(muted));
  dom.soundButton.setAttribute("aria-label", muted ? "Unmute sound" : "Mute sound");
  dom.soundButton.title = muted ? "Unmute sound" : "Mute sound";
}

function toast(message, duration = 4800) {
  window.clearTimeout(toastTimer);
  dom.toast.textContent = message;
  dom.toast.classList.add("show");
  toastTimer = window.setTimeout(() => dom.toast.classList.remove("show"), duration);
}

function updateHint() {
  if (!dom.hint) return;
  dom.hint.textContent = state.cameraStream
    ? "Sweep a fingertip through the strings"
    : "Drag across the strings to play";
}

function syncCameraUi(active) {
  document.body.classList.toggle("has-camera", active);
  dom.cameraButton.classList.toggle("is-off", !active);
  dom.cameraButton.setAttribute("aria-label", active ? "Pause camera" : "Enable camera");
  dom.cameraButton.title = active ? "Pause camera" : "Enable camera";
  updateHint();
}

function hasHandTracker() {
  return Boolean(handLandmarker || state.handWorkerReady);
}

/* --------------------------------------------------------------------------
   Start / camera / hand tracking
   -------------------------------------------------------------------------- */

async function handleBegin() {
  if (state.live || state.starting) return;

  state.starting = true;
  dom.beginButton.disabled = true;
  dom.beginLabel.textContent = "Tuning the air";
  dom.startStatus.textContent = "Requesting camera and starting sound…";
  dom.startStatus.classList.remove("is-error");

  const audioPromise = audio
    .init()
    .then(() => true)
    .catch((error) => {
      console.error("Audio could not start:", error);
      return false;
    });

  const cameraPromise = openCamera();
  const [audioOK, cameraResult] = await Promise.all([audioPromise, cameraPromise]);

  syncSoundButton();

  syncCameraUi(cameraResult.ok);

  if (cameraResult.ok) {
    state.pointerMode = false;
  } else {
    state.pointerMode = true;
    setStatus("Pointer mode", "pointer");
  }

  state.live = true;
  state.liveAt = performance.now();
  state.lastHandSeen = state.liveAt;
  quality.ema = 0;
  quality.last = state.liveAt;
  dom.stage.inert = false;
  dom.stage.focus({ preventScroll: true });
  document.body.classList.add("is-live");
  dom.startScreen.classList.add("is-hidden");
  dom.startScreen.inert = true;
  window.setTimeout(() => {
    dom.startScreen.hidden = true;
  }, 1200);

  resize();

  if (cameraResult.ok) {
    setStatus("Loading hands", "waiting");
    void loadHandTracker();
  } else {
    toast(cameraResult.message, 7000);
  }

  if (!audioOK) {
    toast("Sound could not start. Check your browser’s audio permissions, then reload.", 7000);
  } else {
    setStatus(
      cameraResult.ok ? "Loading hands" : "Pointer mode",
      cameraResult.ok ? "waiting" : "pointer",
    );
  }
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    return {
      ok: false,
      message: "This browser cannot open a camera. Drag, touch or use keys 1–0 to play.",
    };
  }

  stopCamera();

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: "user",
        width: { ideal: 1280 },
        height: { ideal: 720 },
        // 30 fps is plenty for hand tracking and halves camera power / decode
        // cost on webcams that would otherwise stream at 60 fps.
        frameRate: { ideal: 30, max: 30 },
      },
    });

    dom.camera.srcObject = stream;

    await new Promise((resolve, reject) => {
      if (dom.camera.readyState >= 1) {
        resolve();
        return;
      }
      const timeout = window.setTimeout(() => {
        reject(new Error("Camera took too long to start."));
      }, 8000);
      dom.camera.addEventListener(
        "loadedmetadata",
        () => {
          window.clearTimeout(timeout);
          resolve();
        },
        { once: true },
      );
    });

    await dom.camera.play();
    state.cameraStream = stream;

    const track = stream.getVideoTracks()[0];
    if (track) {
      track.addEventListener("ended", () => {
        if (!state.cameraStream) return;
        stopCamera();
        state.pointerMode = true;
        syncCameraUi(false);
        setStatus("Pointer mode", "pointer");
        toast("The camera stopped. Drag or use keys 1–0, or press the camera button to restart.");
      });
    }

    return { ok: true };
  } catch (error) {
    console.warn("Camera unavailable:", error);
    if (dom.camera.srcObject) {
      for (const track of dom.camera.srcObject.getTracks()) track.stop();
      dom.camera.srcObject = null;
    }
    return { ok: false, message: cameraErrorMessage(error) };
  }
}

function stopCamera() {
  state.cameraEpoch += 1;
  state.handBusy = false;
  state.lastFrameAt = 0;

  if (state.cameraStream) {
    for (const track of state.cameraStream.getTracks()) track.stop();
  }
  state.cameraStream = null;
  state.lastVideoTime = -1;
  if (dom.camera.srcObject) dom.camera.srcObject = null;
  document.body.classList.remove("has-camera");

  for (const key of pointerStates.keys()) {
    if (key.startsWith("hand-")) pointerStates.delete(key);
  }
  for (const key of trails.keys()) {
    if (key.startsWith("hand-")) trails.delete(key);
  }
  handVisuals.clear();
  state.hands = 0;
  updateHint();
}

function cameraErrorMessage(error) {
  switch (error?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access is blocked. Allow it in your browser, then press the camera button. You can also drag across the strings.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found. Pointer mode is ready — drag across the strings or use keys 1–0.";
    case "NotReadableError":
      return "The camera is busy in another app. Close it, then press the camera button to try again.";
    default:
      return "The camera could not start. Pointer mode is ready — drag across the strings or use keys 1–0.";
  }
}

function trackerUrls() {
  return {
    bundleUrl: new URL("../vendor/vision_bundle.mjs", import.meta.url).href,
    wasmRoot: new URL("../vendor/wasm", import.meta.url).href,
    modelUrl: new URL("../vendor/hand_landmarker.task", import.meta.url).href,
  };
}

function handTrackerOptions(modelUrl) {
  return {
    // CPU/WASM avoids GPU readback stalls in browsers and is fast enough
    // for two hands at video rate.
    baseOptions: {
      modelAssetPath: modelUrl,
      delegate: "CPU",
    },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.55,
    minTrackingConfidence: 0.5,
  };
}

function terminateHandWorker() {
  if (handWorker) {
    handWorker.onmessage = null;
    handWorker.onerror = null;
    handWorker.onmessageerror = null;
    handWorker.terminate();
  }
  handWorker = null;
  state.handWorkerReady = false;
  state.handBusy = false;
}

/**
 * Start MediaPipe inside a worker. Resolves once the model is loaded.
 * Frames are captured on the main thread (as downscaled ImageBitmaps) and
 * sent over only when the worker is idle, so slow machines simply get fewer
 * inference ticks instead of a growing backlog of stale frames.
 */
function startHandWorker() {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL("./hand-worker.js", import.meta.url));
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timeout);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };
    const timeout = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Hand tracking worker timed out while loading."));
    }, 30000);

    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    worker.onmessage = (event) => {
      const message = event.data;
      if (!message || typeof message !== "object") return;

      if (message.type === "ready") {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        handWorker = worker;
        state.handWorkerReady = true;
        state.handBusy = false;
        state.pointerMode = !state.cameraStream;
        resolve();
        return;
      }

      if (message.type === "result") {
        if (message.epoch !== state.cameraEpoch) return;
        state.handBusy = false;
        if (state.cameraStream && state.handWorkerReady && !document.hidden) {
          applyHandDetection(message.hands ?? [], performance.now());
        }
        return;
      }

      if (message.type === "init-error") {
        fail(new Error(message.message || "Hand tracking worker failed to start."));
        return;
      }

      if (message.type === "error") {
        console.error("Hand inference failed in worker:", message.message);
        void handleTrackerCrash();
      }
    };

    worker.onerror = (event) => {
      const error = new Error(event?.message || "Hand tracking worker crashed.");
      if (!settled) {
        fail(error);
      } else {
        console.error("Hand tracking worker error:", error);
        void handleTrackerCrash();
      }
    };

    worker.onmessageerror = () => fail(new Error("Hand tracking worker message error."));

    worker.postMessage({ type: "init", ...trackerUrls() });
  });
}

/** Main-thread fallback for browsers where the worker cannot run MediaPipe. */
async function startMainThreadTracker() {
  if (handLandmarker) return;
  const { bundleUrl, wasmRoot, modelUrl } = trackerUrls();
  const { FilesetResolver, HandLandmarker } = await import(bundleUrl);
  const vision = await FilesetResolver.forVisionTasks(wasmRoot);
  handLandmarker = await HandLandmarker.createFromOptions(
    vision,
    handTrackerOptions(modelUrl),
  );
}

async function handleTrackerCrash() {
  if (state.trackerCrashing) return;
  state.trackerCrashing = true;
  terminateHandWorker();
  state.handReady = false;

  try {
    await startMainThreadTracker();
    state.handReady = true;
    state.pointerMode = !state.cameraStream;
    if (state.cameraStream) {
      setStatus("Show your hand", "waiting");
    }
  } catch (error) {
    console.error("Hand tracking stopped:", error);
    state.handReady = false;
    state.pointerMode = true;
    setStatus("Pointer mode", "pointer");
    toast("Hand tracking stopped. Drag or use keys 1–0 to keep playing.", 6500);
  } finally {
    state.trackerCrashing = false;
    updateHint();
  }
}

async function loadHandTracker() {
  if (state.trackerLoading || hasHandTracker()) return;
  state.trackerLoading = true;
  setStatus("Loading hands", "waiting");

  let ok = false;
  const canUseWorker =
    typeof Worker === "function" && typeof createImageBitmap === "function";

  try {
    if (canUseWorker) {
      try {
        await startHandWorker();
        ok = true;
      } catch (error) {
        console.warn("Worker hand tracking unavailable, using main thread:", error);
        terminateHandWorker();
      }
    }
    if (!ok) {
      await startMainThreadTracker();
      ok = true;
    }
  } catch (error) {
    console.error("Hand tracking could not start:", error);
  } finally {
    state.trackerLoading = false;
  }

  if (ok) {
    state.handReady = true;
    state.pointerMode = !state.cameraStream;
    if (state.cameraStream) {
      setStatus("Show your hand", "waiting");
      toast("Hand tracking is ready. Sweep a fingertip through the strings.", 4200);
    } else {
      setStatus("Camera paused", "pointer");
    }
  } else {
    state.handReady = false;
    state.pointerMode = true;
    setStatus("Pointer mode", "pointer");
    toast("Hand tracking could not load. Drag or use keys 1–0 instead.", 7000);
  }
  updateHint();
}

async function handleCameraButton() {
  if (!state.live || state.cameraBusy) return;
  state.cameraBusy = true;

  try {
    if (state.cameraStream) {
      stopCamera();
      state.pointerMode = true;
      syncCameraUi(false);
      setStatus("Camera paused", "pointer");
      toast("Camera paused. Drag across the strings, or press the camera button to resume.");
      return;
    }

    setStatus("Opening camera", "waiting");
    const result = await openCamera();

    if (!result.ok) {
      setStatus("Pointer mode", "pointer");
      syncCameraUi(false);
      toast(result.message, 6500);
      return;
    }

    syncCameraUi(true);

    if (hasHandTracker()) {
      state.pointerMode = false;
      setStatus("Show your hand", "waiting");
    } else {
      void loadHandTracker();
    }
  } finally {
    state.cameraBusy = false;
  }
}

/* --------------------------------------------------------------------------
   Hand inference
   -------------------------------------------------------------------------- */

function mapVideoPoint(landmark) {
  const width = state.width;
  const height = state.height;
  const videoWidth = dom.camera.videoWidth || 1280;
  const videoHeight = dom.camera.videoHeight || 720;
  const scale = Math.max(width / videoWidth, height / videoHeight);
  const drawnWidth = videoWidth * scale;
  const drawnHeight = videoHeight * scale;
  const offsetX = (width - drawnWidth) / 2;
  const offsetY = (height - drawnHeight) / 2;

  return {
    x: offsetX + (1 - landmark.x) * drawnWidth,
    y: offsetY + landmark.y * drawnHeight,
  };
}

function pumpHands(now) {
  if (!state.cameraStream) return;
  if (dom.helpDialog.open) return;

  if (state.handWorkerReady) {
    pumpWorkerHands(now);
  } else if (handLandmarker) {
    detectHandsMain(now);
  }
}

/** Capture a downscaled video frame and hand it to the worker when idle. */
function pumpWorkerHands(now) {
  if (state.handBusy || !handWorker) return;
  if (now - state.lastFrameAt < 30) return;
  if (dom.camera.readyState < 2 || !dom.camera.videoWidth) return;
  if (dom.camera.currentTime === state.lastVideoTime) return;

  state.lastVideoTime = dom.camera.currentTime;
  state.lastFrameAt = now;
  state.handBusy = true;

  const epoch = state.cameraEpoch;
  const videoWidth = dom.camera.videoWidth;
  const videoHeight = dom.camera.videoHeight;
  // MediaPipe resizes every frame to a small square internally; sending a
  // 640px-wide copy cuts texture upload / readback cost without affecting
  // accuracy. Only one dimension is given so the aspect ratio is preserved.
  const resizeWidth = Math.min(640, videoWidth);

  // Wrapped in a resolved promise so browsers that reject the resize options
  // (or throw synchronously) still fall back to a full-size frame.
  Promise.resolve()
    .then(() => createImageBitmap(dom.camera, { resizeWidth, resizeQuality: "low" }))
    .catch(() => createImageBitmap(dom.camera))
    .then((bitmap) => {
      if (!handWorker || epoch !== state.cameraEpoch) {
        bitmap.close?.();
        if (epoch === state.cameraEpoch) state.handBusy = false;
        return;
      }
      handWorker.postMessage(
        { type: "frame", bitmap, timestamp: performance.now(), epoch },
        [bitmap],
      );
    })
    .catch((error) => {
      console.warn("Could not capture a camera frame:", error);
      if (epoch === state.cameraEpoch) state.handBusy = false;
    });
}

/** Main-thread fallback inference (only used if the worker is unavailable). */
function detectHandsMain(now) {
  if (!handLandmarker) return;
  if (now - state.lastDetection < 30) return;
  if (dom.camera.readyState < 2 || !dom.camera.videoWidth) return;
  if (dom.camera.currentTime === state.lastVideoTime) return;

  state.lastVideoTime = dom.camera.currentTime;
  state.lastDetection = now;

  let result;
  try {
    result = handLandmarker.detectForVideo(dom.camera, now);
  } catch (error) {
    console.error("Hand inference failed:", error);
    handLandmarker = null;
    state.handReady = false;
    state.pointerMode = true;
    setStatus("Pointer mode", "pointer");
    toast("Hand tracking stopped. Drag or use keys 1–0 to keep playing.", 6500);
    updateHint();
    return;
  }

  const hands = (result?.landmarks ?? []).map((landmarks, index) => ({
    handedness: result.handedness?.[index]?.[0]?.categoryName ?? `hand${index}`,
    landmarks: landmarks.map((point) => [point.x, point.y]),
  }));
  applyHandDetection(hands, now);
}

/** Shared result handling for both the worker and the main-thread fallback. */
function applyHandDetection(rawHands, now) {
  const seenKeys = new Set();

  rawHands.forEach((hand, handIndex) => {
    let handedness = hand.handedness || `hand${handIndex}`;
    let key = `hand-${handedness}`;
    if (seenKeys.has(key)) key += `-${handIndex}`;
    seenKeys.add(key);

    const points = hand.landmarks.map(([x, y]) => mapVideoPoint({ x, y }));
    const tip = points[8];
    if (!tip) return;

    handVisuals.set(key, {
      points,
      tip,
      seen: now,
      handedness,
    });

    addTrail(key, tip.x, tip.y, now);
    trackPointer(key, tip.x, tip.y, now);
  });

  for (const key of [...handVisuals.keys()]) {
    if (!seenKeys.has(key)) {
      handVisuals.delete(key);
      pointerStates.delete(key);
      trails.delete(key);
    }
  }

  state.hands = rawHands.length;
  state.lastHandSeen = rawHands.length ? now : state.lastHandSeen;

  if (rawHands.length) {
    setStatus(
      rawHands.length === 1 ? "One hand in play" : "Two hands in play",
      "live",
    );
  } else if (state.handReady && now - state.lastHandSeen > 900) {
    setStatus("Show your hand", "waiting");
  }
}

/* --------------------------------------------------------------------------
   Gesture tracking and plucking
   -------------------------------------------------------------------------- */

function addTrail(key, x, y, now) {
  let points = trails.get(key);
  if (!points) {
    points = [];
    trails.set(key, points);
  }
  points.push({ x, y, t: now });
  if (points.length > 28) points.splice(0, points.length - 28);
}

function trackPointer(key, x, y, now) {
  if (dom.helpDialog.open) {
    pointerStates.delete(key);
    return;
  }

  state.pointerSamples += 1;
  const previous = pointerStates.get(key);

  if (!previous) {
    pointerStates.set(key, { x, y, t: now });
    return;
  }

  const dt = now - previous.t;
  if (dt <= 1) return;
  if (dt > 450) {
    pointerStates.set(key, { x, y, t: now });
    return;
  }

  const dx = x - previous.x;
  const dy = y - previous.y;

  // Ignore implausible tracking teleports rather than strumming every string.
  if (Math.hypot(dx, dy) > state.width * 0.5) {
    pointerStates.set(key, { x, y, t: now });
    return;
  }

  const crossings = findStringCrossings(
    state.strings,
    previous,
    { x, y },
    { minStep: 2, horizontalBias: 0.55 },
  );

  const speed = Math.hypot(dx, dy) / (dt / 1000);
  state.crossingsSeen += crossings.length;

  for (const crossing of crossings) {
    const cooldownKey = `${key}:${crossing.index}`;
    const lastHit = stringCooldowns.get(cooldownKey);
    if (lastHit) {
      if (now - lastHit.at < 55) continue;
      // Require a little travel away from the string before it can ring
      // again. This keeps a resting, jittery fingertip from retriggering.
      if (Math.abs(x - lastHit.x) < 10) continue;
    }
    stringCooldowns.set(cooldownKey, { at: now, x });

    const velocity = 0.34 + clamp((speed - 80) / 1800, 0, 1) * 0.66;
    triggerPluck(
      crossing.string,
      velocity,
      crossing.crossingX,
      crossing.crossingY,
      key.startsWith("hand-") ? "hand" : "pointer",
    );
  }

  pointerStates.set(key, { x, y, t: now });
}

function triggerPluck(string, velocity, x, y, source = "pointer") {
  if (!state.live) return;

  const strength = clamp(velocity, 0, 1);
  const pan = clamp((x / state.width - 0.5) * 1.6, -0.8, 0.8);
  const now = performance.now();

  audio.play(string.midi, strength, pan);

  state.lastPluck = {
    note: string.name,
    midi: string.midi,
    velocity: strength,
    source,
    at: now,
  };

  visuals.plucks.push({
    index: string.index,
    t0: now,
    strength,
    phase: Math.random() * TAU,
  });

  visuals.ripples.push({
    x,
    y,
    t0: now,
    strength,
  });

  visuals.flashes.push({
    x,
    y,
    text: string.name,
    t0: now,
    strength,
  });

  const particleCount = state.reducedMotion ? 3 : Math.round(5 + strength * 8);
  for (let i = 0; i < particleCount; i += 1) {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.8;
    const speed = 22 + Math.random() * (55 + strength * 125);
    visuals.particles.push({
      x: x + (Math.random() - 0.5) * 4,
      y: y + (Math.random() - 0.5) * 8,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: 0.7 + Math.random() * 1.8,
      t0: now,
      life: 0.55 + Math.random() * 0.55,
      warm: i % 3 !== 0,
    });
  }

  if (!state.hasPlayed) {
    state.hasPlayed = true;
    document.body.classList.add("has-played");
  }
}

function setupPointers() {
  window.addEventListener("pointerdown", (event) => {
    if (!state.live) return;
    if (event.target instanceof Element && event.target.closest("button, a, dialog")) {
      return;
    }
    if (audio.ctx?.state === "suspended") void audio.ctx.resume();
  });

  window.addEventListener("pointermove", (event) => {
    if (!state.live) return;
    if (dom.helpDialog.open) return;
    if (event.target instanceof Element && event.target.closest("button, a, dialog")) {
      if (event.pointerType === "mouse") {
        state.mousePoint = null;
        pointerStates.delete("mouse");
      }
      return;
    }

    const now = performance.now();
    const x = event.clientX;
    const y = event.clientY;

    if (event.pointerType === "mouse") {
      state.mousePoint = { x, y };
      addTrail("mouse", x, y, now);
      trackPointer("mouse", x, y, now);
    } else {
      const key = `touch-${event.pointerId}`;
      addTrail(key, x, y, now);
      trackPointer(key, x, y, now);
    }
  });

  const clearTouch = (event) => {
    const key = `touch-${event.pointerId}`;
    pointerStates.delete(key);
    trails.delete(key);
  };

  window.addEventListener("pointerup", clearTouch);
  window.addEventListener("pointercancel", clearTouch);

  document.addEventListener("mouseleave", () => {
    state.mousePoint = null;
    pointerStates.delete("mouse");
    trails.delete("mouse");
  });

  window.addEventListener("blur", () => {
    pointerStates.clear();
    state.mousePoint = null;
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      pointerStates.clear();
      state.mousePoint = null;
    } else {
      state.lastVideoTime = -1;
    }
  });
}

function setupKeyboard() {
  window.addEventListener("keydown", (event) => {
    if (!state.live || event.repeat) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (dom.helpDialog.open) return;

    if (event.key === "m" || event.key === "M") {
      event.preventDefault();
      void toggleSound();
      return;
    }

    // Fall back to the physical digit key so layouts like AZERTY work too.
    let index = KEY_TO_STRING[event.key];
    if (index === undefined && event.code) {
      const match = /^(?:Digit|Numpad)(\d)$/.exec(event.code);
      if (match) index = KEY_TO_STRING[match[1]];
    }
    if (index === undefined) return;

    event.preventDefault();
    const string = state.strings[index];
    if (!string) return;
    const y = string.top + (string.bottom - string.top) * 0.58;
    triggerPluck(string, 0.72, xAtY(string, y), y, "keyboard");
  });
}

async function toggleSound() {
  if (!audio.ready) {
    try {
      await audio.init();
    } catch (error) {
      console.error(error);
      toast("Sound is unavailable in this browser.", 5000);
      return;
    }
  } else if (audio.ctx?.state === "suspended") {
    try {
      await audio.ctx.resume();
    } catch (error) {
      console.warn("Audio could not resume:", error);
    }
  }
  audio.toggleMute();
  syncSoundButton();
}

/* --------------------------------------------------------------------------
   Rendering
   -------------------------------------------------------------------------- */

function cull(now) {
  visuals.plucks = visuals.plucks.filter((pluck) => now - pluck.t0 < 2400);
  visuals.particles = visuals.particles.filter((particle) => now - particle.t0 < particle.life * 1000);
  visuals.ripples = visuals.ripples.filter((ripple) => now - ripple.t0 < 1000);
  visuals.flashes = visuals.flashes.filter((flash) => now - flash.t0 < 1100);

  for (const [key, points] of trails) {
    if (!points.length || now - points[points.length - 1].t > 500) {
      trails.delete(key);
    }
  }

  for (const [key, hand] of handVisuals) {
    if (now - hand.seen > 700) handVisuals.delete(key);
  }
}

function drawDust(now) {
  const time = now * 0.001;

  for (const mote of visuals.dust) {
    const y = mod(mote.y - time * mote.speed, state.height + 60) - 30;
    const x = mote.x + Math.sin(time * mote.drift + mote.phase) * 16;
    const twinkle = 0.55 + 0.45 * Math.sin(time * 1.1 + mote.phase);
    const alpha = mote.alpha * twinkle;
    const color = mote.warm ? "243, 199, 122" : "143, 244, 220";
    ctx.beginPath();
    ctx.fillStyle = `rgba(${color}, ${alpha})`;
    ctx.arc(x, y, mote.radius, 0, TAU);
    ctx.fill();
  }
}

function stringEnergy(index, now) {
  let energy = 0;
  for (const pluck of visuals.plucks) {
    if (pluck.index !== index) continue;
    const age = (now - pluck.t0) / 1000;
    if (age > 2.4) continue;
    energy = Math.max(energy, Math.exp(-age * 2.7) * pluck.strength);
  }
  return energy;
}

function traceString(string, now) {
  const path = new Path2D();
  const segments = state.reducedMotion ? 8 : 22;
  const relevant = visuals.plucks.filter((pluck) => pluck.index === string.index);
  const time = now / 1000;
  const amplitude = state.reducedMotion ? 4 : 9;

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const y = string.top + (string.bottom - string.top) * t;
    let offset = 0;

    for (const pluck of relevant) {
      const age = time - pluck.t0 / 1000;
      if (age > 2.4) continue;
      const envelope = Math.exp(-age * 2.85) * pluck.strength;
      const wave = Math.sin(age * 54 - t * 9 + pluck.phase);
      offset += wave * envelope * amplitude * Math.sin(Math.PI * t);
    }

    const x = xAtY(string, y) + offset;
    if (i === 0) path.moveTo(x, y);
    else path.lineTo(x, y);
  }

  return path;
}

function buildPointerSprites() {
  sprites.tip = makeRingSprite(
    "rgba(255, 230, 173, 0.92)",
    "rgba(255, 210, 130, 0.9)",
  );
  sprites.pointer = makeRingSprite(
    "rgba(255, 230, 173, 0.85)",
    "rgba(243, 199, 122, 0.85)",
  );
}

function drawStrings(now) {
  const intro = easeOutCubic((now - state.liveAt) / 1300);
  if (intro <= 0) return;

  // 1. Soft glow sprites (pre-rendered; additive blits are essentially free).
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  for (const string of state.strings) {
    const glow = sprites.glows[string.index];
    if (!glow) continue;
    const energy = stringEnergy(string.index, now);
    ctx.globalAlpha = clamp(0.2 + energy * 0.85, 0, 1) * intro;
    ctx.drawImage(glow.canvas, glow.x, glow.y, glow.w, glow.h);
  }
  ctx.restore();

  // 2. Crisp string cores. Idle strings reuse a cached straight path.
  ctx.save();
  for (const string of state.strings) {
    const energy = stringEnergy(string.index, now);
    const path =
      energy > 0.015 ? traceString(string, now) : sprites.paths[string.index];
    if (!path) continue;

    ctx.globalAlpha = clamp((0.24 + energy * 0.72) * intro, 0, 1);
    ctx.strokeStyle = sprites.gradients[string.index];
    ctx.lineWidth = 1 + energy * 1.1;
    ctx.stroke(path);

    if (energy > 0.06) {
      ctx.globalAlpha = Math.min(1, energy * 0.6 * intro);
      ctx.strokeStyle = tint(string.index, 0.85);
      ctx.lineWidth = 2.2 + energy * 2.2;
      ctx.stroke(path);
    }
  }
  ctx.restore();

  // 3. Tuning pins and note labels (one pre-rendered layer).
  if (sprites.staticLayer) {
    ctx.save();
    ctx.globalAlpha = intro;
    ctx.drawImage(sprites.staticLayer, 0, 0, state.width, state.height);
    ctx.restore();
  }
}

function drawEffects(now, intro) {
  ctx.save();
  ctx.globalCompositeOperation = "lighter";

  for (const ripple of visuals.ripples) {
    const age = (now - ripple.t0) / 1000;
    if (age > 1) continue;
    const alpha = (1 - age) * (1 - age) * 0.26 * ripple.strength;
    const radius = 8 + age * 58;
    ctx.beginPath();
    ctx.strokeStyle = tint(5, alpha);
    ctx.lineWidth = 1;
    ctx.arc(ripple.x, ripple.y, radius, 0, TAU);
    ctx.stroke();
  }

  for (const particle of visuals.particles) {
    const age = (now - particle.t0) / 1000;
    const life = particle.life;
    if (age > life) continue;
    const progress = age / life;
    const x = particle.x + particle.vx * age;
    const y = particle.y + particle.vy * age + 50 * age * age;
    const alpha = (1 - progress) * 0.8;
    const color = particle.warm ? "255, 222, 156" : "159, 246, 225";
    ctx.beginPath();
    ctx.fillStyle = `rgba(${color}, ${alpha})`;
    ctx.arc(x, y, particle.radius * (1 - progress * 0.6), 0, TAU);
    ctx.fill();
  }

  ctx.restore();

  for (const flash of visuals.flashes) {
    const age = (now - flash.t0) / 1000;
    if (age > 1.1) continue;
    const alpha = Math.sin(Math.min(1, age / 0.12) * Math.PI * 0.5) * Math.pow(1 - age / 1.1, 1.8);
    const y = flash.y - 10 - age * 32;
    ctx.save();
    ctx.globalAlpha = alpha * 0.92 * intro;
    ctx.fillStyle = "#ffe6ad";
    ctx.font = 'italic 17px "Instrument Serif", Georgia, serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(243, 199, 122, 0.7)";
    ctx.shadowBlur = 10;
    ctx.fillText(flash.text, flash.x, y);
    ctx.restore();
  }
}

function drawHands(now, intro) {
  const pulse = 0.5 + 0.5 * Math.sin(now * 0.004);

  for (const hand of handVisuals.values()) {
    if (now - hand.seen > 700) continue;
    const fade = clamp(1 - (now - hand.seen) / 700, 0, 1);
    const points = hand.points;

    // Skeleton: one batched stroke instead of 20 shadowed strokes.
    ctx.save();
    ctx.globalAlpha = fade * intro;
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = "rgba(143, 244, 220, 0.3)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [from, to] of HAND_CONNECTIONS) {
      const a = points[from];
      const b = points[to];
      if (!a || !b) continue;
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();

    ctx.fillStyle = "rgba(197, 255, 243, 0.72)";
    ctx.beginPath();
    for (const index of [4, 8, 12, 16, 20]) {
      const point = points[index];
      if (!point) continue;
      const radius = index === 8 ? 2.3 : 1.5;
      ctx.moveTo(point.x + radius, point.y);
      ctx.arc(point.x, point.y, radius, 0, TAU);
    }
    ctx.fill();
    ctx.restore();

    // Fingertip ring: pre-rendered glowing sprite, scaled by the pulse.
    const tip = hand.tip;
    const size = 48 * (1.02 + pulse * 0.14);
    ctx.save();
    ctx.globalAlpha = fade * intro;
    ctx.globalCompositeOperation = "lighter";
    if (sprites.tip) {
      ctx.drawImage(sprites.tip, tip.x - size / 2, tip.y - size / 2, size, size);
    }
    ctx.restore();
  }
}

function drawTrails(now) {
  const cutoff = now - 210;

  for (const [key, points] of trails) {
    while (points.length && points[0].t < cutoff) points.shift();
    if (points.length < 2) continue;

    const hand = key.startsWith("hand-");
    const color = hand ? "143, 244, 220" : "243, 199, 122";

    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";

    for (let i = 1; i < points.length; i += 1) {
      const point = points[i];
      const previous = points[i - 1];
      const age = (now - point.t) / 210;
      const alpha = (1 - age) * (1 - age) * 0.42;
      if (alpha <= 0) continue;
      ctx.strokeStyle = `rgba(${color}, ${alpha})`;
      ctx.lineWidth = 1 + (i / points.length) * 1.4;
      ctx.beginPath();
      ctx.moveTo(previous.x, previous.y);
      ctx.lineTo(point.x, point.y);
      ctx.stroke();
    }

    ctx.restore();
  }
}

function drawPointerSprite(x, y, scale, alpha) {
  if (!sprites.pointer) return;
  const size = 48 * scale;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(sprites.pointer, x - size / 2, y - size / 2, size, size);
  ctx.restore();
}

function drawPointers(now, intro) {
  if (state.mousePoint) {
    const { x, y } = state.mousePoint;
    const inside =
      y >= state.strings[0]?.top - 22 &&
      y <= state.strings[0]?.bottom + 22 &&
      x >= state.strings[0]?.xTop - 30 &&
      x <= state.strings[state.strings.length - 1]?.xBottom + 30;

    drawPointerSprite(x, y, inside ? 0.92 : 0.7, (inside ? 1 : 0.62) * intro);
  }

  for (const [key, point] of pointerStates) {
    if (!key.startsWith("touch-") || now - point.t > 400) continue;
    drawPointerSprite(point.x, point.y, 1.02, 0.95 * intro);
  }
}

function draw(now) {
  cull(now);
  ctx.clearRect(0, 0, state.width, state.height);

  const intro = easeOutCubic((now - state.liveAt) / 1300);
  if (intro <= 0) return;

  ctx.save();
  ctx.globalAlpha = intro;
  drawDust(now);
  ctx.restore();

  drawStrings(now);

  ctx.save();
  ctx.globalAlpha = intro;
  drawEffects(now, intro);
  drawTrails(now);
  drawHands(now, intro);
  drawPointers(now, intro);
  ctx.restore();
}

/**
 * Adaptive resolution: watch the smoothed frame interval and trade backing
 * store pixels for frame rate when the machine cannot keep up, then recover
 * once there is headroom again.
 */
function updateQuality(now) {
  const dt = now - quality.last;
  quality.last = now;
  if (!state.live || document.hidden) return;
  if (dt <= 0 || dt > 250) return;

  quality.ema = quality.ema ? quality.ema + (dt - quality.ema) * 0.08 : dt;
  if (now < quality.cooldownUntil) return;

  if (quality.ema > 28 && quality.scale > 0.55) {
    quality.fastSince = 0;
    if (!quality.slowSince) quality.slowSince = now;
    if (now - quality.slowSince > 900) {
      quality.scale = Math.max(0.55, quality.scale * 0.8);
      quality.changes += 1;
      quality.cooldownUntil = now + 2500;
      quality.slowSince = 0;
      applyCanvasScale();
    }
    return;
  }

  quality.slowSince = 0;

  if (quality.ema < 19.5 && quality.scale < 1) {
    if (!quality.fastSince) quality.fastSince = now;
    if (now - quality.fastSince > 6000) {
      quality.scale = Math.min(1, quality.scale * 1.15);
      quality.changes += 1;
      quality.cooldownUntil = now + 2500;
      quality.fastSince = 0;
      applyCanvasScale();
    }
  } else if (quality.ema >= 19.5) {
    quality.fastSince = 0;
  }
}

/* --------------------------------------------------------------------------
   UI wiring and loop
   -------------------------------------------------------------------------- */

function setupUI() {
  dom.beginButton.addEventListener("click", handleBegin);
  dom.cameraButton.addEventListener("click", handleCameraButton);
  dom.soundButton.addEventListener("click", () => void toggleSound());

  const openHelp = () => {
    if (dom.helpDialog.open) return;
    dom.helpDialog.showModal();
  };
  dom.helpButton.addEventListener("click", openHelp);
  dom.helpClose.addEventListener("click", () => dom.helpDialog.close());
  dom.helpDialog.addEventListener("click", (event) => {
    if (event.target !== dom.helpDialog) return;
    const rect = dom.helpDialog.getBoundingClientRect();
    const outside =
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom;
    if (outside) dom.helpDialog.close();
  });
  // Inference pauses while help is open, so drop any half-finished pointer
  // state and avoid a jump-triggered glissando when it closes.
  dom.helpDialog.addEventListener("close", () => {
    pointerStates.clear();
    state.lastHandSeen = performance.now();
    state.lastVideoTime = -1;
  });

  dom.brand.addEventListener("click", (event) => {
    event.preventDefault();
    if (state.live) openHelp();
  });

  reducedMotion.addEventListener("change", (event) => {
    state.reducedMotion = event.matches;
    makeDust();
  });
}

function exposeDebugApi() {
  Object.defineProperty(window, "__airHarp", {
    value: {
      notes: HARP_NOTES.map((note) => note.name),
      get status() {
        return {
          live: state.live,
          camera: Boolean(state.cameraStream),
          handTracker: hasHandTracker(),
          trackerMode: state.handWorkerReady
            ? "worker"
            : handLandmarker
              ? "main"
              : "none",
          hands: state.hands,
          pointerMode: state.pointerMode,
          audio: audio.state,
          quality: {
            scale: Number(quality.scale.toFixed(2)),
            dpr: Number(state.dpr.toFixed(2)),
            fps: quality.ema ? Math.round(1000 / quality.ema) : 0,
            changes: quality.changes,
          },
          lastPluck: state.lastPluck,
          pointerSamples: state.pointerSamples,
          crossingsSeen: state.crossingsSeen,
          resizeCount: state.resizeCount,
          strings: state.strings.map((string) => ({
            name: string.name,
            xTop: string.xTop,
            xBottom: string.xBottom,
            top: string.top,
            bottom: string.bottom,
          })),
        };
      },
      pluck(index = 0, velocity = 0.72) {
        if (!state.live) return null;
        const string = state.strings[index];
        if (!string) return null;
        const y = string.top + (string.bottom - string.top) * 0.55;
        triggerPluck(string, velocity, xAtY(string, y), y, "debug");
        return string.name;
      },
    },
    configurable: false,
    writable: false,
  });
}

function loop(now) {
  if (state.live) {
    pumpHands(now);
    draw(now);
    updateQuality(now);
  } else {
    quality.last = now;
  }
  window.requestAnimationFrame(loop);
}

function init() {
  buildPointerSprites();
  resize();
  setupUI();
  setupPointers();
  setupKeyboard();
  syncSoundButton();
  exposeDebugApi();

  // Labels are baked into a static layer; redraw it once the webfont arrives.
  if (document.fonts?.ready) {
    document.fonts.ready
      .then(() => buildStaticLayer(state.dpr))
      .catch(() => {});
  }

  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", resize);
  window.requestAnimationFrame(loop);
}

init();
