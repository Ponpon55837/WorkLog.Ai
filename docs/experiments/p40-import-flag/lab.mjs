// The lab of the last round with the flag joined to the product. Nothing on disk changes: a hook edits files as they are
// loaded, each edit names text that must occur exactly once, and a changed product or a changed last round stops here.
// The truth, the enumerations and the scenes of `../p40-import-rule/` are loaded as they are: only what they import as
// `./rule.mjs` is ours, so an import under `flag` goes through `rule.mjs` of this folder.
import { registerHooks } from "node:module";
import { URL } from "node:url";

const OWN = "CASE WHEN status_overridden THEN 'active' ELSE status END AS status";
const ownColumns = (list, table) => `${list}.map((name) => (${table} === "knowledge" && name === "status" && globalThis.flag?.wrong !== "raw status in the file" ? "${OWN}" : name)).join(", ")`;
const EDITS = {
  "/packages/storage/dist/project-data-export.js": [
    ['PROJECT_DATA_EXPORT_COLUMNS[source.table].join(", ")', ownColumns("PROJECT_DATA_EXPORT_COLUMNS[source.table]", "source.table")],
    ['PROJECT_DATA_EXPORT_COLUMNS[table].join(", ")', ownColumns("PROJECT_DATA_EXPORT_COLUMNS[table]", "table")],
  ],
  "/packages/storage/dist/project-data-transfer.js": [
    ["const superseded = supersededKnowledge(db, [...written.keys()], planned);", "const superseded = globalThis.flag?.on ? [] : supersededKnowledge(db, [...written.keys()], planned);"],
    ["...(table === \"sessions\" ? [CHECKOUT_KEPT_ASSIGNMENT, IMPORTED_REVISION_ASSIGNMENT] : []),", '$&\n ...(table === "knowledge" && globalThis.flag?.wrong !== "import keeps the flag" ? ["status_overridden = 0"] : []),'],
    ["applyItemSets(this.db, plan.itemSets);", "globalThis.flag ? globalThis.flag.sets(this.db, () => applyItemSets(this.db, plan.itemSets)) : applyItemSets(this.db, plan.itemSets);"],
    ["applyPageVersionRenumbers(this.db, plan.pageVersionRenumbers);", "$&\n globalThis.flag?.before(this.db, plan.rows.knowledge);"],
    ["archiveKnowledge(this.db, plan.supersededKnowledge);", "$&\n globalThis.flag?.after(this.db);"],
  ],
  "/packages/storage/dist/knowledge-service.js": [
    ["               status = @status,\n", "$&               status_overridden = CASE WHEN @statusGiven THEN 0 ELSE status_overridden END,\n"],
    [
      "                    status: next.status,\n                    updatedAt: next.updatedAt,",
      '                    statusGiven: input.status === undefined || globalThis.flag?.wrong === "flag stays" ? 0 : 1,\n$&',
    ],
    ['const restored = current.status !== "active" && next.status === "active";', 'if (input.status !== undefined && globalThis.flag?.wrong === "held before archived") globalThis.flag.local(this.db, next.id);\n $&'],
    // After the person's own archiving of what the row replaced: that one is an edit.
    [": 0;\n                const updated = {", ": 0;\n if (input.status !== undefined) globalThis.flag?.local(this.db, next.id);\n const updated = {"],
  ],
  "/p40-version-vector/history.mjs": [
    ["install(machine.store.db, authors[index]));", "{ install(machine.store.db, authors[index]); globalThis.flag?.install(machine.store.db); });"],
  ],
  // The truth is not changed unless a job asks for it (`truth: "own"`): then a cell of `status` is what a person said.
  "/p40-import-rule/truth.mjs": [
    ["const { contentsOf, exported } = versions;", "const { exported } = versions;\nconst contentsOf = (db) => (globalThis.flag.truth === \"own\" ? globalThis.flag.contentsOf(db) : versions.contentsOf(db));"],
  ],
  "/p40-import-rule/rule.mjs": [
    ["const { contentsOf, vectorsOf, decide, joined, read, write } = versions;", "const { vectorsOf, decide, joined, read, write } = versions;\nconst contentsOf = (db) => globalThis.flag.contentsOf(db);"],
  ],
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "./rule.mjs" && context.parentURL?.includes("/p40-import-rule/")) return next(new URL("./rule.mjs", import.meta.url).href, context);
    return next(specifier, context);
  },
  load(url, context, next) {
    const loaded = next(url, context);
    const edits = Object.entries(EDITS).find(([path]) => url.endsWith(path))?.[1];
    if (!edits) return loaded;
    let source = String(loaded.source);
    for (const [from, to] of edits) {
      if (source.split(from).length !== 2) throw new Error(`Not exactly once in ${url}: ${from}`);
      source = source.replace(from, () => to.replace("$&", () => from));
    }
    return { ...loaded, source };
  },
});

const held = await import("./held.mjs");
/** What the edited files call. `on`: the flag, or the product's own tail (the controls). `wrong`: one step made wrong. */
export const flag = {
  on: true,
  wrong: undefined,
  /** Rows compared with the formula, and rows found unlike it, since the last `start`. */
  compared: 0,
  unlike: [],
  start(on, wrong, truth = "shown") {
    Object.assign(flag, { on, wrong, truth, compared: 0, unlike: [], counts: undefined });
  },
  /** Set to `{ placed: 0, placedState: 0, given: {} }` to count what an import writes by itself. */
  counts: undefined,
  install: (db) => held.install(db, content, versions.ALLOCATE, { raw: flag.wrong === "flips are versions" }),
  before(db, entries) {
    flag.touched = [];
    // The rows as the edits since the last import left them.
    flag.verify(db);
    if (!flag.on) return;
    const earlier = db.prepare("SELECT supersedes_id AS id FROM knowledge WHERE id = ? AND supersedes_id IS NOT NULL");
    for (const { row, disposition } of entries)
      if (disposition === "add" || disposition === "update") {
        const past = flag.wrong === "new link only" ? undefined : earlier.get(row.id);
        flag.touched.push(String(row.id), ...(past ? [past.id] : []));
      }
  },
  after(db) {
    if (flag.on) held.settle(db, flag.touched, flag.wrong);
    flag.verify(db);
  },
  local(db, id) {
    if (flag.on && flag.wrong !== "imports only") held.settle(db, [id], flag.wrong);
  },
  /** `applyItemSets` alone: the rows it changes, and among them those that changed state or got a version. */
  sets(db, apply) {
    if (!flag.counts) return apply();
    const rows = () => new Map(db.prepare("SELECT i.id, i.status, i.position, i.retired_at, i.text, v.vv FROM outstanding_items i JOIN row_versions v ON v.tbl = 'outstanding_items' AND v.id = i.id").all().map((row) => [row.id, row]));
    const before = rows();
    apply();
    for (const [id, row] of rows()) {
      const was = before.get(id);
      if (JSON.stringify(was) !== JSON.stringify(row)) flag.counts.placed += 1;
      if (was.status !== row.status || was.vv !== row.vv) flag.counts.placedState += 1;
    }
  },
  /** Versions this computer gave during an import to rows nobody chose: each looks like an edit of a person. */
  given(db, file, choices, run) {
    if (!flag.counts) return run();
    const { replica } = db.prepare("SELECT replica FROM version_local").get();
    const before = versions.vectorsOf(db);
    const answer = run();
    for (const [key, vv] of versions.vectorsOf(db)) {
      if (choices?.has(key) || (vv[replica] ?? 0) <= Math.max(before.get(key)?.[replica] ?? 0, file.vectors.get(key)?.[replica] ?? 0)) continue;
      const table = key.split(" ")[0];
      flag.counts.given[table] = (flag.counts.given[table] ?? 0) + 1;
    }
    return answer;
  },
  verify(db) {
    if (!flag.on) return;
    flag.compared += db.prepare("SELECT COUNT(*) AS n FROM knowledge").get().n;
    flag.unlike.push(...held.mismatches(db));
  },
  /** The content the versions stand for: `own` in place of `status`. The truth keeps reading what the computer shows. */
  contentsOf: (db) =>
    new Map(
      content.TABLES.flatMap((table) =>
        db.prepare(`SELECT * FROM ${table}`).all().map((row) => [`${table} ${row.id}`, content.contentOf(table, row.status_overridden && flag.wrong !== "flips are versions" ? { ...row, status: "active" } : row)]),
      ),
    ),
};
globalThis.flag = flag;
export const { lib, content, versions, history, cases } = await import("../p40-import-rule/lab.mjs");
export const { settle, mismatches, pending, own } = held;
