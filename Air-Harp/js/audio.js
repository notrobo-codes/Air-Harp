import { HARP_NOTES } from "./harp.js";
import { renderStringBuffer } from "./synth.js";

/**
 * A small additive plucked-string synthesizer with a generated plate
 * reverb. No samples, no network requests, no dependencies.
 *
 * Note buffers are rendered ahead of time in a worker (js/synth-worker.js)
 * so the main thread stays free for rendering and hand tracking. If the
 * worker is unavailable, a fast synchronous renderer is used on demand.
 */
export class HarpSynth {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.muted = false;
    this.buffers = new Map();
    this.samples = new Map();
    this.requested = new Set();
    this.worker = null;
    this.workerBroken = false;
    this.masterLevel = 0.72;
  }

  async init() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") await this.ctx.resume();
      this.ready = true;
      return;
    }

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error("Web Audio is not available in this browser.");

    const ctx = new AudioContextClass({ latencyHint: "interactive" });
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0;
    master.gain.setTargetAtTime(this.masterLevel, ctx.currentTime, 0.18);
    if (this.muted) master.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.02);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -17;
    compressor.knee.value = 22;
    compressor.ratio.value = 3.2;
    compressor.attack.value = 0.004;
    compressor.release.value = 0.24;

    const dry = ctx.createGain();
    dry.gain.value = 0.92;

    const wet = ctx.createGain();
    wet.gain.value = 0.32;

    const reverb = ctx.createConvolver();
    reverb.buffer = this.makeImpulse(2.6);

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.5;

    dry.connect(master);
    wet.connect(reverb);
    reverb.connect(master);
    master.connect(compressor);
    compressor.connect(analyser);
    analyser.connect(ctx.destination);

    this.master = master;
    this.dry = dry;
    this.wet = wet;
    this.analyser = analyser;

    await ctx.resume();
    this.ready = true;

    // Render every string in the background so first notes are instant.
    this.startWorker();
    for (const note of HARP_NOTES) this.requestNote(note.midi);
  }

  startWorker() {
    if (this.worker || this.workerBroken || typeof Worker === "undefined") return;

    try {
      const worker = new Worker(new URL("./synth-worker.js", import.meta.url), {
        type: "module",
      });

      worker.onmessage = (event) => {
        const { midi, samples } = event.data ?? {};
        if (typeof midi !== "number" || !(samples instanceof Float32Array)) return;
        this.requested.delete(midi);
        if (this.buffers.has(midi) || this.samples.has(midi)) return;
        this.samples.set(midi, samples);
      };

      worker.onerror = (error) => {
        console.warn("Note pre-rendering worker unavailable; rendering on demand.", error);
        this.workerBroken = true;
        this.worker = null;
        this.requested.clear();
        worker.terminate();
      };

      this.worker = worker;
    } catch (error) {
      this.workerBroken = true;
      console.warn("Note pre-rendering worker could not start; rendering on demand.", error);
    }
  }

  requestNote(midi) {
    if (!this.worker || !this.ctx) return;
    if (this.buffers.has(midi) || this.samples.has(midi) || this.requested.has(midi)) return;
    this.requested.add(midi);
    this.worker.postMessage({ midi, sampleRate: this.ctx.sampleRate });
  }

  makeImpulse(seconds) {
    const ctx = this.ctx;
    const rate = ctx.sampleRate;
    const length = Math.floor(rate * seconds);
    const impulse = ctx.createBuffer(2, length, rate);

    for (let channel = 0; channel < 2; channel += 1) {
      const data = impulse.getChannelData(channel);
      let smoothed = 0;

      for (let i = 0; i < length; i += 1) {
        const t = i / length;
        const noise = Math.random() * 2 - 1;
        smoothed = smoothed * 0.78 + noise * 0.22;
        const fadeIn = Math.min(1, i / (rate * 0.015));
        data[i] = smoothed * Math.pow(1 - t, 2.6) * fadeIn;
      }
    }

    return impulse;
  }

  getBuffer(midi) {
    const cached = this.buffers.get(midi);
    if (cached) return cached;
    if (!this.ctx) return null;

    const ctx = this.ctx;
    let samples = this.samples.get(midi);
    if (samples) {
      this.samples.delete(midi);
    } else {
      // First play before the worker finished (or no worker): render now.
      // The recurrence-based renderer takes only a few milliseconds.
      samples = renderStringBuffer(midi, ctx.sampleRate);
    }

    const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
    buffer.copyToChannel(samples, 0);
    this.buffers.set(midi, buffer);
    return buffer;
  }

  /**
   * @param {number} midi
   * @param {number} velocity 0..1
   * @param {number} pan -1..1
   */
  play(midi, velocity = 0.65, pan = 0) {
    if (!this.ready || this.muted || !this.ctx) return false;

    const ctx = this.ctx;
    if (ctx.state === "suspended") void ctx.resume();

    const buffer = this.getBuffer(midi);
    if (!buffer) return false;

    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1 + (Math.random() - 0.5) * 0.0016;

    const gain = ctx.createGain();
    gain.gain.value = 0.1 + Math.min(1, Math.max(0, velocity)) * 0.24;

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.Q.value = 0.25;
    filter.frequency.value = 3800 + Math.min(1, Math.max(0, velocity)) * 7600;

    const panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;

    source.connect(gain);
    gain.connect(filter);

    if (panner) {
      panner.pan.value = Math.min(0.85, Math.max(-0.85, pan));
      filter.connect(panner);
      panner.connect(this.dry);
      panner.connect(this.wet);
    } else {
      filter.connect(this.dry);
      filter.connect(this.wet);
    }

    source.start(now);
    source.stop(now + buffer.duration / source.playbackRate.value + 0.02);
    return true;
  }

  setMuted(muted) {
    this.muted = muted;
    if (!this.ctx || !this.master) return;
    this.master.gain.setTargetAtTime(
      muted ? 0.0001 : this.masterLevel,
      this.ctx.currentTime,
      0.025,
    );
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  getLevel() {
    if (!this.analyser) return 0;
    const samples = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
    return Math.sqrt(sum / samples.length);
  }

  get state() {
    return {
      ready: this.ready,
      muted: this.muted,
      contextState: this.ctx?.state ?? "uninitialised",
      renderedNotes: this.buffers.size,
      readyNotes: Math.min(
        HARP_NOTES.length,
        this.buffers.size + this.samples.size + this.requested.size,
      ),
      renderWorker: Boolean(this.worker),
      level: this.getLevel(),
    };
  }
}
