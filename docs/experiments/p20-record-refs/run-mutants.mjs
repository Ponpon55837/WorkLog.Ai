// node docs/experiments/p20-record-refs/run-mutants.mjs --part 1/4   (then 2/4, 3/4 and 4/4; they can run at the same time)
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
const TRIGGERS_END = 'return all.join("\\n");';
const DELETE_MARK = 'on("DELETE", table, mark(table, "OLD.id")),';
const INSERT_DERIVED = "INSERT INTO record_refs SELECT ?, ?, column1, column2, column3, column4, column5 FROM (";
const LINK_FROM = `SELECT 'link_from_' || relation, '', 'session', session_id, NULL FROM session_links
      WHERE id = :key AND removed_at IS NULL`;
const LINK_TO = `
    UNION ALL SELECT 'link_to_' || relation, '', 'session', related_session_id, NULL FROM session_links
      WHERE id = :key AND removed_at IS NULL`;
const CLOSER = "AND source = 'agent' AND actor_session_id <> ''`,";

/** A trigger added after the driver's own. */
const trigger = (sql) => `return all.join("\\n") + ${JSON.stringify(sql)};`;
/** Marks the live links of the Session when one of these columns of it changes. */
const markLinksOn = (column) =>
  trigger(`CREATE TEMP TRIGGER mutant_links AFTER UPDATE OF ${column} ON main.sessions BEGIN
    INSERT INTO ref_dirty SELECT 'session_links', l.id FROM session_links l
    WHERE (l.session_id = NEW.id OR l.related_session_id = NEW.id)
      AND NOT EXISTS (SELECT 1 FROM ref_dirty d WHERE d.owner = 'session_links' AND d.key = l.id); END;`);
const linkSql = (from, to) => [LINK_FROM, from, LINK_TO, to];
const onBothEnds = (extra) => linkSql(`${LINK_FROM}${extra}`, `${LINK_TO}${extra}`);

/** [name, the problem kind its broken property must show, line as it is, line instead, ...more pairs]. */
const MUTANTS = [
  ["(control) no change", "", LINK_FROM, LINK_FROM],
  // The 20 of the first round.
  [
    "01 the page's section sources are left out",
    "missing edge",
    PAGE_FROM,
    PAGE_FROM.replace("${blocks", "json_each('[]') none, ${blocks"),
  ],
  [
    "02 the report's section sources are left out",
    "missing edge",
    "...REPORT_SECTIONS.map(",
    "...REPORT_SECTIONS.slice(0, 0).map(",
  ],
  [
    "03 deleting a target deletes the edges to it",
    "missing edge",
    TRIGGERS_END,
    trigger(
      "CREATE TEMP TRIGGER mutant_target AFTER DELETE ON main.sessions BEGIN DELETE FROM record_refs WHERE dst_id = OLD.id; END;",
    ),
  ],
  ["04 the slot is always empty", "missing edge", "CAST(b.key AS TEXT)", "''"],
  [
    "05 a corrected source keeps its old edges",
    "extra edge",
    '"DELETE FROM record_refs WHERE src_type = ? AND src_id = ?"',
    '"DELETE FROM record_refs WHERE src_type = ? AND src_id = ? AND 0"',
    "`INSERT INTO record_refs SELECT",
    "`INSERT OR REPLACE INTO record_refs SELECT",
    '"INSERT INTO record_refs VALUES',
    '"INSERT OR REPLACE INTO record_refs VALUES',
  ],
  [
    "06 the project is the target's",
    "wrong project",
    INSERT_DERIVED,
    INSERT_DERIVED.replace("column5", "COALESCE((SELECT project_id FROM sessions WHERE id = column4), column5)"),
  ],
  [
    "07 the page is derived from its stored versions",
    "extra edge",
    PAGE_FROM,
    PAGE_FROM.replace(
      "knowledge_pages p",
      "(SELECT page_id AS id, project_id, sections_json FROM knowledge_page_versions) p",
    ),
  ],
  [
    "08 a voided source has no references",
    "missing edge",
    ...onBothEnds(
      " AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = session_links.session_id AND s.voided_at IS NOT NULL)",
    ),
    TRIGGERS_END,
    markLinksOn("voided_at"),
  ],
  [
    "09 archived knowledge has no source",
    "missing edge",
    "FROM knowledge WHERE id = :key AND session_id",
    "FROM knowledge WHERE id = :key AND status <> 'archived' AND session_id",
  ],
  [
    "10 a removed link is still a reference",
    "extra edge",
    ...linkSql(LINK_FROM.replace(" AND removed_at IS NULL", ""), LINK_TO.replace(" AND removed_at IS NULL", "")),
  ],
  [
    "11 a reversed feedback is still evidence",
    "extra edge",
    "AND session_id <> '' AND reversed_at IS NULL",
    "AND session_id <> ''",
  ],
  [
    "12 a deleted link leaves no mark",
    "extra edge",
    DELETE_MARK,
    'on("DELETE", table, table === "session_links" ? "SELECT 1;" : mark(table, "OLD.id")),',
  ],
  // The first round's "a moved Session leaves its links' project" is the right behaviour now; this is its inverse.
  ["13 a moved Session rewrites its links (replaces round 1's)", "rewritten", TRIGGERS_END, markLinksOn("project_id")],
  [
    "14 damaged JSON is not guarded",
    "threw",
    "`json_each(CASE WHEN json_valid(${column}) THEN ${column} ELSE '[]' END) b`",
    "`json_each(${column}) b`",
    "`json_type(CASE WHEN json_valid(${column}) THEN ${column} ELSE 'null' END) = 'array'`",
    "`json_type(${column}) = 'array'`",
  ],
  ["15 an object is read as a list of sections", "extra edge", 'AND ${isList("p.sections_json")} AND', "AND"],
  [
    "16 an issue number keeps its spelling",
    "extra edge",
    "for (const number of numbers) insert.run",
    "for (const number of new Set(item?.text.match(/(?<=#)\\d+/g) ?? [])) insert.run",
  ],
  [
    "17 a range of issues gives only its ends",
    "missing edge",
    "number <= last; number += 1",
    "number <= last; number += Math.max(1, last - first)",
  ],
  ["18 totals count edges as references", "refsTo", "COUNT(DISTINCT json_array(role, src_type, src_id))", "COUNT(*)"],
  [
    "19 a missing target has no references",
    "refsTo",
    "const shown = items.slice(0, limit);",
    "const shown = table && !target ? [] : items.slice(0, limit);",
    "items.length > limit ? JSON",
    "shown.length > 0 && items.length > limit ? JSON",
  ],
  [
    "20 the cursor is an offset",
    "paging while facts change",
    'cursor === undefined ? ["", "", ""] : JSON.parse(cursor)',
    '["", "", ""]',
    "ORDER BY role, src_type, src_id LIMIT ?",
    "ORDER BY role, src_type, src_id LIMIT ? OFFSET ${Number(cursor ?? 0)}",
    "JSON.stringify([last.role, last.src_type, last.src_id])",
    "String(Number(cursor ?? 0) + (last ? shown.length : 0))",
  ],
  // The link rule and the new roles.
  [
    "21 a delete mark carries the link's two ends, not its id",
    "extra edge",
    DELETE_MARK,
    'on("DELETE", table, mark(table, table === "session_links" ? "json_array(OLD.session_id, OLD.related_session_id)" : "OLD.id")),',
  ],
  [
    "22 a link edge stores the source Session's project",
    "wrong project",
    ...linkSql(
      LINK_FROM.replace("NULL FROM", "(SELECT project_id FROM sessions WHERE id = session_id) FROM"),
      LINK_TO.replace("NULL FROM", "(SELECT project_id FROM sessions WHERE id = session_id) FROM"),
    ),
  ],
  ["23 a link writes one end only", "missing edge", LINK_TO, ""],
  [
    "24 the paging key lacks src_type",
    "refsTo",
    '["", "", ""] : JSON.parse(cursor)',
    '["", ""] : JSON.parse(cursor)',
    "AND (role, src_type, src_id) > (?, ?, ?)",
    "AND (role, src_id) > (?, ?)",
    "ORDER BY role, src_type, src_id LIMIT ?",
    "ORDER BY role, src_id LIMIT ?",
    "JSON.stringify([last.role, last.src_type, last.src_id])",
    "JSON.stringify([last.role, last.src_id])",
  ],
  ["25 the closer is left out", "missing edge", CLOSER, "AND 0`,"],
  ["26 a web edit counts as the Session closing", "extra edge", CLOSER, "AND actor_session_id <> ''`,"],
  [
    "27 only the latest closing event of a closed item counts",
    "missing edge",
    CLOSER,
    `AND source = 'agent' AND actor_session_id <> '' AND id = (SELECT e.id FROM outstanding_item_events e
      JOIN outstanding_items i ON i.id = e.item_id AND i.status = e.to_status
      WHERE e.item_id = outstanding_item_events.item_id ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1)\`,`,
    // Faithful to that meaning: a change of the item or a new event marks all of its events again.
    TRIGGERS_END,
    trigger(
      ["UPDATE ON main.outstanding_items", "INSERT ON main.outstanding_item_events"]
        .map(
          (event, index) => `CREATE TEMP TRIGGER mutant_latest_${index} AFTER ${event} BEGIN
            INSERT INTO ref_dirty SELECT 'outstanding_item_events', e.id FROM outstanding_item_events e
            WHERE e.item_id = NEW.${index === 0 ? "id" : "item_id"} AND NOT EXISTS
              (SELECT 1 FROM ref_dirty d WHERE d.owner = 'outstanding_item_events' AND d.key = e.id); END;`,
        )
        .join(""),
    ),
  ],
  [
    "28 the cleanup evidence is left out",
    "missing edge",
    "FROM outstanding_cleanup_proposal_evidence WHERE id = :key`",
    "FROM outstanding_cleanup_proposal_evidence WHERE id = :key AND 0`",
  ],
  ["29 the confirmer is left out", "missing edge", "AND last_confirmed_session_id <> ''`", "AND 0`"],
  [
    "30 an issue is looked up across projects",
    "refsTo",
    'dstType === "issue" ? " AND project_id IS ?" : ""',
    '""',
    'dstType === "issue" ? [dstType, dstId, projectId] : [dstType, dstId]',
    "[dstType, dstId]",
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
  for (const [index, [name, expected, ...edits]] of CHOSEN.entries()) {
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
    // Red is not enough: some case must show the kind of difference that the broken property makes.
    const shown = red.find(({ problems }) => problems.some(({ kind }) => kind === expected));
    const bySeed = sequence?.found.problem.kind === expected;
    if (control ? caught : !shown && !bySeed) missed += 1;
    console.log(`${caught ? "RED  " : "green"} ${name}${!control && !shown && !bySeed ? ` — NO "${expected}"` : ""}`);
    if (shown) {
      const { kind, detail } = shown.problems.find((problem) => problem.kind === expected);
      console.log(`      cases: ${red.length} red; "${shown.name}": ${kind}: ${detail.slice(0, 150)}`);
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
