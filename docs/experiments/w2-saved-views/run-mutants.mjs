// node docs/experiments/w2-saved-views/run-mutants.mjs
// Each wrong version is the prototype with one text replaced; the control must pass and every other one must fail.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, URL } from "node:url";
import { CASES, runHistory } from "./check.mjs";

const HISTORIES = 400;
/** [name, text as it is, text instead] */
const MUTANTS = [
  ["(control) no change", "const shown = filtersOf(query);", "const shown = filtersOf(query);"],
  ["last 7 days starts 7 days ago", 'from: "today-6"', 'from: "today-7"'],
  ["last 7 days is stored as the dates of today", 'from: "today-6", to: "today" }', 'from: resolveDay("today-6", today), to: today }'],
  [
    "a day is 24 hours",
    "const date = new Date(year, month - 1, day - Number(match[1] ?? 0));",
    "const date = new Date(new Date(year, month - 1, day).getTime() - Number(match[1] ?? 0) * 86_400_000);",
  ],
  [
    "the day is taken in UTC",
    "return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;",
    "return date.toISOString().slice(0, 10);",
  ],
  [
    "a fixed range that equals the preset is stored as relative",
    "return filtersOf({ ...rest, from, to });",
    'return filtersOf(from === resolveDay("today-6", today) && to === today ? { ...rest, from: "today-6", to } : { ...rest, from, to });',
  ],
  ["fixing a relative screen keeps it relative", '= requestOf(query, today);\n', "= query;\n"],
  ["an unknown day means no bound", "if (!match) return value;", 'if (!match) return /^\\d{4}-/.test(value) ? value : "";'],
  ["opening only adds to the filters on screen", "&& !FILTER_KEYS.includes(key)", ""],
  ["opening keeps the page", 'key !== "page" && ', ""],
  ["opening drops the other tab's filters", "...Object.fromEntries(kept), ", ""],
  ["voided is not part of a view", '"to", "voided"]', '"to"]'],
  ["a paused project is not named", ': "not_tracked";', ": undefined;"],
  ["a deleted project is not named", 'if (!project) return "missing";', "if (!project) return undefined;"],
  ["a save is not read back", 'return holds(storage, name, address) ? "saved" : "failed";', 'return "saved";'],
  [
    "a refused save is reported as saved",
    'return holds(storage, name, address) ? "saved" : "failed";\n  } catch {\n    return "failed";',
    'return holds(storage, name, address) ? "saved" : "failed";\n  } catch {\n    return "saved";',
  ],
  [
    "a rename removes the old name first",
    "const outcome = saveView(storage, name, address);",
    "storage.removeItem(VIEW_PREFIX + oldName);\n    const outcome = saveView(storage, name, address);",
  ],
  [
    "a rename replaces another view",
    "const outcome = saveView(storage, name, address);",
    "const outcome = saveView(storage, name, address, { replace: true });",
  ],
  ["a save replaces without asking", "if (!replace && ", "if (false && "],
  ["every stored setting is listed as a view", "if (key?.startsWith(VIEW_PREFIX))", "if (key)"],
  ["a blocked storage reads as no views", "return undefined;\n  }\n}\n\nfunction holds", "return [];\n  }\n}\n\nfunction holds"],
  [
    "the mark ignores the dates",
    "view.address === shown)",
    'view.address.replace(/&?(from|to)=[^&]*/g, "") === shown.replace(/&?(from|to)=[^&]*/g, ""))',
  ],
];

const directory = mkdtempSync(join(tmpdir(), "saved-views-mutants-"));
const source = readFileSync(new URL("./model.mjs", import.meta.url), "utf8");
let wrong = 0;
try {
  for (const [index, [name, before, after]] of MUTANTS.entries()) {
    if (source.split(before).length !== 2) throw new Error(`"${name}": its text is not in the model exactly once`);
    const file = join(directory, `mutant-${index}.mjs`);
    writeFileSync(file, source.replace(before, () => after));
    const model = await import(pathToFileURL(file).href);
    const red = CASES.filter(([, run]) => fails(() => run(model))).length;
    let firstSeed;
    for (let seed = 1; seed <= HISTORIES && firstSeed === undefined; seed += 1)
      if (fails(() => runHistory(model, seed))) firstSeed = seed;
    const caught = red > 0 || firstSeed !== undefined;
    const expected = index > 0;
    if (caught !== expected) wrong += 1;
    console.log(
      `${caught === expected ? "ok  " : "BAD "} ${caught ? "red  " : "green"} cases ${red}/${CASES.length}, history ${firstSeed ? `seed ${firstSeed}` : "-"}  ${name}`,
    );
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
console.log(`${MUTANTS.length - 1} wrong versions, ${wrong} unexpected`);
process.exitCode = wrong ? 1 : 0;

function fails(run) {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}
