// The version vector on the product's schema: its table and triggers, the rule, and the import's writes of it.
import { createHash } from "node:crypto";
import { TABLES, changedSql, contentColumns, contentOf, sameButCleared } from "./content.mjs";

/** The JSON path of an author. `json_quote` escapes what a bare or a merely quoted name gets wrong. */
export const PATHS = {
  json_quote: "'$.' || json_quote(replica)",
  bare: "'$.' || replica",
  quoted: `'$."' || replica || '"'`,
};
const REPLICA = "(SELECT replica FROM version_local)";
const PATH = "(SELECT path FROM version_local)";
export const ALLOCATE = `json_set(vv, ${PATH}, COALESCE(json_extract(vv, ${PATH}), 0) + 1)`;

/** `base(table, row)`: the vector of a row that is there at the upgrade; without it the vector is empty. */
export function install(db, replica, { base = () => ({}), path = "json_quote", ...condition } = {}) {
  db.exec(`CREATE TABLE version_local (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), replica TEXT NOT NULL,
      path TEXT NOT NULL GENERATED ALWAYS AS (${PATHS[path]}) VIRTUAL);
    CREATE TABLE row_versions (tbl TEXT NOT NULL, id TEXT NOT NULL, vv TEXT NOT NULL, PRIMARY KEY (tbl, id)) WITHOUT ROWID`);
  db.prepare("INSERT INTO version_local (singleton, replica) VALUES (1, ?)").run(replica);
  const add = db.prepare("INSERT INTO row_versions VALUES (?, ?, ?)");
  for (const table of TABLES) {
    for (const row of db.prepare(`SELECT * FROM ${table}`).all()) add.run(table, row.id, JSON.stringify(base(table, row)));
    db.exec(`CREATE TRIGGER trg_version_${table}_insert AFTER INSERT ON ${table} BEGIN
        INSERT INTO row_versions VALUES ('${table}', NEW.id, json_object(${REPLICA}, 1));
      END;
      CREATE TRIGGER trg_version_${table}_update AFTER UPDATE OF ${contentColumns(table).join(", ")} ON ${table}
        WHEN ${changedSql(table, condition)} BEGIN
        UPDATE row_versions SET vv = ${ALLOCATE} WHERE tbl = '${table}' AND id = NEW.id;
      END;
      CREATE TRIGGER trg_version_${table}_delete AFTER DELETE ON ${table} BEGIN
        DELETE FROM row_versions WHERE tbl = '${table}' AND id = OLD.id;
      END;`);
  }
}

/** A candidate for old rows: an author named by the content, so equal rows start with equal vectors. */
export const contentBase = (table, row) => ({
  [`h:${createHash("sha256").update(contentOf(table, row)).digest("hex").slice(0, 16)}`]: 1,
});

export const read = (db, table, id) => {
  const row = db.prepare("SELECT vv FROM row_versions WHERE tbl = ? AND id = ?").get(table, id);
  return row && JSON.parse(row.vv);
};
export const write = (db, table, id, vv) =>
  db.prepare("UPDATE row_versions SET vv = ? WHERE tbl = ? AND id = ?").run(JSON.stringify(vv), table, id);

export const covers = (x, y) => Object.keys(y).every((author) => (x[author] ?? 0) >= y[author]);
export const joined = (x, y) =>
  Object.fromEntries([...new Set([...Object.keys(x), ...Object.keys(y)])].sort().map((a) => [a, Math.max(x[a] ?? 0, y[a] ?? 0)]));
const empty = (vv) => Object.keys(vv).length === 0;

/** The rule of the brief. The empty case comes before the comparison: every vector covers an empty one. */
export function decide(file, local, sameContent, { emptyIsUnknown = true, divergedApplies = false } = {}) {
  if (sameContent) return "same";
  if (emptyIsUnknown && (empty(file) || empty(local))) return "unknown";
  const [up, down] = [covers(file, local), covers(local, file)];
  return up && down ? "equal" : up || (divergedApplies && !down) ? "apply" : down ? "keep" : "diverged";
}

const keyOf = (table, id) => `${table} ${id}`;
export const contentsOf = (db) =>
  new Map(TABLES.flatMap((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => [keyOf(table, row.id), contentOf(table, row)])));
export const vectorsOf = (db) =>
  new Map(db.prepare("SELECT tbl, id, vv FROM row_versions").all().map(({ tbl, id, vv }) => [keyOf(tbl, id), JSON.parse(vv)]));

/** What every row starts with at an upgrade. */
export const basesOf = (db, base) =>
  new Map(TABLES.flatMap((table) => db.prepare(`SELECT * FROM ${table}`).all().map((row) => [keyOf(table, row.id), base(table, row)])));

/** A file: the product's own export and, beside it, the vectors of its rows. */
export const exported = (machine) => ({
  bundle: machine.store.exportProjectData({ type: "all" }),
  vectors: vectorsOf(machine.store.db),
});

/**
 * The product's import with the rule in place of its times. `mode` is when the file's vector is written:
 *   "at once"   right after the planned write of the row; what the import writes later is judged by the trigger (甲)
 *   "at the end"  after every write, for each row the plan wrote (乙)
 *   "compared"  as 甲, and one allocation on top where the row just written is not what the vector stands for
 *   "never"     a wrong version: the trigger's own allocation stays
 * Returns the product's result and the rows left as they are and listed.
 */
export function importFile(machine, file, mode, { rule = {}, remap } = {}) {
  const { db } = machine.store;
  const local = { contents: contentsOf(db), vectors: vectorsOf(db) };
  const theirs = new Map(TABLES.flatMap((table) => file.bundle.tables[table].map((row) => [keyOf(table, row.id), contentOf(table, row)])));
  const verdicts = new Map();
  const next = new Map();
  for (const [key, content] of theirs) {
    const vv = file.vectors.get(key) ?? {};
    const own = local.vectors.get(key);
    const verdict = own === undefined ? "add" : decide(vv, own, local.contents.get(key) === content, rule);
    verdicts.set(key, verdict);
    const takes = verdict === "add" || verdict === "apply";
    next.set(key, { vv: takes ? vv : verdict === "same" ? joined(vv, own) : own, stands: takes || verdict === "same" ? content : local.contents.get(key) });
  }
  const written = new Set();
  const { replica } = db.prepare("SELECT replica FROM version_local").get();
  const put = (key, vv) => write(db, ...key.split(/ (.*)/s).slice(0, 2), vv);
  globalThis.versionHook = {
    order(table, row, byTime) {
      const verdict = verdicts.get(keyOf(table, row.id));
      if (verdict === undefined) return byTime;
      // Equal content: only the write times can differ, and the product's own order settles those.
      if (verdict === "same") return byTime ?? "older";
      return { apply: "newer", keep: "older", equal: "older" }[verdict];
    },
    newerTitle(row, byTime) {
      const verdict = verdicts.get(keyOf("knowledge_pages", row.id));
      return verdict === "same" ? byTime : verdict === "apply";
    },
    wrote(_db, table, row) {
      const key = keyOf(table, row.id);
      if (!TABLES.includes(table) || !next.has(key)) return;
      written.add(key);
      const { vv, stands } = next.get(key);
      if (mode === "at once") put(key, vv);
      // A reference this computer cannot hold is a clearing, as after a deletion here: that is no version of the row.
      const now = mode === "compared" && contentOf(table, db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id));
      const alike = now && (now === stands || (!rule.clearedCounts && sameButCleared(table, now, stands)));
      if (mode === "compared") put(key, alike ? vv : { ...vv, [replica]: (vv[replica] ?? 0) + 1 });
    },
    settle() {
      const now = contentsOf(db);
      for (const [key, { vv }] of next) {
        if (!now.has(key)) continue;
        if (written.has(key)) {
          if (mode === "at the end") put(key, vv);
        } else if (now.get(key) === theirs.get(key) && verdicts.get(key) === "same") put(key, vv);
      }
    },
  };
  try {
    const result = machine.store.importProjectData({ bundle: file.bundle, strategy: "newer-wins", ...(remap ? { remap } : {}) });
    if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 300));
    const listed = [...verdicts].filter(([, verdict]) => verdict === "diverged" || verdict === "unknown").map(([key]) => key);
    return { result, listed: new Set(listed), verdicts };
  } finally {
    globalThis.versionHook = undefined;
  }
}
