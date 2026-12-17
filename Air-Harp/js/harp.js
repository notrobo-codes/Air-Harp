/**
 * Note layout and gesture geometry for the air harp.
 *
 * Coordinates are CSS pixels. Video landmarks are converted to this space
 * before they reach these helpers.
 */

export const HARP_NOTES = Object.freeze([
  { midi: 60, name: "C4" },
  { midi: 62, name: "D4" },
  { midi: 64, name: "E4" },
  { midi: 67, name: "G4" },
  { midi: 69, name: "A4" },
  { midi: 72, name: "C5" },
  { midi: 74, name: "D5" },
  { midi: 76, name: "E5" },
  { midi: 79, name: "G5" },
  { midi: 81, name: "A5" },
]);

export const KEY_TO_STRING = Object.freeze({
  "1": 0,
  "2": 1,
  "3": 2,
  "4": 3,
  "5": 4,
  "6": 5,
  "7": 6,
  "8": 7,
  "9": 8,
  "0": 9,
});

export function midiToFrequency(midi, a4 = 440) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Build the harp's ten strings. The strings fan out slightly from top to
 * bottom, like the frame of a real harp.
 */
export function buildStrings(width, height) {
  const count = HARP_NOTES.length;
  const narrow = width < 640;
  const sideInset = narrow ? 0.115 : 0.155;
  const left = width * sideInset;
  const right = width * (1 - sideInset);
  const center = width / 2;

  let top = Math.max(78, height * 0.215);
  let bottom = Math.min(height - 96, height * 0.805);

  if (bottom - top < height * 0.42) {
    top = height * 0.17;
    bottom = height * 0.83;
  }

  const fanTop = narrow ? 0.94 : 0.91;
  const fanBottom = narrow ? 1.08 : 1.12;

  return HARP_NOTES.map((note, index) => {
    const progress = count === 1 ? 0.5 : index / (count - 1);
    const baseX = left + (right - left) * progress;
    const xTop = center + (baseX - center) * fanTop;
    const xBottom = center + (baseX - center) * fanBottom;

    return {
      ...note,
      index,
      key: String(index + 1 === 10 ? 0 : index + 1),
      xTop,
      xBottom,
      top,
      bottom,
      baseX,
    };
  });
}

/** Horizontal position of a fanned string at a given y. */
export function xAtY(string, y) {
  const span = string.bottom - string.top || 1;
  const progress = Math.min(1, Math.max(0, (y - string.top) / span));
  return string.xTop + (string.xBottom - string.xTop) * progress;
}

/**
 * Find every string crossed by a pointer between two samples.
 *
 * A crossing only counts when the movement has enough horizontal intent.
 * This keeps small vertical hand wobble from firing a wall of notes.
 *
 * @param {ReturnType<typeof buildStrings>} strings
 * @param {{x:number,y:number,t?:number}} from
 * @param {{x:number,y:number,t?:number}} to
 * @param {{minStep?:number, horizontalBias?:number}} [options]
 */
export function findStringCrossings(strings, from, to, options = {}) {
  const minStep = options.minStep ?? 2;
  const horizontalBias = options.horizontalBias ?? 0.55;

  if (!from || !to) return [];

  const dx = to.x - from.x;
  const dy = to.y - from.y;

  if (Math.abs(dx) < minStep) return [];
  if (Math.abs(dx) < Math.abs(dy) * horizontalBias) return [];

  const y = (from.y + to.y) / 2;
  const crossings = [];

  for (const string of strings) {
    const yTolerance = 6;
    if (y < string.top - yTolerance || y > string.bottom + yTolerance) {
      continue;
    }

    const stringX = xAtY(string, y);
    const a = from.x - stringX;
    const b = to.x - stringX;

    // Moving right crosses when starting left (or on the line at the
    // previous sample). Moving left is the mirror image.
    const crossed = dx > 0 ? a < 0 && b >= 0 : a > 0 && b <= 0;
    if (!crossed) continue;

    const progress = Math.min(1, Math.max(0, a / (a - b)));
    crossings.push({
      string,
      index: string.index,
      direction: Math.sign(dx),
      progress,
      crossingX: stringX,
      crossingY: from.y + dy * progress,
    });
  }

  crossings.sort((a, b) => a.progress - b.progress);
  return crossings;
}
