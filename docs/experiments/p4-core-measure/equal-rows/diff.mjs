/*
 * Two or three computers with random histories exchange files; every import runs once with the old build and once with
 * the new one on copies of the same database, and the preview, the answer and every table must be the same.
 * node diff.mjs <old built repo> <new built repo> [first seed] [last seed]
 */
import { Buffer } from "node:buffer";
import console from "node:console";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

const [oldRoot, newRoot, first = "1", last = "40"] = process.argv.slice(2);
const load = (root) => import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
const [before, after] = [await load(oldRoot), await load(newRoot)];

// One clock for both builds, so the times an import writes are the same.
const RealDate = Date;
let now = RealDate.UTC(2031, 0, 1);
globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(now);
    else super(...args);
  }
  static now() {
    return now;
  }
};
const tick = () => {
  now += 60_000;
  return new Date().toISOString();
};

let state = 0;
const random = () => {
  state = (state * 48271) % 2147483647;
  return state / 2147483647;
};
const pick = (list) => list[Math.floor(random() * list.length)];
const some = (list) => list.filter(() => random() < 0.5);

const WORDS = ["apiary", "lantern", "quarry", "meadow"];
const ids = (store, table) =>
  store.databaseHandle
    .prepare(`SELECT id FROM ${table} ORDER BY rowid`)
    .all()
    .map((row) => row.id);
const diagram = (name) => ({
  title: name,
  kind: "architecture",
  formatVersion: 1,
  source: JSON.stringify({ version: 1, nodes: [{ id: "n", label: name }], edges: [] }),
});

const OPERATIONS = {
  finalize({ store, root }) {
    const key = `record-${Math.floor(random() * 5)}`;
    const running = random() < 0.2;
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Work on ${pick(WORDS)}`,
      summary: `Looked at the ${pick(WORDS)}.`,
      startedAt: new Date(now - 600_000).toISOString(),
      ...(running ? {} : { completedAt: new Date().toISOString() }),
      changedFiles: some(["src/a.ts", "src/b.ts"]),
      verification: { status: running ? "in_progress" : "passed" },
      workSummary: {
        outcomes: [`Outcome ${pick(WORDS)}`],
        scope: [],
        decisions: some(["Keep the list", "Drop the cache"]),
        verification: [],
        nextSteps: some(["Write the page", "Check the meadow"]),
      },
      ...(random() < 0.3 ? { diagrams: [diagram(pick(WORDS))] } : {}),
    });
  },
  evidence({ store }) {
    const sessionId = pick(ids(store, "sessions"));
    store.attachEvidence({ sessionId, kind: "note", reference: pick(WORDS), summary: pick(WORDS) });
  },
  voidEvidence({ store }) {
    store.setEvidenceVoid({ evidenceId: pick(ids(store, "evidence")), voided: random() < 0.7, reason: "wrong" });
  },
  voidSession({ store }) {
    store.setSessionVoid({ sessionId: pick(ids(store, "sessions")), voided: random() < 0.6, reason: "wrong" });
  },
  drawing({ store }) {
    store.attachDiagram({
      ...diagram(pick(WORDS)),
      sessionId: pick(ids(store, "sessions")),
      idempotencyKey: `drawing-${Math.floor(random() * 6)}`,
    });
  },
  voidDrawing({ store }) {
    store.setDiagramVoid({ diagramId: pick(ids(store, "session_diagrams")), voided: random() < 0.6, reason: "wrong" });
  },
  knowledge({ store, root }) {
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `knowledge-${Math.floor(random() * 4)}`,
      kind: "decision",
      title: `Rule of the ${pick(WORDS)}`,
      body: `The ${pick(WORDS)} stays.`,
      ...(random() < 0.5 ? { sessionId: pick(ids(store, "sessions")) } : {}),
    });
  },
  editKnowledge({ store, root }) {
    const change = pick([{ body: `The ${pick(WORDS)} moves.` }, { status: "archived" }, { confirm: true }]);
    store.updateKnowledge({ projectRoot: root, knowledgeId: pick(ids(store, "knowledge")), ...change });
  },
  item({ store }) {
    const itemId = pick(ids(store, "outstanding_items"));
    store.updateOutstandingItemStatus(itemId, pick(["completed", "pending", "cancelled"]));
  },
  review({ store, root }) {
    const decisionId = pick(ids(store, "session_decisions"));
    store.reviewSessionDecision({ decisionId, projectRoot: root, reviewStatus: pick(["confirmed", "rejected"]) });
  },
  link({ store }) {
    const sessions = ids(store, "sessions");
    store.linkSessions({
      sessionId: pick(sessions),
      relatedSessionId: pick(sessions),
      relation: "related",
      linked: random() < 0.8,
    });
  },
};
const done = new Map();

function work(computer) {
  const name = random() < 0.3 ? "finalize" : pick([...Object.keys(OPERATIONS), "drawing", "drawing"]);
  tick();
  try {
    OPERATIONS[name](computer);
    done.set(name, (done.get(name) ?? 0) + 1);
  } catch {
    // An operation with nothing to act on, or one the store refuses, is no part of the story.
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const SKIPPED_TABLES = /^(sqlite_|search_)/;

/** Every table, with the ids made by this import told apart by nothing but their being new. */
function dump(db, known) {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name)
    .filter((name) => !SKIPPED_TABLES.test(name));
  return Object.fromEntries(
    tables.map((table) => {
      const rows = db.prepare(`SELECT * FROM "${table}"`).all();
      const text = rows.map((row) => JSON.stringify(row).replace(UUID, (id) => (known.has(id) ? id : "new")));
      return [table, text.sort()];
    }),
  );
}

function request(lib, bundle, options, path, directory) {
  if (path === "bundle") return { input: { bundle, ...options }, dispose: () => {} };
  const input = lib.readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, ...options })), {
    envelope: "request",
    spillPath: join(directory, "import.spill"),
  });
  return { input, dispose: () => input.dispose() };
}

/** The preview, and the import that answers each group of differences the same way. */
function run(lib, store, bundle, { strategy, take }, path, directory) {
  mkdirSync(directory, { recursive: true });
  const pages = join(directory, "differences");
  mkdirSync(pages);
  const attempt = (step) => {
    const made = request(lib, bundle, step.options, path, directory);
    try {
      return { value: step.call(made.input) };
    } catch (error) {
      return { error: `${error.code ?? ""} ${error.message}` };
    } finally {
      made.dispose();
    }
  };
  const preview = attempt({ options: { strategy }, call: (input) => store.previewProjectDataImport(input, pages) });
  const { differences, planDigest } = preview.value ?? {};
  const choices = differences && {
    digest: differences.digest,
    rules: [
      ...new Map(differences.groups.map(({ projectId, table }) => [`${table} ${projectId}`, { projectId, table, take }])).values(),
    ],
    picks: [],
  };
  const options = { strategy, expectedPlanDigest: planDigest, ...(choices ? { choices } : {}) };
  const imported = attempt({ options, call: (input) => store.importProjectData(input) });
  return { preview, imported };
}

const comparable = (answers) =>
  JSON.parse(JSON.stringify(answers).replace(/"backupFileName":"[^"]*"/g, '"backupFileName":"backup"'));

function exchange(directory, from, to, step) {
  tick();
  const bundle = from.store.exportProjectData({ projectIds: from.store.listProjects().map((p) => p.id) });
  const copy = join(directory, `copy-${step}.sqlite`);
  to.store.databaseHandle.exec(`VACUUM INTO '${copy}'`);
  const other = new before.WorkIntelligenceStore(copy, { backup: { directory: `${copy}.backups` } });
  const known = new Set(JSON.stringify([dump(to.store.databaseHandle, { has: () => true }), bundle]).match(UUID));
  const choice = { strategy: pick(["merge", "newer-wins"]), take: pick(["undecided", "local", "file"]) };
  const path = pick(["bundle", "stream"]);
  const at = now;
  const was = run(before, other, bundle, choice, path, join(directory, `old-${step}`));
  now = at;
  const is = run(after, to.store, bundle, choice, path, join(directory, `new-${step}`));
  const same =
    isDeepStrictEqual(comparable(was), comparable(is)) &&
    isDeepStrictEqual(dump(other.databaseHandle, known), dump(to.store.databaseHandle, known));
  other.close();
  if (!same) throw new Error(`differs at step ${step} (${choice.strategy}, ${choice.take}, ${path})`);
  return { skipped: Object.values(is.preview.value?.skipped ?? {}).reduce((a, b) => a + b, 0), refused: !is.imported.value };
}

let imports = 0;
let skipped = 0;
let refused = 0;
const failed = [];
for (let seed = Number(first); seed <= Number(last); seed += 1) {
  state = seed * 7919;
  now = RealDate.UTC(2031, 0, 1);
  const directory = mkdtempSync(join(tmpdir(), "wi-equal-rows-"));
  const root = join(directory, "project");
  mkdirSync(root);
  const computers = Array.from({ length: 2 + (seed % 2) }, (_, index) => {
    const path = join(directory, `computer-${index}.sqlite`);
    return { root, store: new after.WorkIntelligenceStore(path, { backup: { directory: `${path}.backups` } }) };
  });
  try {
    const [one, ...others] = computers;
    const { id } = one.store.addProject("Fiction", root);
    one.store.updateProject(id, { status: "tracked" });
    for (let i = 0; i < 6; i += 1) work(one);
    for (const [index, other] of others.entries()) {
      exchange(directory, one, other, `start-${index}`);
      other.store.updateProject(id, { status: "tracked" });
    }
    for (let step = 0; step < 14; step += 1) {
      const to = pick(computers);
      const from = pick(computers.filter((computer) => computer !== to));
      for (let i = 0; i < 3; i += 1) work(pick(computers));
      // The same file again is the case the shortcut is for.
      for (let again = 0; again < 2; again += 1) {
        const answer = exchange(directory, from, to, `${step}-${again}`);
        imports += 1;
        skipped += answer.skipped;
        refused += answer.refused ? 1 : 0;
      }
    }
  } catch (error) {
    failed.push(`seed ${seed}: ${error.message.split("\n")[0]}`);
  } finally {
    for (const { store } of computers) store.close();
    rmSync(directory, { recursive: true, force: true });
  }
}
console.log(`operations ${JSON.stringify(Object.fromEntries(done))}`);
console.log(`imports ${imports}, rows left as they are ${skipped}, refused imports ${refused}`);
console.log(failed.length ? failed.slice(0, 8).join("\n") : "all the same");
process.exitCode = failed.length ? 1 : 0;
