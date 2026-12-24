// Every wrong version the spec names (and a few beside it), each really broken: some change the definition, some patch a
// copy of the built framework, some add what the product must not have.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { issueSpansIn } from "../../../packages/storage/dist/outstanding-item-relevance.js";
import { complete, K, recordRefs } from "./projection.mjs";

const built = fileURLToPath(new URL("../../../packages/storage/dist/projector/projector.js", import.meta.url));
const directory = mkdtempSync(join(tmpdir(), "p25-mutants-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));

/** The built framework with one text replaced. */
async function patched(name, from, to) {
  let text = readFileSync(built, "utf8").replaceAll(/from "(\.\.\/[^"]+)"/g, (_, path) => {
    return `from "${pathToFileURL(join(built, "..", path)).href}"`;
  });
  if (text.split(from).length !== 2) throw new Error(`${name}: the patched text is not there exactly once`);
  text = text.replace(from, to);
  const file = join(directory, `${name}.mjs`);
  writeFileSync(file, text);
  return import(pathToFileURL(file).href);
}

/** The definition with the rows of each owner replaced. */
const rows = (edit) => (definition) => ({
  ...definition,
  derive(db, owner) {
    const derived = definition.derive(db, owner);
    return { ...derived, rows: { record_refs: edit(derived.rows.record_refs, db, owner, derived) } };
  },
});
const with_ = (change, options) => (version) => recordRefs({ ...options, version, change });
const ref = ({ type, id }, dst) => ({ src_type: type, src_id: id, dst_id: dst });
const itemOf = (db, id) => db.prepare("SELECT * FROM outstanding_items WHERE id = ?").get(id);
const numbersWith = (read) =>
  rows((list, db, owner) => {
    const item = owner.type === "outstanding_item" ? itemOf(db, owner.id) : undefined;
    if (!item || item.status !== "pending" || typeof item.text !== "string" || list.length === 0) return list;
    return [...new Set(read(item))].map((dst) => ref(owner, dst));
  });

export const MUTANTS = {
  "none (control)": { definitionOf: with_((definition) => definition) },
  "old rows stay after a correction": {
    framework: await patched("add-only", "write(`DELETE FROM ${table} WHERE ${at}`, key, gone);", ""),
  },
  "rows go when their target is deleted": {
    schema: `CREATE TRIGGER mutant_target AFTER DELETE ON sessions BEGIN
      DELETE FROM record_refs WHERE dst_id = OLD.id; END`,
  },
  "no row for a target that is not there": {
    definitionOf: with_(
      rows((list, db, { type }) =>
        type === "outstanding_item"
          ? list
          : list.filter((row) => db.prepare("SELECT 1 FROM sessions WHERE id = ?").get(row.dst_id)),
      ),
    ),
  },
  "one row per section": {
    definitionOf: with_(
      rows((list, db, owner) => {
        if (owner.type !== "knowledge_page" || list.length === 0) return list;
        const { sections_json: json } = db.prepare("SELECT * FROM knowledge_pages WHERE id = ?").get(owner.id);
        const known = new Set(list.map((row) => row.dst_id));
        return JSON.parse(json)
          .flatMap((section) => (Array.isArray(section?.sourceSessionIds) ? section.sourceSessionIds : []))
          .filter((id) => known.has(id))
          .map((id) => ref(owner, id));
      }),
    ),
  },
  "an owner without its type": {
    definitionOf: with_((definition) => ({
      ...definition,
      sourceKeys: Object.fromEntries(definition.entityTypes.map((type) => [type, ["src_id"]])),
    })),
  },
  "status is not looked at": {
    definitionOf: with_(
      rows((list, db, owner) => {
        const item = owner.type === "outstanding_item" ? itemOf(db, owner.id) : undefined;
        if (!item || item.status === "pending" || typeof item.text !== "string") return list;
        return [...new Set(issueSpansIn(item.text).map(([first]) => `${item.project_id}#${first}`))].map((dst) =>
          ref(owner, dst),
        );
      }),
    ),
  },
  "rows stay after an item is closed": {
    definitionOf: with_(
      rows((list, db, owner) => {
        const item = owner.type === "outstanding_item" ? itemOf(db, owner.id) : undefined;
        if (!item || item.status === "pending") return list;
        return db.prepare("SELECT * FROM record_refs WHERE src_type = ? AND src_id = ?").all(owner.type, owner.id);
      }),
    ),
  },
  "numbers as they are written": {
    definitionOf: with_(
      numbersWith(({ project_id: project, text }) => {
        const spans = issueSpansIn(text).filter(([first, last]) => last > first);
        const inside = spans.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => `${a + i}`));
        const single = [...text.matchAll(/(?<![\w&])#(\d{1,7})\b(?!\.\d)|\/(?:issues|pull)\/(\d{1,7})\b/g)];
        return [...single.map((match) => match[1] ?? match[2]), ...inside].map((number) => `${project}#${number}`);
      }),
    ),
  },
  "only the two ends of a range": {
    definitionOf: with_(
      numbersWith(({ project_id: project, text }) =>
        issueSpansIn(text)
          .flat()
          .map((number) => `${project}#${number}`),
      ),
    ),
  },
  "issues of every project in one key": {
    definitionOf: with_(
      numbersWith(({ text }) =>
        issueSpansIn(text)
          .flat()
          .map((number) => `#${number}`),
      ),
    ),
  },
  "the first K rows are kept": {
    definitionOf: with_(
      (definition) => ({
        ...definition,
        derive(db, owner) {
          const derived = definition.derive(db, owner);
          const list = derived.rows.record_refs;
          return list.length > K
            ? { rows: { record_refs: list.slice(0, K) }, skips: [{ reason: "oversized", projectId: null }] }
            : derived;
        },
      }),
      { k: 1_000_000 },
    ),
  },
  "K is a row too low": { definitionOf: with_((definition) => definition, { k: K - 1 }) },
  "B is a byte too low": { definitionOf: with_((definition) => definition, { b: 1_048_575 }) },
  "B is a byte too high": { definitionOf: with_((definition) => definition, { b: 1_048_577 }) },
  "completeness without the type": {
    complete: (db, isCurrent, definition, type, projectIds) =>
      definition.entityTypes.every((each) => complete(db, isCurrent, definition, each, projectIds)),
  },
  "ids are trimmed and lower-cased": {
    definitionOf: with_(
      rows((list, _db, { type }) =>
        type === "outstanding_item"
          ? list
          : [...new Map(list.map((row) => [row.dst_id.trim().toLowerCase(), row]))].map(([dst, row]) => ({
              ...row,
              dst_id: dst,
            })),
      ),
    ),
  },
  "damaged data gives no skip": {
    definitionOf: with_((definition) => ({
      ...definition,
      derive: (db, owner) => ({ ...definition.derive(db, owner), skips: [] }),
    })),
  },
  "the walk leaves out the reports": {
    definitionOf: with_((definition) => ({
      ...definition,
      enumerate(db, after, limit) {
        const batch = definition.enumerate(db, after, limit);
        return { ...batch, owners: batch.owners.filter(({ type }) => type !== "report") };
      },
    })),
  },
  "the walk starts after the empty id": {
    definitionOf: with_((definition) => ({
      ...definition,
      enumerate(db, after, limit) {
        const batch = definition.enumerate(db, after, limit);
        return { ...batch, owners: batch.owners.filter(({ id }) => id !== "") };
      },
    })),
  },
  "every row is written again": {
    framework: await patched("rewrite", "compareColumns(old, next, columns) !== 0", "true"),
  },
  "deletes are not covered": {
    framework: await patched(
      "no-delete",
      'if (row.op === "input") {',
      'if (row.op === "delete") return;\n if (row.op === "input") {',
    ),
  },
  // What `INSERT OR REPLACE` does to the row it pushes out: no DELETE trigger runs, so nothing is queued.
  "a page goes without a delete trigger (REPLACE)": { schema: "DROP TRIGGER trg_queue_knowledge_pages_delete" },
};
