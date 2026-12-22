// node docs/experiments/p26-file-history/run-mutants.mjs
// Each mutant is the reference model with one line replaced; the cases and the sequences must each tell it apart.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import console from "node:console";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
import { runCases } from "./run-cases.mjs";
import { firstDifference, generate, shrink } from "./sequences.mjs";

/** [name, line as it is, line instead]; a second pair of lines where a rule is written and read in two places. */
const MUTANTS = [
  ["(control) no change", "const counted = members;", "const counted = members;"],
  ["totals by key, items by exact", "const counted = members;", 'const counted = this.#select(project, path, "key");'],
  [
    "attention ignores the mode",
    "const watched = members.slice(after + shown.length);",
    'const watched = this.#select(project, path, "key").filter((row) => !shown.includes(row));',
  ],
  ["pending items ignore the mode", "const owing = members;", 'const owing = this.#select(project, path, "key");'],
  [
    "two spellings in one Session take two places",
    "const sessions = [...new Set(hits.map((row) => row.session))];",
    "const sessions = hits.map((row) => row.session);",
  ],
  [
    "only the new end of a rename is indexed",
    "for (const end of [change.path, change.previousPath]) exacts.add(pathExact(end));",
    "for (const end of [change.path]) exacts.add(pathExact(end));",
  ],
  [
    "a later file of the old name counts as the predecessor",
    "const until = session;",
    "const until = this.#select(project, previousPaths[0], mode)[0];",
  ],
  ["the cursor does not name its mode", "const binding = [project, mode, wanted];", "const binding = [project, wanted];"],
  ["the cursor does not name its path", "const binding = [project, mode, wanted];", "const binding = [project, mode];"],
  ["complete although a Session is over K", "complete: oversize.length === 0,", "complete: true,"],
  [
    "one Session over K makes every project incomplete",
    "filter(([id, owner]) => owner === project && !this.#sessions.get(id).voided);",
    "filter(([id]) => !this.#sessions.get(id).voided);",
  ],
  [
    "a Session over K keeps its first K rows",
    "const rows = [...exacts];",
    "const rows = [...exacts].slice(0, this.#maxRows);",
  ],
  [
    "K counts changedFiles alone",
    "if (rows.length > this.#maxRows) {",
    "if (new Set(files.map(pathExact)).size > this.#maxRows) {",
  ],
  [
    "a case-only rename is hinted in key mode",
    ".filter((edge) => same(edge.from) !== same(edge.to));",
    ".filter((edge) => edge.from !== edge.to);",
  ],
  ["an ambiguous rename is certain", "const uncertain = previousPaths.length > 1 ||", "const uncertain = false &&"],
  ["a previous path is cut", "into.map((edge) => edge.from)", "into.map((edge) => edge.from.slice(0, 500))"],
  ["ties are not broken by walk order", "return right.walkSeq - left.walkSeq;", "return left.walkSeq - right.walkSeq;"],
  [
    "the cursor is an offset",
    "JSON.stringify([binding, last.completedAt, last.walkSeq])",
    "JSON.stringify([binding, after + shown.length])",
    "after = members.filter((row) => newestFirst(row, { completedAt, walkSeq }) <= 0).length;",
    "after = completedAt + 0 * (walkSeq ?? 0);",
  ],
  [
    "pathKey without its second NFC",
    "import { pathExact, pathKey } from",
    "import { pathExact } from",
    "const ATTENTION_SHOWN = 3;",
    'const ATTENTION_SHOWN = 3;\nconst pathKey = (exact) => exact.normalize("NFC").toLowerCase();',
  ],
  [
    "pathExact cuts ./ before it joins //",
    "import { pathExact, pathKey } from",
    "import { pathKey } from",
    "const ATTENTION_SHOWN = 3;",
    `const ATTENTION_SHOWN = 3;
const pathExact = (stored) =>
  stored.replaceAll("\\\\", "/").replace(/^(\\.\\/)+/, "").replace(/\\/+/g, "/").replace(/\\/$/, "");`,
  ],
  ["an edit leaves the old rows", "    this.#unindex(session);\n    session.files", "    session.files"],
];
const SEEDS = [1, 2, 3, 4, 5, 6];

const directory = mkdtempSync(join(tmpdir(), "p26-mutants-"));
const source = readFileSync(new URL("./reference-model.mjs", import.meta.url), "utf8").replace(
  '"./truth.mjs"',
  JSON.stringify(new URL("./truth.mjs", import.meta.url).href),
);

function bySequence(Model) {
  const config = { maxRows: 40, bulk: 60 };
  const create = () => new Model({ maxRows: config.maxRows });
  for (const seed of SEEDS) {
    const sequence = generate({ ...config, seed, steps: 50 });
    const found = firstDifference(create, sequence, config);
    if (!found) continue;
    const fails = (steps) => firstDifference(create, steps, config)?.problem.kind === found.problem.kind;
    return { seed, found, shortest: shrink(sequence.slice(0, found.index + 1), fails) };
  }
  return undefined;
}

try {
  for (const [index, [name, ...edits]] of MUTANTS.entries()) {
    let text = source;
    for (let at = 0; at < edits.length; at += 2) {
      assert.equal(text.split(edits[at]).length, 2, `The line of "${name}" must occur once.`);
      text = text.replace(edits[at], () => edits[at + 1]);
    }
    const file = join(directory, `mutant-${index}.mjs`);
    writeFileSync(file, text);
    const { ReferenceModel } = await import(pathToFileURL(file).href);
    const red = runCases(() => new ReferenceModel()).filter((result) => result.problems.length > 0);
    const sequence = bySequence(ReferenceModel);
    const control = name.startsWith("(control)");
    const caught = red.length > 0 || sequence !== undefined;
    if (caught === control) process.exitCode = 1;
    console.log(`${caught ? "RED  " : "green"} ${name}`);
    if (red.length > 0) {
      const { kind, actual, expected } = red[0].problems[0];
      const short = (value) => String(value).slice(0, 110);
      console.log(`      cases: ${red.length} red; "${red[0].fixture}": ${short(kind)}: ${short(actual)}, not ${short(expected)}`);
    }
    if (sequence) console.log(`      sequences: seed ${sequence.seed}, ${sequence.found.problem.kind}, shrunk to ${sequence.shortest.length} steps`);
    else if (!control) console.log("      sequences: not seen (needs a case)");
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
