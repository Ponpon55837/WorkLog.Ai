// The bulk button, as an addition to the product lab of `../p40-two-formulas/`: it only fills the same map of choices that
// one press a question fills, so there is no second way to write.
//   S            the listed rows whose vectors diverge or have no order; not a deleted row, not equal vectors
//   question(k)  the rows of S joined by `supersedes_id`, answered together
//   bulk(S, side) = { k -> side : k in S }        O(|S|)
import { createHash } from "node:crypto";
import "../p40-two-formulas/product.mjs";
import { edit } from "../p40-two-formulas/edits.mjs";

// Found here: "local" was noted only for a row the import does not write. A page whose text comes from the file is
// written, so the kept title got no version, and both computers asked again at every exchange. A choice gives its version
// whichever side it takes and whatever else is written: join of both + 1. `choiceOf.fileOnly`: the rule as it was.
globalThis.choiceOf = { fileOnly: false };
edit({
  "/p40-import-rule/rule.mjs": [['if (choices.get(key) === "file" && own !== undefined) return put(', 'if ((globalThis.choiceOf.fileOnly ? choices.get(key) === "file" : choices.has(key)) && own !== undefined) return put(']],
});

const answer = await import("../p40-import-answer/lab.mjs");
const { emptied } = await import("../p40-two-formulas/emptied.mjs");
const { RULES, importFile } = await import("../p40-import-answer/rule.mjs");
export const { flag, lib, content, versions } = answer;
export const RULE = RULES["answer + formula"];
flag.start(RULE, undefined, "own");

/** The rows of the file as they are looked up beside the local ones. */
export const rowsOfFile = (file) => new Map(content.TABLES.flatMap((table) => file.bundle.tables[table].map((row) => [`${table} ${row.id}`, row])));
export const rowOf = (db, key) => {
  const [table, id] = key.split(" ");
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
};

/**
 * The Knowledge items an import with these answers would leave with no active version, from its plan and before it writes:
 *   active after(x) = written(x) ? active in the file(x) : active here(x)
 * The step that holds rows cannot change this: "active" is the row's own state, held or not. The lab's own preview reads
 * the database after the import, so it could not say what an answer opens.
 */
export function emptiedByPlan({ store: { db } }, file, { verdicts, blocked }, choices) {
  const sent = new Map(file.bundle.tables.knowledge.map((row) => [row.id, row]));
  const stored = new Map(db.prepare("SELECT id, supersedes_id, CASE WHEN status_overridden THEN 'active' ELSE status END AS status FROM knowledge").all().map((row) => [row.id, row]));
  const writes = (id) => {
    const key = `knowledge ${id}`;
    return choices.has(key) ? choices.get(key) === "file" || !stored.has(id) : ["add", "apply"].includes(verdicts.get(key)) && !blocked.has(key);
  };
  const now = new Map([...stored, ...[...sent].filter(([id]) => writes(id))]);
  const active = (rows) => new Set([...rows].filter(([, { status }]) => status === "active").map(([id]) => id));
  const earlier = new Map([...now].map(([id, { supersedes_id: old }]) => [id, old]));
  const [here, there] = [active(stored), active(sent)];
  return emptied({ earlier, here, sent: there, after: active(now) }).flatMap((g) => g.filter((id) => here.has(id) || there.has(id)).map((id) => `knowledge ${id}`));
}
export function preview(machine, file, choices = new Map()) {
  const outcome = importFile(machine, file, { rule: RULE, choices, dry: true });
  for (const key of emptiedByPlan(machine, file, outcome, choices)) outcome.listed.set(key, { why: "no version left", cause: [], also: outcome.listed.get(key)?.why });
  return outcome;
}
export const apply = (machine, file, choices = new Map()) => importFile(machine, file, { rule: RULE, choices });

/** S of a listing: key -> why. */
export const inQuestion = (listed) => [...listed].filter(([, { why, also }]) => [why, also].some((each) => each === "diverged" || each === "unknown")).map(([key]) => key);

/** The questions of S: union-find over the links of its Knowledge rows (here and in the file); any other row is its own. */
export function questionsOf(db, file, keys) {
  const theirs = rowsOfFile(file);
  const parent = new Map(keys.map((key) => [key, key]));
  const root = (key) => {
    while (parent.get(key) !== key) key = parent.get(key);
    return key;
  };
  const link = db.prepare("SELECT supersedes_id AS id FROM knowledge WHERE id = ?");
  for (const key of keys) {
    if (!key.startsWith("knowledge ")) continue;
    const seen = new Set([key]);
    // Through rows that are not in question too: O and R are one question also when N between them is not.
    for (let at = key; ; ) {
      const id = at.slice("knowledge ".length);
      const next = link.get(id)?.id ?? theirs.get(at)?.supersedes_id;
      if (!next || seen.has(`knowledge ${next}`)) break;
      at = `knowledge ${next}`;
      seen.add(at);
      if (!parent.has(at)) parent.set(at, at);
      parent.set(root(key), root(at));
    }
  }
  const all = new Map();
  for (const key of keys) all.set(root(key), [...(all.get(root(key)) ?? []), key]);
  return [...all.values()];
}
/** What a preview is of: the file, the answers and the rows here. The import takes the number back and stops if it is another. */
export const planOf = (machine, file, choices = new Map(), parts = ["file", "choices", "rows"]) => {
  const of = { file: () => [file.bundle.tables, [...file.vectors].sort()], choices: () => [...choices].sort(), rows: () => [...versions.contentsOf(machine.store.db), ...versions.vectorsOf(machine.store.db)] };
  return createHash("sha256").update(JSON.stringify(parts.map((part) => of[part]()))).digest("hex");
};
export const applyPlan = (machine, file, choices, expected, parts) => (planOf(machine, file, choices, parts) === expected ? apply(machine, file, choices) : "import_plan_changed");
export const bulk = (keys, side) => new Map(keys.map((key) => [key, side]));

export const TIMES = { sessions: "content_updated_at", knowledge: "updated_at", session_decisions: "reviewed_at", outstanding_items: "updated_at", knowledge_pages: "updated_at" };
export const timeOf = (table, row) => row[TIMES[table]] ?? row.updated_at ?? row.created_at ?? "";
