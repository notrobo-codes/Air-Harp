import { renderStringBuffer } from "./synth.js";

/**
 * Renders note buffers away from the main thread so precomputing all ten
 * strings never competes with hand tracking or rendering.
 */
self.onmessage = (event) => {
  const { midi, sampleRate } = event.data ?? {};
  if (typeof midi !== "number" || typeof sampleRate !== "number") return;

  const samples = renderStringBuffer(midi, sampleRate);
  self.postMessage({ midi, samples }, [samples.buffer]);
};
