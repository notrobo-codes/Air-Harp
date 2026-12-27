import { midiToFrequency } from "./harp.js";

/**
 * Pure additive plucked-string synthesis.
 *
 * Kept free of Web Audio / DOM APIs so it can run in a worker (off the main
 * thread), on the main thread as a fallback, and in Node tests.
 */

export function noteDuration(midi) {
  return Math.max(1.85, 2.95 - (midi - 60) * 0.045);
}

/**
 * Render one plucked note into a mono Float32Array.
 *
 * Each harmonic is an exponentially decaying sine. Sines are advanced with
 * the two-term recurrence sin(x + w) = 2 cos(w) sin(x) - sin(x - w) and the
 * envelope is multiplied per sample instead of calling Math.sin / Math.exp
 * in the inner loop, which makes rendering several times faster than a
 * naive per-sample implementation while producing the same sound.
 *
 * @param {number} midi
 * @param {number} sampleRate
 * @param {() => number} [rng] injectable random source (for deterministic tests)
 * @returns {Float32Array}
 */
export function renderStringBuffer(midi, sampleRate, rng = Math.random) {
  const frequency = midiToFrequency(midi);
  const duration = noteDuration(midi);
  const length = Math.max(1, Math.floor(sampleRate * duration));
  const data = new Float32Array(length);

  const harmonicCount = Math.min(
    13,
    Math.max(1, Math.floor((sampleRate * 0.43) / frequency)),
  );
  const baseDecay = 1.05 + Math.max(0, 72 - midi) * 0.012;
  const attackSamples = sampleRate * 0.0035;

  for (let harmonic = 1; harmonic <= harmonicCount; harmonic += 1) {
    const partial = frequency * harmonic;
    if (partial > sampleRate * 0.44) break;

    const amplitude = (0.78 + rng() * 0.28) / Math.pow(harmonic, 1.12);
    const decay = baseDecay + harmonic * 0.38;
    const phase = rng() * Math.PI * 2;
    const omega = (Math.PI * 2 * partial) / sampleRate;
    const twoCos = 2 * Math.cos(omega);
    const decayStep = Math.exp(-decay / sampleRate);

    let previous = Math.sin(phase - omega);
    let current = Math.sin(phase);
    let envelope = 1;

    for (let i = 0; i < length; i += 1) {
      const attack = i < attackSamples ? i / attackSamples : 1;
      data[i] += current * amplitude * envelope * attack;

      const next = twoCos * current - previous;
      previous = current;
      current = next;
      envelope *= decayStep;
    }
  }

  // Give the attack a tiny felt-pick transient.
  const transientLength = Math.min(length, Math.floor(sampleRate * 0.014));
  const transientStep = Math.exp(-280 / sampleRate);
  let transientEnvelope = 1;
  for (let i = 0; i < transientLength; i += 1) {
    data[i] += (rng() * 2 - 1) * transientEnvelope * 0.045;
    transientEnvelope *= transientStep;
  }

  let peak = 0;
  for (let i = 0; i < length; i += 1) {
    const value = data[i] < 0 ? -data[i] : data[i];
    if (value > peak) peak = value;
  }
  const normal = peak > 0 ? 0.84 / peak : 1;

  const fadeLength = Math.min(length, Math.floor(sampleRate * 0.08));
  for (let i = 0; i < length; i += 1) {
    const fadeOut =
      i > length - fadeLength ? Math.max(0, (length - i) / fadeLength) : 1;
    data[i] *= normal * fadeOut;
  }

  return data;
}
