import { describe, expect, it } from "vitest";
import {
  isClickMeant,
  isSameSubject,
  NO_PRESSES,
  pointAt,
  startPress,
  type PressSubject,
} from "../../../apps/web/src/utils/press-run.js";

const confirm = {};
const first: PressSubject = { on: confirm, record: "first" };
const second: PressSubject = { on: confirm, record: "second" };
const off: PressSubject = { on: {}, record: "first" };

/** `press n`: down and click with the count n. `off`: a button that is off tells of the pointer alone. */
type Step =
  | { press: PressSubject; n: number }
  | { off: PressSubject }
  | { drag: PressSubject; n: number }
  | { click: PressSubject; detail: number; isTrusted?: boolean }
  | "blur";

/** Whether each click of the steps acts. */
function clicks(steps: Step[]): boolean[] {
  let run = NO_PRESSES;
  const acted: boolean[] = [];
  const click = (subject: PressSubject, detail: number, isTrusted = true) => {
    acted.push(isClickMeant(run, { detail, isTrusted }, subject));
    run = { ...run, pressed: false };
  };
  for (const step of steps) {
    if (step === "blur") run = { ...run, downs: [] };
    else if ("off" in step) run = pointAt(run, step.off);
    else if ("click" in step) click(step.click, step.detail, step.isTrusted);
    else {
      run = startPress(pointAt(run, "press" in step ? step.press : step.drag), step.n);
      if ("press" in step) click(step.press, step.n);
    }
  }
  return acted;
}

const run = (...subjects: PressSubject[]): Step[] => subjects.map((press, index) => ({ press, n: index + 1 }));
/** As Chromium counts, no further than three. */
const capped = (...subjects: PressSubject[]): Step[] =>
  subjects.map((press, index) => ({ press, n: Math.min(3, index + 1) }));

describe("a run of presses", () => {
  it.each<[string, Step[], boolean[]]>([
    ["nothing was pressed", [], []],
    ["one press", run(first), [true]],
    ["the same record again and again", run(first, first, first), [true, true, true]],
    ["the record changed under the pointer", run(first, second, second), [true, false, false]],
    ["back on what the run began with", run(first, second, first), [true, false, true]],
    ["a run of its own on the next record", [...run(first), ...run(second)], [true, true]],
    ["a second press whose first went to another window", ["blur", { press: second, n: 2 }], [true]],
    ["the same after presses here", [...run(first), "blur", { press: second, n: 2 }], [true, true]],
    ["a button that was off, then on", [{ off }, { press: off, n: 2 }], [true]],
    ["a button that was off between two records", [...run(first), { off }, { press: second, n: 3 }], [true, false]],
    ["a press dragged away leaves no click behind", [{ drag: first, n: 1 }, ...run(second)], [true]],
    ["a click without a press", [...run(first), { click: second, detail: 2 }], [true, true]],
    [
      "a click of the keyboard",
      [
        { drag: first, n: 1 },
        { click: second, detail: 0 },
      ],
      [true],
    ],
    [
      "a click of a script",
      [
        { drag: first, n: 1 },
        { click: second, detail: 2, isTrusted: false },
      ],
      [true],
    ],
    ["a count that stops at three, on one record", capped(first, first, first, first, first), Array(5).fill(true)],
    ["the same, changing late", capped(first, first, first, second, second), [true, true, true, false, false]],
  ])("%s", (_name, steps, acted) => {
    expect(clicks(steps)).toEqual(acted);
  });
});

describe("what two presses were on", () => {
  it.each([
    [first, first, true],
    [first, second, false],
    [first, off, false],
    [{ on: "next" }, { on: "next" }, true],
    [first, undefined, false],
  ])("%j and %j", (one, other, same) => {
    expect(isSameSubject(one, other)).toBe(same);
  });
});
