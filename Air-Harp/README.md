# Air Harp

A camera instrument. Sweep a fingertip through ten strings of light and play a synthesized concert harp in the browser.

Built with plain HTML, CSS, and JavaScript. Hand tracking runs locally with MediaPipe, and the sound is generated in real time with the Web Audio API — no audio samples, UI frameworks, or accounts.

## Run it

```bash
cd Air-Harp
npm start
```

Open **http://localhost:8080** and press **Enter the air**. Allow camera access when the browser asks. Node 18 or newer is required for `npm start`; set `PORT=8081 npm start` if port 8080 is busy (the server binds to `127.0.0.1` by default; set `HOST=0.0.0.0` to expose it on your network).

Camera access needs a secure context. `localhost` counts as secure; opening `index.html` directly with `file://` does not. Any static file server that sends `.mjs` files as JavaScript works too, for example:

```bash
python3 -m http.server 8080
```

## Play

- **Camera:** sweep one or both index fingers left or right through the strings.
- **Speed:** move faster for a louder, brighter pluck; move slowly for a soft one.
- **Mouse / touch:** drag across the strings. Multi-touch plays multiple strings.
- **Keyboard:** press <kbd>1</kbd>–<kbd>0</kbd> to play from left to right.
- **Camera button:** pause or resume the camera. If the camera is unavailable, the harp automatically falls back to pointer mode.
- **Sound button / `M`:** mute or unmute the synth.
- **? button:** open the quick help card.

The camera feed and all inference stay on the device. Nothing is uploaded.

## What is inside

| Path | Purpose |
| --- | --- |
| `index.html` | Start screen, stage, HUD, and help dialog |
| `styles.css` | Visual design and responsive layout |
| `js/main.js` | Camera lifecycle, tracking orchestration, gesture detection, canvas rendering |
| `js/hand-worker.js` | Web Worker that runs MediaPipe Hand Landmarker off the main thread |
| `js/harp.js` | String geometry, tuning, and sweep/pluck detection |
| `js/audio.js` | Web Audio graph, pre-rendered note buffers, and generated plate reverb |
| `js/synth.js` | Pure additive plucked-string buffer renderer (worker + Node friendly) |
| `js/synth-worker.js` | Web Worker that pre-renders the ten note buffers |
| `server.js` | Tiny dependency-free local static server |
| `vendor/` | Local MediaPipe runtime, hand model, and fonts |
| `tests/` | Unit tests for the geometry and gesture detector |

### How the instrument works

The ten strings use a C-major pentatonic layout from C4 to A5. Each string fans outward slightly from top to bottom. A pluck fires when the index fingertip's position crosses the string's x-coordinate between two video frames, with a horizontal-motion gate so vertical hand wobble does not trigger a wall of notes.

Every note is a small additive synthesis buffer: up to thirteen harmonics with progressively faster decays, a fast attack, a touch of pick noise, and a low-pass filter that opens with gesture speed. A generated stereo impulse response adds the room; a compressor keeps dense glissandos under control.

Hand tracking uses the MediaPipe Hand Landmarker in `VIDEO` mode at up to ~30 fps, two hands, running on the CPU/WASM delegate for consistent latency across machines. The webcam image is mirrored for display, and the hand landmarks are mapped through the same `object-fit: cover` geometry so the cursor aligns with the strings.

### Keeping it smooth

- **Hand tracking runs in a worker.** MediaPipe inference is synchronous and blocks whichever thread runs it, so `js/hand-worker.js` runs it off the main thread. The main thread only grabs a downscaled `ImageBitmap` when the worker is idle, which keeps rendering at display rate and stops slow machines from building a backlog. If a browser cannot run the worker, the app falls back to main-thread inference automatically.
- **Notes render in a worker.** Note buffers are rendered ahead of time in `js/synth-worker.js`; the inner loop uses oscillators advanced by recurrence instead of per-sample `Math.sin` / `Math.exp`. First notes play instantly and nothing stalls when a string is first plucked. If the worker is unavailable, the same fast renderer runs on demand.
- **Rendering is shadow-free in the steady state.** Blurred string glows, gradients, labels, tuning pins and pointer rings are pre-rendered once per resize and blitted each frame. Expensive live `shadowBlur` passes are gone from the per-frame path.
- **Adaptive resolution.** The canvas backing store is capped by a pixel budget and automatically scales down when the smoothed frame interval runs long, then recovers when there is headroom again. CSS layout is unaffected.
- **Smaller touches.** The camera stream is capped at 30 fps, inference runs on 640 px-wide frame copies, and opening the help card pauses inference instead of burning CPU behind the dialog.

## Tests

```bash
npm test
```

The suite covers string layout, equal-temperament tuning, single-string crossings, full glissandos in both directions, the vertical-motion rejection gate, and the note renderer (normalisation, fade-out, pitch accuracy, determinism).

## Browser support

A recent Chrome, Edge, Firefox, or Safari with `getUserMedia`, WebAssembly, Web Audio, `Path2D`, and `<dialog>`. Headphones are recommended. On slower machines, pointer mode remains fully playable while the hand model loads.

## Credits and licenses

- [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) 0.10.35 and the `hand_landmarker` float16 model — Apache License 2.0.
- [Instrument Serif](https://github.com/Instrument/instrument-serif) — SIL Open Font License 1.1.
- [Manrope](https://github.com/sharanda/manrope) — SIL Open Font License 1.1.

See `vendor/NOTICE.md` for details. The application code is MIT licensed.
