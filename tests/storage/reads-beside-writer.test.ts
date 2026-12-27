// The start-of-work context and the attention page while another program is in the middle of a write: they answer from
// what is kept and leave their upkeep (stalled requests, projections behind their facts) to the next read.
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";

const TWO_HOURS_AGO = new Date(Date.now() - 2 * 3_600_000).toISOString();

type Owner = ReturnType<Fixture["project"]>;

function finalize(f: Fixture, owner: Owner): void {
  const result = f.store.finalizeSession({
    projectRoot: owner.root,
    idempotencyKey: "s",
    title: "Session",
    summary: "Fictional summary.",
    changedFiles: ["src/a.ts"],
    knowledge: [{ kind: "convention", title: "Rule", body: "Fictional rule.", appliesTo: ["src/**"] }],
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
}

/** Every kind of upkeep a read does: a stalled request, and Sessions the projections are behind. */
function leaveUpkeep(f: Fixture, owner: Owner): void {
  finalize(f, owner);
  const requested = f.store.requestKnowledgeCandidates(owner.root);
  if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
  buildProjections(f.store);
  f.db.prepare("UPDATE knowledge_candidate_requests SET status = 'processing', started_at = ?").run(TWO_HOURS_AGO);
  f.db.prepare("UPDATE sessions SET changed_files_json = '[]'").run();
}

/** The wait each lock is asked with while `read` runs, in milliseconds. */
function waitsOf(db: DatabaseSync, read: () => unknown): number[] {
  const waits: number[] = [];
  const exec = db.exec.bind(db);
  db.exec = (sql) => {
    if (sql.startsWith("BEGIN IMMEDIATE")) {
      waits.push((db.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout);
    }
    exec(sql);
  };
  read();
  db.exec = exec;
  return waits;
}

it.each<[string, (f: Fixture, owner: Owner) => unknown]>([
  ["the start-of-work context", (f, owner) => f.store.getContext(owner.root)],
  ["the attention page", (f) => f.store.getAttention({})],
])("%s asks for the lock another program holds without waiting for it", (_name, read) => {
  const f = fixture({ onDisk: true });
  const owner = f.project("a");
  leaveUpkeep(f, owner);
  const status = () =>
    (f.db.prepare("SELECT status FROM knowledge_candidate_requests").get() as { status: string }).status;
  const other = new DatabaseSync(f.db.location()!);
  other.exec("BEGIN IMMEDIATE");

  const start = performance.now();
  const waits = waitsOf(f.db, () => read(f, owner));
  const elapsed = performance.now() - start;
  const statusBeside = status();
  other.exec("ROLLBACK");
  other.close();

  expect(waits.length).toBeGreaterThan(0);
  expect(new Set(waits)).toEqual(new Set([0]));
  // A write outside a transaction would wait the connection's 5 s.
  expect(elapsed).toBeLessThan(2_500);
  expect(statusBeside).toBe("processing");
});
