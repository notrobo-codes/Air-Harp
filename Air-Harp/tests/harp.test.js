import test from "node:test";
import assert from "node:assert/strict";

import {
  HARP_NOTES,
  buildStrings,
  findStringCrossings,
  midiToFrequency,
  xAtY,
} from "../js/harp.js";

const strings = buildStrings(1200, 800);
const midY = 400;

test("builds ten strings in ascending pitch", () => {
  assert.equal(strings.length, 10);
  assert.deepEqual(
    strings.map((string) => string.name),
    HARP_NOTES.map((note) => note.name),
  );
  assert.ok(strings.every((string, index) => index === 0 || string.xTop > strings[index - 1].xTop));
  assert.ok(strings.every((string) => string.bottom > string.top));
});

test("tunes A4 and C4 to equal temperament", () => {
  assert.ok(Math.abs(midiToFrequency(69) - 440) < 0.0001);
  assert.ok(Math.abs(midiToFrequency(60) - 261.6255653) < 0.001);
});

test("detects a single string crossing", () => {
  const string = strings[3];
  const x = xAtY(string, midY);
  const crossings = findStringCrossings(
    strings,
    { x: x - 30, y: midY },
    { x: x + 30, y: midY },
  );

  assert.equal(crossings.length, 1);
  assert.equal(crossings[0].index, 3);
  assert.equal(crossings[0].direction, 1);
  assert.ok(Math.abs(crossings[0].crossingX - x) < 0.01);
});

test("detects a full left-to-right glissando in string order", () => {
  const first = strings[0];
  const last = strings[strings.length - 1];
  const crossings = findStringCrossings(
    strings,
    { x: xAtY(first, midY) - 20, y: midY },
    { x: xAtY(last, midY) + 20, y: midY },
  );

  assert.equal(crossings.length, strings.length);
  assert.deepEqual(crossings.map((crossing) => crossing.index), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("detects a right-to-left glissando in reverse order", () => {
  const first = strings[0];
  const last = strings[strings.length - 1];
  const crossings = findStringCrossings(
    strings,
    { x: xAtY(last, midY) + 20, y: midY },
    { x: xAtY(first, midY) - 20, y: midY },
  );

  assert.equal(crossings.length, strings.length);
  assert.deepEqual(crossings.map((crossing) => crossing.index), [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  assert.ok(crossings.every((crossing) => crossing.direction === -1));
});

test("ignores vertical motion and tiny horizontal wobble", () => {
  const string = strings[4];
  const x = xAtY(string, midY);

  assert.equal(
    findStringCrossings(strings, { x, y: midY - 80 }, { x, y: midY + 80 }).length,
    0,
  );
  assert.equal(
    findStringCrossings(strings, { x: x - 1, y: midY }, { x: x + 1, y: midY + 60 }).length,
    0,
  );
});

test("keeps strings ordered and on screen at narrow and wide sizes", () => {
  for (const [width, height] of [[360, 740], [768, 1024], [1920, 1080], [2560, 1080]]) {
    const layout = buildStrings(width, height);
    assert.equal(layout.length, 10);
    assert.ok(layout.every((string, index) => index === 0 || string.xTop > layout[index - 1].xTop));
    assert.ok(layout.every((string, index) => index === 0 || string.xBottom > layout[index - 1].xBottom));
    assert.ok(layout.every((string) => string.xTop > 0 && string.xTop < width));
    assert.ok(layout.every((string) => string.xBottom > 0 && string.xBottom < width));
    assert.ok(layout.every((string) => string.top > 0 && string.bottom < height));
  }
});

test("reports crossing progress in sweep order", () => {
  const first = strings[0];
  const last = strings[strings.length - 1];
  const crossings = findStringCrossings(
    strings,
    { x: xAtY(first, midY) - 10, y: midY },
    { x: xAtY(last, midY) + 10, y: midY },
  );

  assert.ok(crossings.every((crossing, index) => index === 0 || crossing.progress > crossings[index - 1].progress));
  assert.ok(crossings.every((crossing) => Math.abs(crossing.crossingY - midY) < 0.01));
});

test("ignores crossings outside the vertical string span", () => {
  const y = strings[0].top - 80;
  const first = strings[0];
  const last = strings[strings.length - 1];

  const crossings = findStringCrossings(
    strings,
    { x: xAtY(first, y) - 20, y },
    { x: xAtY(last, y) + 20, y },
  );

  assert.equal(crossings.length, 0);
});
