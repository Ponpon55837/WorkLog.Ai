import { describe, expect, it } from "vitest";
import { joinVersions, countedVersion, standingOf } from "../../../packages/core/src/index.js";
import { alphabet, bringCopy, histories, spell, union, within, type Copy } from "./model.js";

/** The rule under test, over the product's own arithmetic of vectors, one row at a time. */
interface Counted {
  content: string;
  vv: string;
}
type Rules = {
  join: (here: string, file: string) => string;
  standing: typeof standingOf;
  count: typeof countedVersion;
};
const PRODUCT: Rules = { join: joinVersions, standing: standingOf, count: countedVersion };
const AUTHORS = ["AAAAAAAAAAA", "BBBBBBBBBBB", "CCCCCCCCCCC"];

function run(rules: Rules, computers: number, steps: number, merges: boolean, blank: boolean, sameEdits = false) {
  let seen = 0,
    moves = 0;
  const wrong: string[] = [];
  const letters = alphabet(computers, merges);
  for (const history of histories(letters, steps, computers)) {
    seen += 1;
    const first: Copy = { content: "0", knows: new Set(["0"]) };
    const says: Array<Copy | undefined> = Array.from({ length: computers }, (_, i) => (blank && i ? undefined : first));
    const rows: Array<Counted | undefined> = says.map(
      (s) => s && { content: "0", vv: JSON.stringify({ [AUTHORS[0]!]: 1 }) },
    );
    let edits = 0;
    for (const letter of history) {
      moves += 1;
      if ("edit" in letter) {
        const [s, r] = [says[letter.edit], rows[letter.edit]];
        if (!s || !r) continue;
        edits += 1;
        const content = sameEdits ? String(edits % 2) : String(edits);
        if (content === s.content) continue;
        says[letter.edit] = { content, knows: union(s.knows, new Set([`e${edits}`])) };
        rows[letter.edit] = { content, vv: rules.count(r.vv, AUTHORS[letter.edit]!) };
        continue;
      }
      const { from, to, merge } = letter;
      const [theirs, file] = [says[from], rows[from]];
      if (!theirs || !file) continue;
      const { next, answer } = bringCopy(says[to], theirs, merge);
      const here = rows[to];
      let got = "add";
      if (!here) rows[to] = file;
      else if (here.content === file.content) {
        got = "alike";
        rows[to] = { ...here, vv: rules.join(here.vv, file.vv) };
      } else {
        const standing = rules.standing(file.vv, here.vv);
        got =
          standing === "newer" ? (merge ? "newer_content" : "take") : standing === "older" ? "keep" : "both_changed";
        if (got === "take") rows[to] = { content: file.content, vv: rules.join(here.vv, file.vv) };
      }
      says[to] = next;
      if (got !== answer || rows[to]!.content !== next.content) {
        wrong.push(`${spell(history)}: ${got}, 應為 ${answer}`);
        break;
      }
    }
  }
  return { seen, moves, wrong };
}

describe("one row, counts against sets of edits", () => {
  for (const [computers, steps, merges, blank, same] of [
    [2, 7, true, false, false],
    [2, 7, true, true, false],
    [2, 7, true, false, true],
    [3, 6, true, false, false],
    [3, 6, false, true, false],
    [3, 6, false, false, true],
  ] as const) {
    it(`${computers} computers, ${steps} steps, merges ${merges}, blank ${blank}, repeating contents ${same}`, () => {
      const { seen, moves, wrong } = run(PRODUCT, computers, steps, merges, blank, same);
      console.log(
        `MODEL ${computers}x${steps} merge=${merges} blank=${blank} same=${same}: ${seen} histories, ${moves} steps, ${wrong.length} mismatches`,
      );
      expect(wrong.slice(0, 3)).toEqual([]);
    }, 300_000);
  }
  it("planted mistakes are found by the model", () => {
    const planted: Record<string, Partial<Rules>> = {
      "join takes the file's": { join: (_, file) => file },
      "comparison turned round": { standing: (f, h) => standingOf(h, f) },
      "an edit not counted": { count: (v) => v },
      "diverged read as newer": { standing: (f, h) => (standingOf(f, h) === "diverged" ? "newer" : standingOf(f, h)) },
    };
    for (const [name, rules] of Object.entries(planted)) {
      const { wrong } = run({ ...PRODUCT, ...rules }, 2, 5, false, false, true);
      console.log(`MODEL planted ${name}: ${wrong.length}, e.g. ${wrong[0]}`);
      expect(wrong.length, name).toBeGreaterThan(0);
    }
  });
});

/** The first exchange after both computers upgraded: what each changed before is not known. */
describe("rows counted by the upgrade", () => {
  type Stamp = (author: string, content: string) => string;
  const byComputer: Stamp = (author) => JSON.stringify({ [author]: 1 });
  const byContent: Stamp = (_, content) => JSON.stringify({ [`content___${content}`.slice(-11).padStart(11, "_")]: 1 });
  /** Where the authors of two vectors are apart, nothing says which came first (the implementer's correction). */
  const apart: typeof standingOf = (f, h) => {
    const [x, y] = [f, h].map((v) => Object.keys(JSON.parse(v) as object));
    return x!.some((a) => y!.includes(a)) ? standingOf(f, h) : "unknown";
  };
  function upgraded(stamp: Stamp, alike: boolean, computers: number, steps: number) {
    // The truth: alike copies are one edit all know; other copies are edits nobody else knows.
    let silent = 0,
      asked = 0,
      seen = 0,
      untrue = 0;
    let sample = "",
      untrueSample = "";
    for (const history of histories(alphabet(computers, false), steps, computers)) {
      seen += 1;
      const says: Copy[] = Array.from({ length: computers }, (_, i) => ({
        content: alike ? "x" : `x${i}`,
        knows: new Set([alike ? "x" : `x${i}`]),
      }));
      const rows = says.map((s, i) => ({ content: s.content, vv: stamp(AUTHORS[i]!, s.content) }));
      let edits = 0;
      for (const letter of history) {
        if ("edit" in letter) {
          const i = letter.edit;
          edits += 1;
          says[i] = { content: `e${edits}`, knows: union(says[i]!.knows, new Set([`e${edits}`])) };
          rows[i] = { content: `e${edits}`, vv: countedVersion(rows[i]!.vv, AUTHORS[i]!) };
          continue;
        }
        const { from, to } = letter;
        const { answer, next } = bringCopy(says[to], says[from]!, false);
        const [file, here] = [rows[from]!, rows[to]!];
        if (file.content === here.content) rows[to] = { ...here, vv: joinVersions(here.vv, file.vv) };
        else {
          const standing = apart(file.vv, here.vv);
          const loses =
            standing === "newer"
              ? !within(says[to]!.knows, says[from]!.knows)
              : standing === "older" && !within(says[from]!.knows, says[to]!.knows);
          if (loses) {
            silent += 1;
            sample ||= spell(history);
            break;
          }
          const asks = standing === "diverged" || standing === "unknown";
          if (asks && answer === "take") {
            asked += 1;
            if (standing === "diverged") {
              untrue += 1;
              if (!untrueSample || spell(history).length < untrueSample.length) untrueSample = spell(history);
            }
            break;
          }
          if (standing === "newer") rows[to] = { content: file.content, vv: joinVersions(here.vv, file.vv) };
        }
        says[to] = next;
      }
    }
    return { seen, silent, asked, untrue, sample, untrueSample };
  }
  it("says how often each stamp loses or asks for nothing", () => {
    for (const [name, stamp] of [
      ["an author's count", byComputer],
      ["the content's name", byContent],
    ] as const)
      for (const alike of [true, false])
        for (const [computers, steps] of [
          [2, 7],
          [3, 6],
        ] as const) {
          const out = upgraded(stamp, alike, computers, steps);
          console.log(`UPGRADE ${name}, alike=${alike}, ${computers}x${steps}: ${JSON.stringify(out)}`);
          expect(out.silent).toBe(0);
          if (stamp === byContent && alike) expect(out.asked).toBe(0);
        }
  }, 300_000);
});
