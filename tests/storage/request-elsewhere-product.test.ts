// Random histories of the three kinds of request on real databases, each beside the model of its rules.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, ProjectDataImportStrategy, RequestTable } from "../../packages/core/src/index.js";
import { openStatusSql } from "../../packages/storage/src/request-statuses.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { randomFrom } from "../helpers/random-text.js";
import {
  cancelled,
  concluded,
  openRequest,
  requestModel,
  respelled,
  type ModelRequest,
} from "../helpers/request-model.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const HISTORIES = Number(process.env.REQUEST_HISTORIES ?? 10);
const FIRST_SEED = Number(process.env.REQUEST_FIRST_SEED ?? 1);
const STEPS = 16;
const START = Date.UTC(2030, 0, 1, 9);
const TICK = 60_000;
const [HOME, AWAY, EMPTY] = [0, 1, 2] as const;
const MACHINES = [HOME, AWAY, EMPTY] as const;

/** Each kind of request, and its item rows: a candidate request has none, and is concluded as a whole. */
const KINDS = {
  agent_review_requests: { items: "agent_review_request_items", hash: "fingerprint", conclusion: "decided_at" },
  outstanding_cleanup_requests: {
    items: "outstanding_cleanup_request_items",
    hash: "source_fingerprint",
    conclusion: "examined_submission_id",
  },
  knowledge_candidate_requests: undefined,
} as const satisfies Partial<Record<RequestTable, { items: string; hash: string; conclusion: string } | undefined>>;
type Kind = keyof typeof KINDS;
/** The source hash of 1.7 stands in for one spelled another way; it sorts above the one spelled now. */
const [HASH, HASH_OF_17] = ["hash", "~ hash of 1.7"];
const KIND_NAMES = Object.keys(KINDS) as Kind[];

type Models = Record<Kind, ModelRequest | undefined>;

let folder: string;
let root: string;
let ids: Record<Kind, string>;
const hashes: Partial<Record<Kind, Array<{ id: string; hash: string }>>> = {};
const opened: WorkIntelligenceStore[] = [];
const { merged } = requestModel();

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const iso = (time: number) => new Date(time).toISOString();

function openStore(path: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  opened.push(store);
  return store;
}

function closeStores() {
  for (const store of opened.splice(0)) store.close();
}

/** The backup every history starts from and may restore: one Session's work and the three requests, just made. */
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  folder = makeTemporaryDirectory("wi-request-product-");
  root = join(folder, "p");
  mkdirSync(root);
  const store = openStore(join(folder, "home.sqlite"));
  const project = store.addProject("Request fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "request-fixture",
    title: "Fictional Session",
    summary: "Fictional summary.",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    workSummary: {
      outcomes: ["Fictional outcome."],
      scope: [],
      verification: [],
      decisions: ["First choice.", "Second choice."].map((text) => ({ text, origin: "agent_autonomous" as const })),
      nextSteps: ["First step.", "Second step."],
    },
  });
  const review = store.requestAgentReview({ projectRoot: root, idempotencyKey: "00-key" });
  const cleanup = store.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: "00-key" });
  const candidates = store.requestKnowledgeCandidates(root);
  if (!("request" in review && "request" in cleanup && "request" in candidates)) throw new Error("No requests.");
  ids = {
    agent_review_requests: review.request.id,
    outstanding_cleanup_requests: cleanup.request.id,
    knowledge_candidate_requests: candidates.request.id,
  };
  // As 1.7 left it: the upgrade of a history puts back the hashes spelled now.
  const db = databaseOf(store);
  for (const kind of KIND_NAMES) {
    const table = KINDS[kind];
    if (!table) continue;
    const { items, hash } = table;
    hashes[kind] = db.prepare(`SELECT id, ${hash} AS hash FROM ${items}`).all() as Array<{ id: string; hash: string }>;
    db.prepare(`UPDATE ${items} SET ${hash} = ?`).run(HASH_OF_17);
  }
  openStore(join(folder, "empty.sqlite"));
  closeStores();
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  closeStores();
  vi.useRealTimers();
});

/** What the upgrade does to the source hash of an item still to be judged on this computer. */
function upgrade(store: WorkIntelligenceStore) {
  for (const kind of KIND_NAMES) {
    const table = KINDS[kind];
    if (!table) continue;
    const spell = databaseOf(store).prepare(
      `UPDATE ${table.items} SET ${table.hash} = ? WHERE id = ? AND ${table.conclusion} IS NULL
         AND EXISTS (SELECT 1 FROM ${kind} r WHERE r.id = request_id AND r.status IN ${openStatusSql(kind)})`,
    );
    for (const { id, hash } of hashes[kind]!) spell.run(hash, id);
  }
}

function storedItems(db: DatabaseSync, kind: Kind) {
  const table = KINDS[kind];
  if (!table) return [];
  const sql = `SELECT ${table.conclusion} AS conclusion, ${table.hash} AS hash FROM ${table.items} ORDER BY position`;
  const rows = db.prepare(sql).all();
  return rows.map(({ conclusion, hash }) => conclusion ?? (hash === HASH_OF_17 ? hash : HASH));
}

/** The request as the product stores it, in the model's words. */
function stored(store: WorkIntelligenceStore, kind: Kind) {
  const db = databaseOf(store);
  const row = db.prepare(`SELECT * FROM ${kind} WHERE id = ?`).get(ids[kind]);
  if (!row) return undefined;
  const status = String(row.status);
  return {
    state: ["elsewhere", "cancelled", "completed"].includes(status) ? status : "open",
    completedAt: status === "completed" ? row.completed_at : null,
    key: row.idempotency_key === `record:${ids[kind]}` ? "id" : (row.idempotency_key ?? "id"),
    items: storedItems(db, kind),
  };
}

const told = (model: ModelRequest | undefined) =>
  model && {
    state: model.state,
    completedAt: model.completedAt === null ? null : iso(model.completedAt),
    key: model.key,
    items: model.items.map(({ text }) => text),
  };

function conclude(store: WorkIntelligenceStore, kind: Kind, index: number, key: string): string {
  const requestId = ids[kind];
  if (kind === "agent_review_requests") {
    const context = store.getAgentReviewContext({ requestId });
    if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
    const [item] = databaseOf(store)
      .prepare("SELECT item_id FROM agent_review_request_items WHERE request_id = ? AND position = ?")
      .all(requestId, index);
    const verdict = { itemKind: "decision", itemId: String(item!.item_id), verdict: "confirm" } as const;
    const verdicts = [{ ...verdict, reason: "Fictional." }];
    expect(store.submitAgentReviewVerdicts(asRead(store, { requestId, idempotencyKey: key, verdicts })).outcome).toBe(
      "agent_review_verdicts_submitted",
    );
    return iso(Date.now());
  }
  if (kind === "outstanding_cleanup_requests") {
    const [item] = databaseOf(store)
      .prepare("SELECT item_id FROM outstanding_cleanup_request_items WHERE request_id = ? AND position = ?")
      .all(requestId, index);
    const submitted = store.submitOutstandingCleanupProposals({
      requestId,
      idempotencyKey: key,
      examinedItemIds: [String(item!.item_id)],
      proposals: [],
    });
    expect(submitted.outcome).toBe("outstanding_cleanup_proposals_submitted");
    const [row] = databaseOf(store)
      .prepare("SELECT id FROM outstanding_cleanup_submissions WHERE idempotency_key = ?")
      .all(key);
    return String(row!.id);
  }
  const context = store.getKnowledgeCandidateContext({ requestId });
  if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
  const text = `Fictional ${key}.`;
  const sourceSessionId = context.sessions[0]!.id;
  const candidate = { sourceSessionId, kind: "gotcha" as const, title: text, body: text, rationale: text };
  expect(store.submitKnowledgeCandidates({ requestId, candidates: [candidate] }).outcome).toBe(
    "knowledge_candidates_submitted",
  );
  return "";
}

function cancel(store: WorkIntelligenceStore, kind: Kind) {
  const requestId = ids[kind];
  if (kind === "agent_review_requests") return store.cancelAgentReviewRequest(requestId);
  if (kind === "outstanding_cleanup_requests") return store.cancelOutstandingCleanupRequest(requestId);
  return store.cancelKnowledgeCandidateRequest(requestId);
}

interface Machine {
  store: WorkIntelligenceStore;
  models: Models;
}
interface SentFile {
  bundle: ProjectDataExport;
  models: Models;
}

const REQUEST_TABLES = /^(agent_review|outstanding_cleanup|knowledge_candidate)/;

function runHistory(seed: number, strategy: ProjectDataImportStrategy) {
  const random = randomFrom(seed);
  const place = makeTemporaryDirectory("history-", folder);
  const backup = join(folder, "home.sqlite");
  const homePath = join(place, "0.sqlite");
  const made = (): Models => ({
    agent_review_requests: openRequest("00-key", 2, START, HASH_OF_17),
    outstanding_cleanup_requests: openRequest("00-key", 2, START, HASH_OF_17),
    knowledge_candidate_requests: openRequest("id", 0, START),
  });
  const none: Models = {
    agent_review_requests: undefined,
    outstanding_cleanup_requests: undefined,
    knowledge_candidate_requests: undefined,
  };
  const machines = MACHINES.map((machine): Machine => {
    const path = join(place, `${machine}.sqlite`);
    copyFileSync(machine === HOME ? backup : join(folder, "empty.sqlite"), path);
    return { store: openStore(path), models: machine === HOME ? made() : { ...none } };
  });
  const files: SentFile[] = [];
  const path: string[] = [];
  const counts = { works: 0, imports: 0, merges: 0, settled: 0, restores: 0 };

  const upgraded = () => {
    const { store, models } = machines[HOME]!;
    upgrade(store);
    for (const kind of KIND_NAMES) models[kind] = respelled(models[kind]!, HASH);
  };
  const work = () => {
    // 1.7 does not run here: what it left is upgraded before it is worked on.
    upgraded();
    const { store, models } = machines[HOME]!;
    const open = KIND_NAMES.filter((kind) => models[kind]!.state === "open");
    if (open.length === 0) return;
    const kind = open[random(open.length)]!;
    const model = models[kind]!;
    counts.works += 1;
    if (random(4) === 0) {
      path.push(`cancel ${kind}`);
      cancel(store, kind);
      models[kind] = cancelled(model, Date.now());
      return;
    }
    const left = model.items.flatMap(({ rank }, index) => (rank === 0 ? [index] : []));
    const index = left.length > 0 ? left[random(left.length)]! : 0;
    path.push(`conclude ${kind} ${index}`);
    const text = conclude(store, kind, index, `history-${seed}-${path.length}`);
    // Whether a cleanup item was looked at has no time: two such rows are told apart by their text alone.
    const rank = kind === "outstanding_cleanup_requests" ? 1 : Date.now();
    models[kind] = concluded(model, index, Date.now(), text, rank);
  };
  const send = () => {
    // A computer that holds no project yet has nothing to send.
    const holding = MACHINES.filter((machine) => machines[machine]!.models.agent_review_requests);
    const from = holding[random(holding.length)]!;
    path.push(`${from} exports file ${files.length}`);
    const { store, models } = machines[from]!;
    files.push({ bundle: structuredClone(store.exportProjectData(everyProject(store))), models: { ...models } });
  };
  const bring = () => {
    if (files.length === 0) return send();
    const to = machines[random(MACHINES.length)]!;
    const index = random(files.length);
    const { bundle, models } = files[index]!;
    path.push(`${machines.indexOf(to)} imports file ${index}`);
    const input = () => ({ bundle: structuredClone(bundle), strategy });
    const { conflicts } = to.store.importProjectData(input());
    const refused = Object.entries(conflicts).filter(([table, count]) => REQUEST_TABLES.test(table) && count > 0);
    expect(refused, path.join(" > ")).toEqual([]);
    expect(to.store.previewProjectDataImport(input()).writesData, path.join(" > ")).toBe(false);
    for (const kind of KIND_NAMES) {
      const [before, after] = [to.models[kind], merged(to.models[kind], models[kind])];
      if (before && JSON.stringify(before) !== JSON.stringify(after)) counts.merges += 1;
      if (before?.state === "open" && after!.state === "completed" && models[kind]!.state !== "completed")
        counts.settled += 1;
      to.models[kind] = after;
    }
    counts.imports += 1;
  };
  const restore = () => {
    const home = machines[HOME]!;
    path.push("restore");
    home.store.close();
    opened.splice(opened.indexOf(home.store), 1);
    copyFileSync(backup, homePath);
    machines[HOME] = { store: openStore(homePath), models: made() };
    counts.restores += 1;
  };

  for (let step = 1; step <= STEPS; step += 1) {
    // Now and then long enough for a request being worked on to stall, which leaves it open.
    vi.setSystemTime(Date.now() + (random(8) === 0 ? 31 : 1) * TICK);
    const dice = random(20);
    if (dice === 0) upgraded();
    else if (dice < 7) work();
    else if (dice < 11) send();
    else if (dice < 19) bring();
    else restore();
    for (const { store, models } of machines) {
      for (const kind of KIND_NAMES)
        expect(stored(store, kind), `${seed} ${kind}: ${path.join(" > ")}`).toEqual(told(models[kind]));
    }
  }
  closeStores();
  rmSync(place, { recursive: true, force: true });
  return counts;
}

describe.each(["merge", "newer-wins"] as const)("random histories of requests under %s", (strategy) => {
  it("give on every computer what the rules give", { timeout: 30_000 + HISTORIES * 5_000 }, () => {
    const total = { works: 0, imports: 0, merges: 0, settled: 0, restores: 0 };
    for (let seed = FIRST_SEED; seed < FIRST_SEED + HISTORIES; seed += 1) {
      vi.setSystemTime(START + TICK);
      const counts = runHistory(seed, strategy);
      for (const name of Object.keys(total) as Array<keyof typeof total>) total[name] += counts[name];
    }
    // Finishing here what two files hold half of each needs a restore between them, so few histories have it.
    const { settled, ...common } = total;
    expect(Math.min(...Object.values(common))).toBeGreaterThan(0);
    if (process.env.REQUEST_HISTORIES)
      console.log(JSON.stringify({ strategy, FIRST_SEED, HISTORIES, ...common, settled }));
  });
});
