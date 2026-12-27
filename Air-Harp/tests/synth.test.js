import test from "node:test";
import assert from "node:assert/strict";

import { HARP_NOTES, midiToFrequency } from "../js/harp.js";
import { noteDuration, renderStringBuffer } from "../js/synth.js";

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Single-bin Goertzel magnitude, useful for checking a note's pitch. */
function goertzelMagnitude(data, sampleRate, frequency, count) {
  const omega = (2 * Math.PI * frequency) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < count; i += 1) {
    const s0 = data[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - coeff * s1 * s2)) / count;
}

test("renders a finite, normalised buffer for every string", () => {
  const rate = 48000;

  for (const note of HARP_NOTES) {
    const data = renderStringBuffer(note.midi, rate, seeded(note.midi));
    assert.equal(data.length, Math.floor(rate * noteDuration(note.midi)));

    let peak = 0;
    for (let i = 0; i < data.length; i += 1) {
      const value = data[i];
      assert.ok(Number.isFinite(value));
      peak = Math.max(peak, Math.abs(value));
    }

    assert.ok(peak > 0.8 && peak <= 0.8401, `${note.name} peak ${peak}`);
    assert.ok(Math.abs(data[data.length - 1]) < 0.01, `${note.name} should fade out`);
  }
});

test("note duration shortens as pitch rises", () => {
  assert.ok(noteDuration(81) < noteDuration(60));
  assert.ok(noteDuration(60) <= 2.95);
  assert.ok(noteDuration(120) >= 1.85);
});

test("rendered notes ring at their equal-temperament pitch", () => {
  const rate = 44100;
  const count = Math.floor(rate * 0.5);

  for (const midi of [60, 69, 81]) {
    const data = renderStringBuffer(midi, rate, seeded(midi + 1));
    const fundamental = midiToFrequency(midi);
    const onPitch = goertzelMagnitude(data, rate, fundamental, count);
    const betweenHarmonics = goertzelMagnitude(data, rate, fundamental * 1.5, count);
    assert.ok(
      onPitch > betweenHarmonics * 5,
      `midi ${midi}: ${onPitch} should dominate ${betweenHarmonics}`,
    );
  }
});

test("is deterministic for a given random source and varies with another", () => {
  const a = renderStringBuffer(69, 44100, seeded(7));
  const b = renderStringBuffer(69, 44100, seeded(7));
  assert.deepEqual(a, b);

  const c = renderStringBuffer(69, 44100, seeded(8));
  let differences = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== c[i]) differences += 1;
  }
  assert.ok(differences > a.length / 2);
});
