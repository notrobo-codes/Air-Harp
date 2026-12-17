import { HARP_NOTES, midiToFrequency } from "./harp.js";

/**
 * A small additive plucked-string synthesizer with a generated plate
 * reverb. No samples, no network requests, no dependencies.
 */
export class HarpSynth {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.muted = false;
    this.buffers = new Map();
    this.precomputeTimer = 0;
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

    // Render each string in the background so the first notes are instant.
    this.schedulePrecompute();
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

  schedulePrecompute() {
    if (this.precomputeTimer) return;

    const queue = HARP_NOTES.map((note) => note.midi);
    const next = () => {
      this.precomputeTimer = 0;
      const midi = queue.shift();
      if (midi === undefined) return;

      this.getBuffer(midi);
      this.precomputeTimer = window.setTimeout(next, 32);
    };

    this.precomputeTimer = window.setTimeout(next, 120);
  }

  getBuffer(midi) {
    if (this.buffers.has(midi)) return this.buffers.get(midi);
    if (!this.ctx) return null;

    const ctx = this.ctx;
    const rate = ctx.sampleRate;
    const frequency = midiToFrequency(midi);
    const duration = Math.max(1.85, 2.95 - (midi - 60) * 0.045);
    const length = Math.floor(rate * duration);
    const buffer = ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);

    const harmonicCount = Math.min(13, Math.floor((rate * 0.43) / frequency));
    const baseDecay = 1.05 + Math.max(0, 72 - midi) * 0.012;

    for (let harmonic = 1; harmonic <= harmonicCount; harmonic += 1) {
      const partial = frequency * harmonic;
      if (partial > rate * 0.44) break;

      const amplitude = (0.78 + Math.random() * 0.28) / Math.pow(harmonic, 1.12);
      const decay = baseDecay + harmonic * 0.38;
      const phase = Math.random() * Math.PI * 2;
      const omega = (Math.PI * 2 * partial) / rate;

      for (let i = 0; i < length; i += 1) {
        const t = i / rate;
        const attack = Math.min(1, t / 0.0035);
        const envelope = Math.exp(-decay * t) * attack;
        data[i] += Math.sin(omega * i + phase) * amplitude * envelope;
      }
    }

    // Give the attack a tiny felt-pick transient.
    const transientLength = Math.min(length, Math.floor(rate * 0.014));
    for (let i = 0; i < transientLength; i += 1) {
      const t = i / rate;
      data[i] += (Math.random() * 2 - 1) * Math.exp(-t * 280) * 0.045;
    }

    let peak = 0;
    for (let i = 0; i < length; i += 1) peak = Math.max(peak, Math.abs(data[i]));
    const normal = peak > 0 ? 0.84 / peak : 1;

    const fadeLength = Math.min(length, Math.floor(rate * 0.08));
    for (let i = 0; i < length; i += 1) {
      const fadeOut =
        i > length - fadeLength ? Math.max(0, (length - i) / fadeLength) : 1;
      data[i] *= normal * fadeOut;
    }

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

    const panner = ctx.createStereoPanner
      ? ctx.createStereoPanner()
      : null;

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
      level: this.getLevel(),
    };
  }
}
