/**
 * What a row may count after an import and after an answer, tried on every short history of one row. The reference
 * answer keeps with each copy the set of edits it was made knowing, and never reads the counts.
 */
import { describe, expect, it } from "vitest";

type Vector = Readonly<Record<string, number>>;
interface Copy {
  text: string;
  vv: Vector;
  knows: ReadonlySet<string>;
}
/** `text` alone or `counts` alone move with the file while a person is asked; `quiet …` is an answer that counts nothing. */
type Rule = "both or neither" | "text" | "counts" | "quiet keep" | "quiet take";
type Letter = { edit: number } | { keep: number } | { take: number } | { from: number; to: number };

const names = "ABC";
const join = (a: Vector, b: Vector): Vector =>
  Object.fromEntries(
    [...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, Math.max(a[k] ?? 0, b[k] ?? 0)]),
  );
const holds = (a: Vector, b: Vector) => Object.entries(b).every(([k, n]) => (a[k] ?? 0) >= n);
const union = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>) => new Set([...a, ...b]);
const inside = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>) => [...a].every((x) => b.has(x));
const counted = (vv: Vector, at: number): Vector => ({ ...vv, [names[at]!]: (vv[names[at]!] ?? 0) + 1 });
const spell = (letters: readonly Letter[]) =>
  letters
    .map((l) =>
      "edit" in l
        ? `${names[l.edit]}改`
        : "keep" in l
          ? `${names[l.keep]}答留這台`
          : "take" in l
            ? `${names[l.take]}答取檔案`
            : `${names[l.from]}→${names[l.to]}`,
    )
    .join(" · ");

function walk(rule: Rule, computers: number, steps: number): Map<string, string> {
  const at = Array.from({ length: computers }, (_, i) => i);
  const letters: Letter[] = [
    ...at.flatMap((i): Letter[] => [{ edit: i }, { keep: i }, { take: i }]),
    ...at.flatMap((from) => at.filter((to) => to !== from).map((to) => ({ from, to }))),
  ];
  const found = new Map<string, string>();
  const first: Copy = { text: "0", vv: { A: 1 }, knows: new Set(["0"]) };

  function go(copies: readonly Copy[], asked: ReadonlyArray<Copy | undefined>, path: readonly Letter[], most: number) {
    if (path.length === most) return;
    for (const letter of letters) {
      const next = [...copies];
      const open = [...asked];
      const now = [...path, letter];
      const note = (kind: string) => {
        if (!found.has(kind)) found.set(kind, spell(now));
      };
      if ("from" in letter) {
        const [file, here] = [copies[letter.from]!, copies[letter.to]!];
        const both = { vv: join(here.vv, file.vv), knows: union(here.knows, file.knows) };
        open[letter.to] = undefined;
        if (file.text === here.text) next[letter.to] = { text: here.text, ...both };
        else if (holds(here.vv, file.vv) && holds(file.vv, here.vv)) note("計次相同，內容不同");
        else if (holds(file.vv, here.vv)) {
          if (!inside(here.knows, file.knows)) note("無聲蓋掉");
          next[letter.to] = { ...file, vv: both.vv };
        } else if (holds(here.vv, file.vv)) {
          if (!inside(file.knows, here.knows)) note("無聲丟掉");
        } else {
          if (inside(file.knows, here.knows) || inside(here.knows, file.knows)) note("看過了還問");
          open[letter.to] = file;
          // Asked either way: what the copy knows is what its text was made knowing.
          if (rule === "text") next[letter.to] = { ...file, vv: here.vv };
          if (rule === "counts") next[letter.to] = { ...here, vv: both.vv };
        }
      } else {
        const i = "edit" in letter ? letter.edit : "keep" in letter ? letter.keep : letter.take;
        const [here, file] = [copies[i]!, asked[i]];
        const edit = `${names[i]}${path.length}`;
        if ("edit" in letter)
          next[i] = { text: edit, vv: counted(here.vv, i), knows: union(here.knows, new Set([edit])) };
        else if (!file) continue;
        else {
          // An answer is an edit: it says which text goes on, knowing both.
          const kept = "keep" in letter;
          const joined = join(here.vv, file.vv);
          next[i] = {
            text: kept ? here.text : file.text,
            vv: rule === (kept ? "quiet keep" : "quiet take") ? joined : counted(joined, i),
            knows: new Set([...here.knows, ...file.knows, edit]),
          };
          open[i] = undefined;
        }
      }
      go(next, open, now, most);
    }
  }
  // Shorter histories first, so what is noted is a shortest one.
  for (let most = 1; most <= steps; most += 1)
    go(
      at.map(() => first),
      at.map(() => undefined),
      [],
      most,
    );
  return found;
}

describe("the counts of a row move with what it says, or not at all", () => {
  it.each([
    [2, 7],
    [3, 5],
  ])("%i computers, %i steps", (computers, steps) => {
    expect([...walk("both or neither", computers, steps)]).toEqual([]);
  });
  it.each(["text", "counts", "quiet keep", "quiet take"] as const)("not where only this moves: %s", (rule) => {
    // Two answers that count nothing need seven steps to meet.
    const found = walk(rule, 2, rule.startsWith("quiet") ? 7 : 6);
    if (process.env.RT_LOG) console.log(rule, Object.fromEntries(found));
    expect(found.size).toBeGreaterThan(0);
  });
});
