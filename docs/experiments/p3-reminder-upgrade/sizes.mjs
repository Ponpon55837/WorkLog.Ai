// The cost of the upgrade and of reading the reminders, before and after, on one synthetic project of COUNT Sessions,
// each with an open item, a decision and unknown verification, COUNT / 10 Knowledge records and 200 written pages whose
// position is in the middle. COUNT reminders are hidden as the base build stores them: every page, every Knowledge
// record in doubt, the two counts and decisions for the rest.
//   node sizes.mjs COUNT
import { copyFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { base, FRAME, folder, open, patched, Project } from "./world.mjs";

const COUNT = Number(process.argv[2] ?? 1000);
const PAGES = 200;
const from = (root, file) => import(pathToFileURL(join(root, "packages/storage/dist", file)).href);
const { WI_BASE_ROOT, WI_PATCHED_ROOT } = process.env;
const probes = {
  before: await from(WI_BASE_ROOT, "query/read-probe.js"),
  after: await from(WI_PATCHED_ROOT, "query/read-probe.js"),
};
const { legacyRevisions } = await from(WI_PATCHED_ROOT, "attention-legacy-revisions.js");
const { applySchemaMigrations } = await from(WI_PATCHED_ROOT, "schema-migrations.js");
const { ATTENTION_CHOICES, STORED_TIME_HASHES } = await from(WI_PATCHED_ROOT, "stored-time-hashes.js");
const { KnowledgeService } = await from(WI_PATCHED_ROOT, "knowledge-service.js");
const { KnowledgePageService } = await from(WI_PATCHED_ROOT, "knowledge-page-service.js");
const { ProjectRepository } = await from(WI_PATCHED_ROOT, "project-repository.js");

const path = join(folder("sizes"), "work.db");
const store = open(base, path);
const { db } = store;
const p = new Project(store, "Apiary");
const rule = p.rule();
const source = p.session({ files: [FRAME] });
const page = p.writePage([source]);
const seed = p.session({
  files: [FRAME],
  items: ["Fictional open item"],
  decisions: ["Fictional decision."],
  verified: false,
});

const row = (table, key, value) => db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).get(value);
function copies(table, original, count, change) {
  const names = Object.keys(original).filter((name) => !/^(walk|change|content)_seq$/.test(name));
  const insert = db.prepare(`INSERT INTO ${table} (${names}) VALUES (${names.map(() => "?")})`);
  for (let at = 0; at < count; at += 1) {
    const copy = { ...original, ...change(at) };
    insert.run(...names.map((name) => copy[name]));
  }
}
const id = (kind, at) => `${kind}000000-0000-4000-9000-${((at * 7919) % 1_000_003).toString(16).padStart(12, "0")}`;
const at = (index) => new Date(Date.UTC(2030, 0, 2) + index * 60_000).toISOString();
const file = (index) => `src/part-${index % 500}/file.ts`;

db.exec("BEGIN");
const session = row("sessions", "id", seed);
copies("sessions", session, COUNT, (index) => ({
  id: id("a0", index),
  idempotency_key: `copy-${index}`,
  completed_at: at(index),
  // Those up to the position were there when the pages were last checked.
  receipt_revision: index <= COUNT / 2 ? 1 : session.receipt_revision,
  changed_files_json: JSON.stringify([file(index), file(index * 3 + 1)]),
  // One in fifty has unknown files, so the pages have records nobody can place.
  changed_files_confirmed: index % 50 === 0 ? 0 : 1,
}));
const owned = (index) => ({ source_session_id: id("a0", index), session_id: id("a0", index) });
for (const [table, column, mark] of [
  ["outstanding_items", "source_session_id", "b0"],
  ["session_decisions", "session_id", "c0"],
]) {
  copies(table, row(table, column, seed), COUNT, (index) => ({ id: id(mark, index), [column]: owned(index)[column] }));
}
copies("knowledge", row("knowledge", "id", rule), COUNT / 10, (index) => ({
  id: id("d0", index),
  idempotency_key: `copy-${index}`,
  applies_to_json: JSON.stringify([file(index)]),
}));
const written = row("knowledge_pages", "id", page);
const basisText = Object.entries(written).filter(([, value]) => typeof value === "string" && value.includes(source));
copies("knowledge_pages", written, PAGES, (index) => ({
  id: id("e0", index),
  slug: `page-${index}`,
  covered_through_completed_at: at(Math.floor(COUNT / 2)),
  covered_through_session_id: id("a0", Math.floor(COUNT / 2)),
  ...Object.fromEntries(basisText.map(([name, value]) => [name, value.replaceAll(source, id("a0", index))])),
}));
db.exec("COMMIT; ANALYZE");

const services = (() => {
  const unavailable = () => {
    throw new Error("Not available.");
  };
  const projects = new ProjectRepository(db);
  const knowledge = new KnowledgeService(db, {
    checkProjectRoot: unavailable,
    checkProjectById: unavailable,
    getProjectById: (projectId) => projects.getById(projectId),
    searchKnowledge: unavailable,
    searchKnowledgeByCursor: unavailable,
  });
  return {
    knowledge,
    pages: new KnowledgePageService(db, { checkProjectRoot: unavailable, checkProjectById: unavailable }),
  };
})();
const keys = (table) =>
  db
    .prepare(`SELECT id FROM ${table} WHERE project_id = ?`)
    .all(p.id)
    .map((found) => found.id);
const wanted = [
  ["knowledge_page", keys("knowledge_pages")],
  ["knowledge", keys("knowledge")],
  ["outstanding", [p.id]],
  ["metadata", [p.id]],
  ["decision", keys("session_decisions")],
];
db.exec("BEGIN");
const add =
  db.prepare(`INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, snoozed_until, revision, updated_at)
  VALUES (?, ?, ?, ?, ?, 'hidden', NULL, 1, '2030-01-01T00:00:00.000Z')`);
const hidden = {};
let total = 0;
for (const [kind, ids] of wanted) {
  for (const [sourceId, revision] of legacyRevisions(db, services, kind, p.id, ids)) {
    if (total === COUNT) break;
    add.run(`${kind}-${sourceId}`, p.id, kind, sourceId, revision);
    hidden[kind] = (hidden[kind] ?? 0) + 1;
    total += 1;
  }
}
db.exec("COMMIT");

const KINDS = ["knowledge", "knowledge_page", "outstanding", "metadata", "decision"];
const view = (of, kind) => {
  const { items, suppressedCount } = of.getAttention({ projectId: p.id, ...(kind ? { kind } : {}), pageSize: 50 });
  return { shown: items.length, suppressedCount };
};
function cost(of, side, run) {
  run();
  const times = Array.from({ length: 3 }, () => {
    const began = performance.now();
    run();
    return performance.now() - began;
  }).sort((a, b) => a - b);
  const { executions, rows, bytes, vmSteps } = probes[side].withReadProbe(of.db, run).totals;
  return { executions, rows, bytes, vmSteps, ms: Number(times[1].toFixed(1)) };
}
const reads = (of, side) =>
  Object.fromEntries([undefined, ...KINDS].map((kind) => [kind ?? "全部", cost(of, side, () => view(of, kind))]));

const before = { all: view(store), reads: reads(store, "before") };
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
store.close();
const stepped = join(folder("steps"), "work.db");
copyFileSync(path, stepped);

// The migration alone: its time and its steps, in the transaction it runs in.
const { DatabaseSync } = await import("node:sqlite");
const upgrade = (run) => {
  const target = join(folder("run"), "work.db");
  copyFileSync(stepped, target);
  const file = new DatabaseSync(target);
  file.exec("PRAGMA synchronous = OFF; BEGIN IMMEDIATE");
  const result = run(file);
  file.exec("COMMIT");
  const left = file
    .prepare("SELECT COUNT(*) AS n FROM attention_preferences WHERE source_revision NOT LIKE '2:%'")
    .get().n;
  file.close();
  if (left > 0) throw new Error(`${left} choices were not converted.`);
  return result;
};
const migrate = (file) =>
  applySchemaMigrations(file, { timeHashes: STORED_TIME_HASHES, attentionChoices: ATTENTION_CHOICES });
const times = Array.from({ length: 3 }, () =>
  upgrade((file) => {
    const began = performance.now();
    migrate(file);
    return performance.now() - began;
  }),
).sort((a, b) => a - b);
// The two halves without the migration's own bookkeeping, whose `exec` the probe cannot count.
const steps = upgrade((file) => {
  const { totals } = probes.after.withReadProbe(file, () =>
    ATTENTION_CHOICES.carry(file, ATTENTION_CHOICES.current(file)),
  );
  return { executions: totals.executions, rows: totals.rows, bytes: totals.bytes, vmSteps: totals.vmSteps };
});

const now = open(patched, path);
const after = { all: view(now), reads: reads(now, "after") };
const stored = now.db
  .prepare("SELECT kind, MAX(length(source_revision)) AS longest FROM attention_preferences GROUP BY kind")
  .all();
now.close();
console.log(
  JSON.stringify(
    { count: COUNT, hidden, upgrade: { ms: Math.round(times[1]), ...steps }, before, after, stored },
    null,
    1,
  ),
);
