/** Deterministic integers in [0, bound), so a failing seed is the same run again (mulberry32). */
export function randomFrom(seed: number): (bound: number) => number {
  let state = (seed * 0x9e3779b9 + 1) >>> 0;
  return (bound) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % bound;
  };
}

/** One character of every JSON width: 1, 2 (an escape; a surrogate pair), 6 (a control character). */
const CHARACTERS = ["a", "字", '"', "\\", "\n", "\u0001", "\u{1F333}", "\u{20000}"] as const;

/** `count` characters, in runs, so a cut lands inside a run of wide characters as well as between kinds. */
export function randomText(random: (bound: number) => number, count: number): string {
  let text = "";
  for (let left = count; left > 0;) {
    const run = Math.min(left, 1 + random(8));
    text += CHARACTERS[random(CHARACTERS.length)]!.repeat(run);
    left -= run;
  }
  return text;
}
