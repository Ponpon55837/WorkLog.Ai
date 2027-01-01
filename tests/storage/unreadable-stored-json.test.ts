// One stored text that is not JSON costs the read of that text only: the rest of the answer is as it was.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fakeClock, tick, verdictWorld } from "../helpers/agent-verdict-world.js";

const BROKEN = ["{broken", "", "{status:'passed'}", '["a"'];
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-unreadable-"));
  directories.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, status: "passed" | "failed" = "passed") => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: key,
      summary: `${key} summary.`,
      completedAt: "2026-03-02T00:00:00.000Z",
      changedFiles: [],
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status },
    });
    if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
    return result.session.id;
  };
  return { root, store, project, finalize, db: store.databaseHandle };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe.each(BROKEN)("a stored text that is not JSON: %j", (text) => {
  it.each(["previous_json", "resulting_json"])(
    "leaves the other recovered Sessions of the candidate backlog, in %s",
    (column) => {
      const { root, store, finalize, db } = setup();
      const [damaged, recovered] = ["damaged", "recovered"].map((key) => {
        const id = finalize(key, "failed");
        store.updateSessionVerification(id, { status: "passed" }, "agent");
        return id;
      });
      const update = db.prepare(`UPDATE session_verification_updates SET ${column} = ? WHERE session_id = ?`);
      expect(update.run(text, damaged!).changes).toBe(1);

      expect(store.listKnowledgeCandidates({ projectRoot: root })).toMatchObject({
        backlog: [{ uncoveredSessions: 2, highValueSessions: 1 }],
      });
      const request = store.requestKnowledgeCandidates(root);
      expect(request).toMatchObject({ request: { sourceSessionIds: [recovered] } });
    },
  );

  it("covers no Session through a candidate request whose source list it is", () => {
    const { root, store, finalize, db } = setup();
    const id = finalize("one", "failed");
    store.updateSessionVerification(id, { status: "passed" }, "agent");
    store.requestKnowledgeCandidates(root);
    db.prepare("UPDATE knowledge_candidate_requests SET status = 'completed', source_session_ids_json = ?").run(text);
    expect(store.listKnowledgeCandidates({ projectRoot: root })).toMatchObject({
      backlog: [{ uncoveredSessions: 1, highValueSessions: 1 }],
    });
  });

  it("tells no count of sources of the report and backfill requests whose source list it is", () => {
    const { store, project, finalize, db } = setup();
    finalize("one");
    db.prepare("UPDATE sessions SET work_summary_json = '{}', verification_json = NULL").run();
    expect(
      store.requestReportSynthesis({ idempotencyKey: "report", period: "month", date: "2026-03-15" }).outcome,
    ).toBe("report_synthesis_request");
    expect(store.requestMetadataBackfill({ idempotencyKey: "backfill", projectId: project.id }).outcome).toBe(
      "metadata_backfill_request",
    );
    for (const table of ["report_synthesis_requests", "metadata_backfill_requests"])
      expect(db.prepare(`UPDATE ${table} SET source_session_ids_json = ?`).run(text).changes).toBe(1);

    const readingOf = (page: object) =>
      "items" in page && Array.isArray(page.items)
        ? page.items.map((item) => [item.sourceSessionCount, item.unreadable])
        : page;
    expect(readingOf(store.listReportSynthesisRequestsByCursor())).toEqual(
      text === "" ? [[0, undefined]] : [[undefined, ["sourceSessionIds"]]],
    );
    expect(readingOf(store.listMetadataBackfillRequestsByCursor())).toEqual(
      text === "" ? [[0, undefined]] : [[undefined, ["sourceSessionIds"]]],
    );
    expect(() => store.getAttention()).not.toThrow();
  });
});

describe("a Knowledge audit entry that is not JSON", () => {
  fakeClock();

  it.each(["before_json", "after_json", "changed_fields_json"])(
    "fails neither the history nor an overturn, in %s",
    (column) => {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      w.doubt(id);
      tick();
      expect(w.open().submit("knowledge", id, "archive").outcome).toBe("applied");
      const db = w.store.databaseHandle;
      db.prepare(`UPDATE knowledge_audit SET ${column} = '{broken' WHERE knowledge_id = ?`).run(id);
      expect(w.store.getKnowledgeHistory({ knowledgeId: id, view: "changes" })).toMatchObject({
        changes: { items: [{ action: "archived" }, { action: "updated" }, { action: "created" }] },
      });
      expect(() => w.overturn("knowledge", id)).not.toThrow();
    },
  );
});
