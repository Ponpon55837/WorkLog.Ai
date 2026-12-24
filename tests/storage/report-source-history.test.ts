import { afterEach, describe, expect, it } from "vitest";
import { World, type Step } from "../helpers/two-computer-world.js";

const SOURCES = ["s1", "s2", "s3"];
const WORLDS = 10;
const STEPS = 45;
const SKEWS = [0, 24 * 60, -24 * 60, 90, -90];

const worlds: World[] = [];

function generator(seed: number) {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  return <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)]!;
}

/** Every report on each computer, against the truth of the operations alone. */
function judge(subject: World, reports: readonly string[], seen: Record<string, number>, when: string): void {
  for (const on of ["A", "B"]) {
    for (const report of reports) {
      if (!subject.holds(on, report)) continue;
      const flagged = subject.flagged(on, report);
      for (const source of subject.history.reportSources(report)) {
        const touched = subject.history.touched(on, report, source);
        const reason = flagged[source];
        const at = `${when}: ${on} ${report} ${source} touched=${String(touched)} said=${reason ?? "unchanged"}`;
        if (reason === undefined) expect(touched, at).toBe(false);
        else expect(touched, at).not.toBe(false);
        seen[reason ?? "unchanged"] = (seen[reason ?? "unchanged"] ?? 0) + 1;
      }
    }
  }
}

function history(seed: number, seen: Record<string, number>): void {
  const pick = generator(seed);
  const skew = { A: pick(SKEWS), B: pick(SKEWS) };
  const subject = new World(skew);
  worlds.push(subject);
  const setup: Step[] = [
    ...SOURCES.map((source, index): Step => ["A", -9000 + index, "create", source]),
    ["A", -8000, "export", "base"],
    ["B", -7000, "import", "base"],
  ];
  subject.run(setup);
  const reports: string[] = [];
  const files: string[] = [];
  for (let step = 0; step < STEPS; step += 1) {
    const on = pick(["A", "B"]);
    const at = step * 3;
    const held = [...subject.history.sources(on)];
    const live = held.filter(([, copy]) => !copy.content.voided).map(([source]) => source);
    const voided = held.filter(([, copy]) => copy.content.voided).map(([source]) => source);
    const kinds = ["export"];
    if (live.length) kinds.push("edit", "edit", "edit", "link", "evidence", "void", "report", "report");
    if (voided.length) kinds.push("restore", "delete");
    if (files.length) kinds.push("import", "import", "import");
    const kind = pick(kinds);
    let run: Step[];
    if (kind === "edit") {
      const field = pick(["summary", "title", "outcomes", "verification", "files"]);
      const text = pick(["One.", "Two."]);
      const value =
        field === "outcomes"
          ? [text]
          : field === "verification"
            ? pick(["passed", "failed"])
            : field === "files"
              ? [`src/${text}ts`]
              : text;
      run = [[on, at, "edit", pick(live), field, value]];
    } else if (kind === "link") {
      if (live.length < 2) continue;
      const first = pick(live);
      run = [[on, at, "link", first, pick(live.filter((source) => source !== first))]];
    } else if (kind === "evidence" || kind === "void") run = [[on, at, kind, pick(live)]];
    else if (kind === "restore" || kind === "delete") run = [[on, at, kind, pick(voided)]];
    else if (kind === "export") {
      files.push(`f${step}`);
      run = [[on, at, "export", `f${step}`]];
    } else if (kind === "import") run = [[on, at, "import", pick(files)]];
    else {
      reports.push(`r${step}`);
      run = [
        [on, at, "start", `r${step}`],
        [on, at + 1, "save", `r${step}`],
      ];
    }
    subject.run(run);
    judge(subject, reports, seen, `seed ${seed} step ${step} ${kind}`);
  }
}

afterEach(() => {
  for (const made of worlds.splice(0)) made.close();
});

describe("report sources over random histories of two computers", () => {
  it(
    "never calls a changed source unchanged, nor an unchanged one changed where the report was read",
    { timeout: 60_000 },
    () => {
      const seen: Record<string, number> = {};
      for (let seed = 1; seed <= WORLDS; seed += 1) {
        history(seed, seen);
        worlds.splice(0).forEach((made) => made.close());
      }
      // Every answer was given, so the comparison above is not empty.
      for (const answer of ["unchanged", "changed", "voided", "missing", "unknown"])
        expect(seen[answer] ?? 0, answer).toBeGreaterThan(20);
    },
  );
});
