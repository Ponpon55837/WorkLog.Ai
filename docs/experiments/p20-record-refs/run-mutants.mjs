// node docs/experiments/p20-record-refs/run-mutants.mjs --part 1/3   (then 2/3 and 3/3; they can run at the same time)
// Each mutant is the reference driver with a line or two replaced; the cases or the sequences must tell it apart.
import assert from "node:assert/strict";
import console from "node:console";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { pathToFileURL, URL } from "node:url";
import { parseArgs } from "node:util";
import { runCases } from "./run-cases.mjs";
import { firstDifference, generate, shrink } from "./sequences.mjs";

const PAGE_FROM = 'FROM knowledge_pages p, ${blocks("p.sections_json")}, ${sources(block)}';
const DELETED_LINK = 'all.push(on("DELETE", "session_links", mark("session_links", pair("OLD"))));';
const MOVED_SESSION = 'all.push(on("UPDATE OF project_id", "sessions", outgoing));';
const INSERT_DERIVED = "INSERT INTO record_refs SELECT ?, ?, column1, column2, column3, column4, column5, NULL";
const LINK_LIVE = "l.related_session_id = :key ->> 1 AND l.removed_at IS NULL";

/** [name, line as it is, line instead, ...more pairs]. */
const MUTANTS = [
  ["(control) no change", LINK_LIVE, LINK_LIVE],
  [
    "1 the page's section sources are left out",
    PAGE_FROM,
    `${PAGE_FROM.replace("${blocks", "json_each('[]') none, ${blocks")}`,
  ],
  ["1 the report's section sources are left out", "...REPORT_SECTIONS.map(", "...REPORT_SECTIONS.slice(0, 0).map("],
  [
    "2 deleting a target deletes the edges to it",
    MOVED_SESSION,
    `${MOVED_SESSION} all.push(on("DELETE", "sessions", "DELETE FROM record_refs WHERE dst_id = OLD.id;"));`,
  ],
  ["3 the slot is always empty", "CAST(b.key AS TEXT)", "''"],
  [
    "4 a corrected source keeps its old edges",
    "AND src_id = ? AND ${roles}`",
    "AND src_id = ? AND ${roles} AND 0`",
    "`INSERT INTO record_refs SELECT",
    "`INSERT OR REPLACE INTO record_refs SELECT",
    '"INSERT INTO record_refs VALUES',
    '"INSERT OR REPLACE INTO record_refs VALUES',
  ],
  [
    "5 the project is the target's",
    INSERT_DERIVED,
    INSERT_DERIVED.replace("column5", "COALESCE((SELECT project_id FROM sessions WHERE id = column4), column5)"),
  ],
  [
    "6 the page is derived from its stored versions",
    PAGE_FROM,
    PAGE_FROM.replace(
      "knowledge_pages p",
      "(SELECT page_id AS id, project_id, sections_json FROM knowledge_page_versions) p",
    ),
  ],
  [
    "a voided source has no references",
    LINK_LIVE,
    `${LINK_LIVE} AND s.voided_at IS NULL`,
    '"UPDATE OF project_id", "sessions"',
    '"UPDATE OF project_id, voided_at", "sessions"',
  ],
  [
    "archived knowledge has no source",
    "FROM knowledge WHERE id = :key AND session_id",
    "FROM knowledge WHERE id = :key AND status <> 'archived' AND session_id",
  ],
  ["a removed link is still a reference", LINK_LIVE, "l.related_session_id = :key ->> 1"],
  ["a reversed feedback is still evidence", "AND session_id <> '' AND reversed_at IS NULL", "AND session_id <> ''"],
  ["a deleted link leaves no mark", DELETED_LINK, ""],
  ["a moved Session leaves its links' project", MOVED_SESSION, ""],
  [
    "damaged JSON is not guarded",
    "`json_each(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END) b`",
    "`json_each(${column}) b`",
    "`json_type(CASE WHEN json_valid(${column}) THEN ${column} ELSE 'null' END) = 'array'`",
    "`json_type(${column}) = 'array'`",
  ],
  ["an object is read as a list of sections", 'AND ${isList("p.sections_json")} AND', "AND"],
  [
    "an issue number keeps its spelling",
    "for (const number of numbers) insert.run",
    "for (const number of new Set(item?.text.match(/(?<=#)\\d+/g) ?? [])) insert.run",
  ],
  [
    "a range of issues gives only its ends",
    "number <= last; number += 1",
    "number <= last; number += Math.max(1, last - first)",
  ],
  ["totals count edges as references", "COUNT(DISTINCT json_array(role, src_type, src_id))", "COUNT(*)"],
  [
    "a missing target has no references",
    "const shown = items.slice(0, limit);",
    "const shown = table && !target ? [] : items.slice(0, limit);",
    "items.length > limit ? JSON",
    "shown.length > 0 && items.length > limit ? JSON",
  ],
  [
    "the cursor is an offset",
    'cursor === undefined ? ["", "", ""] : JSON.parse(cursor)',
    '["", "", ""]',
    "ORDER BY role, src_type, src_id LIMIT ?",
    "ORDER BY role, src_type, src_id LIMIT ? OFFSET ${Number(cursor ?? 0)}",
    "JSON.stringify([last.role, last.src_type, last.src_id])",
    "String(Number(cursor ?? 0) + (last ? shown.length : 0))",
  ],
];
const SEEDS = [1, 2, 3, 4, 5, 6];

const { values } = parseArgs({ options: { part: { type: "string", default: "1/1" } } });
const [part, parts] = values.part.split("/").map(Number);
assert.ok(part >= 1 && part <= parts, "--part is K/N with 1 <= K <= N.");
/** The control runs in every part. */
const CHOSEN = MUTANTS.filter((_, index) => index === 0 || index % parts === part - 1);

const directory = mkdtempSync(join(tmpdir(), "p20-mutants-"));
const source = ["./world.mjs", "../../../packages/storage/dist/outstanding-item-relevance.js"].reduce(
  (text, path) => text.replace(JSON.stringify(path), JSON.stringify(new URL(path, import.meta.url).href)),
  readFileSync(new URL("./reference-driver.mjs", import.meta.url), "utf8"),
);

function bySequence(Driver) {
  for (const seed of SEEDS) {
    const sequence = generate({ seed, steps: 120 });
    const found = firstDifference(Driver, sequence);
    if (!found) continue;
    const fails = (steps) => firstDifference(Driver, steps)?.problem.kind === found.problem.kind;
    return { seed, found, shortest: shrink(sequence.slice(0, found.index + 1), fails) };
  }
  return undefined;
}

const started = performance.now();
let missed = 0;
try {
  for (const [index, [name, ...edits]] of CHOSEN.entries()) {
    let text = source;
    for (let at = 0; at < edits.length; at += 2) {
      assert.equal(text.split(edits[at]).length, 2, `The line of "${name}" must occur once: ${edits[at]}`);
      text = text.replace(edits[at], () => edits[at + 1]);
    }
    const file = join(directory, `mutant-${index}.mjs`);
    writeFileSync(file, text);
    const { Driver } = await import(pathToFileURL(file).href);
    const red = runCases(Driver).filter(({ problems }) => problems.length > 0);
    const sequence = bySequence(Driver);
    const caught = red.length > 0 || sequence !== undefined;
    const control = name.startsWith("(control)");
    if (caught === control) missed += 1;
    console.log(`${caught ? "RED  " : "green"} ${name}`);
    if (red.length > 0) {
      const { kind, detail } = red[0].problems[0];
      console.log(`      cases: ${red.length} red; "${red[0].name}": ${kind}: ${detail.slice(0, 150)}`);
    }
    if (sequence)
      console.log(
        `      sequences: seed ${sequence.seed}, ${sequence.found.problem.kind}, shrunk to ${sequence.shortest.length} entries`,
      );
    else if (!control) console.log("      sequences: not seen");
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
const seconds = ((performance.now() - started) / 1000).toFixed(1);
console.log(
  `part ${values.part}: ${CHOSEN.length - 1} mutants and a control, ${missed} with the wrong colour (${seconds} s)`,
);
process.exitCode = missed > 0 ? 1 : 0;
