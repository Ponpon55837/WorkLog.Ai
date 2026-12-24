// E. The same reads by today's product (stored columns) and by the prototype (derived), over the same facts: the
// answers have to be equal, and the work is counted by the product's own read probe.
// `node e-readers.mjs`        the rule over the indexes that exist
// `node e-readers.mjs index`  with one partial index for live contradictions
// `node e-readers.mjs wrong`  a derivation that forgets withdrawals: the answers have to differ
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { directory, probeUrl, productUrl, replicaUrl } from "./replica.mjs";
import { check, Computer, finish, red, root } from "./world.mjs";

const startedAt = performance.now();
// Some selects are built when their module loads, so the variant is set before the replica is.
if (process.argv[2] === "index") globalThis.p30Variant = "doubt index";
const wrong = process.argv[2] === "wrong" ? "reversed counts" : undefined;
globalThis.p30Mutant = wrong;
const { WorkIntelligenceStore: Old } = await import(productUrl);
const { WorkIntelligenceStore: New } = await import(replicaUrl());
const { withReadProbe: probeOld } = await import(probeUrl(productUrl));
const { withReadProbe: probeNew } = await import(probeUrl(replicaUrl()));

const at = (minute) => new Date(Date.UTC(2026, 6, 1) + minute * 60_000).toISOString();
const uuid = (kind, n) => `${kind}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/**
 * `items` Knowledge items with `reports` each, one item in ten in doubt, one in twenty a convention. The columns are
 * what applying the reports one after the other in the order of their times leaves; no Session is voided and none has
 * both kinds, so the rule and the columns have to agree.
 */
function seed(items, reports) {
  const path = join(directory, `readers-${items}-${reports}.db`);
  const old = new Computer(Old, path).fast().track();
  old.session(at(0));
  old.knowledge();
  const { db } = old;
  const clone = (table, changes) => {
    const row = db.prepare(`SELECT * FROM ${table} LIMIT 1`).get();
    const names = Object.keys(row).filter((name) => name !== "walk_seq" && name !== "change_seq");
    const insert = db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`);
    for (const change of changes) insert.run(...names.map((name) => (name in change ? change[name] : row[name])));
  };
  db.exec("BEGIN");
  clone(
    "sessions",
    Array.from({ length: reports * 50 }, (_, n) => ({
      id: uuid("5", n),
      idempotency_key: `S${n}`,
      title: `Work ${n}`,
      completed_at: at(n),
      created_at: at(n),
      updated_at: at(n),
    })),
  );
  const said = [];
  const rows = Array.from({ length: items }, (_, n) => {
    let [confirmed, doubt] = [null, null];
    for (let r = 0; r < reports; r += 1) {
      const minute = r * 50 + (n % 50);
      const session = uuid("5", minute);
      const isDoubt = r % 10 === 8 || (n % 10 === 0 && r === reports - 1);
      if (isDoubt) doubt = { reason: "contradicted", sessionId: session, at: at(minute) };
      else [confirmed, doubt] = [{ at: at(minute), session }, null];
      said.push([
        uuid("f", n * reports + r),
        uuid("a", n),
        old.projectId,
        session,
        isDoubt ? "contradicted" : "applied",
        at(minute),
      ]);
    }
    return {
      id: uuid("a", n),
      idempotency_key: `K${n}`,
      title: `Knowledge ${n}`,
      body: `Synthetic rule ${n} about reading.`,
      created_at: at(n),
      updated_at: at(n),
      last_confirmed_at: confirmed?.at ?? null,
      last_confirmed_session_id: confirmed?.session ?? null,
      review_json: doubt ? JSON.stringify(doubt) : null,
      convention_confirmed_at: n % 20 === 1 && !doubt ? at(n) : null,
    };
  });
  clone("knowledge", rows);
  const insert = db.prepare(
    "INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const row of said) insert.run(...row);
  // One item in fifteen has a person's later confirmation that was withdrawn; the columns went back, the row stays.
  for (let n = 0; n < items; n += 15)
    insert.run(uuid("e", n), uuid("a", n), old.projectId, null, "manual_confirm", at(9_000));
  db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE session_id IS NULL").run(at(9_001));
  db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
  old.close();
  return path;
}

const ONE = uuid("a", 7);
/** Each entry reads the state of Knowledge; `write` marks a write that reads it on its way. */
const READS = {
  "list, first page of 50": ({ store, projectId }) => store.searchKnowledge({ projectId, limit: 50 }),
  "list for an Agent, page of 20": ({ store }) => store.searchKnowledgeForAgent({ projectRoot: root, limit: 20 }),
  "in doubt, one project": ({ store, projectId }) => store.knowledgeService.inDoubt(projectId),
  "in doubt, every project": ({ store }) => store.knowledgeService.inDoubt(),
  attention: ({ store }) => store.getAttention({}),
  "convention pointers": ({ store, projectId }) => store.knowledgeService.listConventionPointers(projectId),
  "trust counts of 50": ({ store }) => [
    ...store.knowledgeService.evidenceFor(Array.from({ length: 50 }, (_, n) => uuid("a", n))),
  ],
  "full-text search": ({ store }) => store.search("Synthetic rule 7", root),
  "context at the start of work": ({ store }) => store.getContext(root),
  recall: ({ store }) => store.recall({ projectRoot: root, q: "Synthetic rule 7" }),
  "history of one item": ({ store }) => store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ONE }),
  export: ({ store, projectId }) => store.exportProjectData({ type: "project", projectId }),
};
/** What may differ between two reads of one state: when it was read, and the columns an export no longer fills. */
const comparable = (value) =>
  JSON.stringify(value, (key, inner) =>
    [
      "clock",
      "generatedAt",
      "exportedAt",
      "schemaVersion",
      "databaseId",
      "last_confirmed_at",
      "last_confirmed_session_id",
    ].includes(key) ||
    /revision|token|cursor|elapsed|walk_seq|change_seq/i.test(key) ||
    key === "review_json"
      ? undefined
      : inner,
  );

function measure(path, Store, probe) {
  const copy = `${path}-${Store === Old ? "old" : "new"}.db`;
  copyFileSync(path, copy);
  new Computer(Store, copy).close();
  const results = {};
  for (const [name, read] of Object.entries(READS)) {
    // A store of its own for each read: a statement prepared before the probe is not counted.
    const computer = new Computer(Store, copy);
    const begun = performance.now();
    const { value, totals } = probe(computer.db, () => read(computer));
    results[name] = {
      value: comparable(value),
      steps: totals.vmSteps,
      rows: totals.rows,
      bytes: totals.bytes,
      unbounded: totals.unbounded.length,
      ms: performance.now() - begun,
    };
    computer.close();
  }
  return { results, copy };
}

const SIZES = wrong
  ? [[500, 4]]
  : [
      [500, 4],
      [2000, 4],
      [500, 40],
    ];
for (const [items, reports] of SIZES) {
  const path = seed(items, reports);
  const [old, next] = [measure(path, Old, probeOld), measure(path, New, probeNew)];
  console.log(`\n${items} items, ${reports} reports each`);
  console.log(
    "| read | VM steps today | derived | ratio | rows today/derived | bytes today/derived | ms today/derived |\n|---|---|---|---|---|---|---|",
  );
  const different = [];
  for (const name of Object.keys(READS)) {
    const [was, is] = [old.results[name], next.results[name]];
    if (was.value !== is.value) different.push(name);
    console.log(
      `| ${name} | ${was.steps} | ${is.steps} | ${(is.steps / was.steps).toFixed(2)} | ${was.rows}/${is.rows} | ${was.bytes}/${is.bytes} | ${was.ms.toFixed(1)}/${is.ms.toFixed(1)} |`,
    );
    if (is.unbounded > was.unbounded) different.push(`${name}: a plan step no index bounds`);
  }
  if (wrong) red(wrong, different);
  else check(`${items} x ${reports}: every read answers the same`, different.length === 0, different.join(", "));
}
finish(startedAt);
