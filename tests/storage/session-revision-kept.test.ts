// The revision an Agent holds (`knownRevision`) is a digest of the whole detail, so a read that names other columns, or
// counts the characters of a kept handoff in SQL, would tell every Agent that every Session changed.
import { afterEach, expect, it, vi } from "vitest";
import { pinClock, seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { SESSION_PART_SQL } from "../../packages/storage/src/query/session-parts.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fixture } from "../helpers/repro-fixture.js";

const RealDate = Date;
let restoreIds = () => {};

/** An open database, and the clock and the IDs of what is written to it, whatever its migrations read of both. */
function opened() {
  const world = fixture();
  pinClock(undefined, { logical: true });
  restoreIds = seedRandomUuids();
  return world;
}

afterEach(() => {
  restoreIds();
  globalThis.Date = RealDate;
  vi.restoreAllMocks();
});

/** A Session with a row in every list of its detail, its handoff holding characters of two UTF-16 units. */
function filled(store: WorkIntelligenceStore, projectRoot: string): string {
  const { session } = store.finalizeSession({
    projectRoot,
    idempotencyKey: "filled",
    title: "Fictional orchard",
    summary: "Pruned the fictional rows.",
    changedFiles: ["src/orchard.ts", "src/果園.ts"],
    verification: { status: "passed", summary: "Fictional checks passed" },
    workSummary: {
      outcomes: ["Rows pruned"],
      scope: ["src/orchard.ts"],
      decisions: [{ text: "Keep the old gate", origin: "agent_autonomous" }],
      verification: ["Fictional checks passed"],
      nextSteps: ["Water the rows"],
    },
    events: [{ type: "note", summary: "A fictional note" }],
    handoffContent: "# 果園 🍎🍏\nfictional",
  }) as { session: { id: string } };
  const { evidence } = store.attachEvidence({
    sessionId: session.id,
    kind: "url",
    reference: "https://example.invalid/a",
    summary: "first",
  }) as { evidence: { id: string } };
  store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "wrong page" });
  store.attachDiagram({
    sessionId: session.id,
    idempotencyKey: "flow",
    title: "Flow",
    kind: "architecture",
    formatVersion: 1,
    source: JSON.stringify({ version: 1, nodes: [{ id: "gate", label: "Gate" }] }),
  });
  store.updateSessionVerification(session.id, { status: "failed", summary: "A later look" }, "web");
  store.setSessionVoid({ sessionId: session.id, voided: true, reason: "duplicate" });
  store.setSessionVoid({ sessionId: session.id, voided: false });
  return session.id;
}

const revisionOf = (store: WorkIntelligenceStore, sessionId: string) => {
  const read = store.getSessionDetailForAgent({ sessionId });
  if (read.outcome !== "session_detail") throw new Error(read.outcome);
  return read.session.revision;
};

// Those of 0c1dee7ef, the last version that read whole rows, with the `total` that `links` has since 490ffafb8. A new
// field of the detail moves them; a change of how the same detail is read must not.
it("is the one the whole rows gave", () => {
  const { store, project, finalize } = opened();
  const owner = project("orchard");
  const plain = finalize(owner, "plain", { completedAt: "2026-11-01T00:00:00.000Z", files: [] });
  const full = filled(store, owner.root);

  expect([plain, full].map((id) => revisionOf(store, id))).toEqual(["tW2wRUObk2WaIjTq", "4y4Fy6g3MAixDsWy"]);
});

it("does not depend on the columns a list of the detail names", () => {
  const { store, db, project } = opened();
  const id = filled(store, project("orchard").root);
  const lists = Object.entries(SESSION_PART_SQL).filter(([part]) => part !== "knowledge");
  const known = revisionOf(store, id);
  const prepare = db.prepare.bind(db);
  const widened = new Map<string, number>();
  vi.spyOn(db, "prepare").mockImplementation((sql) => {
    const list = lists.find(([, named]) => named === sql);
    if (!list) return prepare(sql);
    const statement = prepare(sql.replace(/^SELECT .+? FROM /, "SELECT * FROM "));
    widened.set(list[0], statement.all(id).length);
    return statement;
  });

  expect(revisionOf(store, id)).toBe(known);
  // Every list was read as whole rows, and none was empty.
  expect([...widened.keys()].sort()).toEqual(lists.map(([part]) => part).sort());
  expect([...widened.values()].filter((rows) => rows === 0)).toEqual([]);
});
