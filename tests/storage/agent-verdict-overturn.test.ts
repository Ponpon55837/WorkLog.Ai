// An overturn takes back only the state its verdict made (#608).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { START, fakeClock, tick, verdictWorld } from "../helpers/agent-verdict-world.js";
import { buildProjections } from "../helpers/build-projections.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

fakeClock();

describe("an overturn takes back only the state its verdict made (#608)", () => {
  for (const [name, gap] of [
    ["a minute apart", 60_000],
    ["in one millisecond", 0],
  ] as const)
    it(`K1 leaves Knowledge a person restored and archived again, ${name}`, () => {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      w.doubt(id);
      tick();
      expect(w.open().submit("knowledge", id, "archive").outcome).toBe("applied");
      tick(gap);
      w.update(id, { status: "active" }, "user");
      tick(gap);
      w.update(id, { status: "archived" }, "user");
      tick(gap);
      w.overturn("knowledge", id);
      expect(w.status(id)).toBe("archived");
    });

  it("K2 leaves a replaced Knowledge a person restored and archived again", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    tick();
    const draft = { knowledge: { title: "Successor", body: "New body." } };
    const result = w.open().submit("knowledge", id, "supersede", draft);
    expect(result.outcome).toBe("applied");
    const successor = result.knowledgeId!;
    tick();
    w.update(successor, { status: "archived" }, "user");
    w.update(id, { status: "active" }, "user");
    w.update(id, { status: "archived" }, "user");
    tick();
    w.overturn("knowledge", id);
    expect(w.status(id)).toBe("archived");
  });

  it("K22 leaves an earlier version a person chose again, and does not archive it", () => {
    const w = verdictWorld();
    const first = w.recorded("First");
    const second = w.recorded("Second", first);
    w.doubt(second);
    tick();
    expect(w.open().submit("knowledge", second, "archive").outcome).toBe("applied");
    tick();
    w.update(first, { status: "active" }, "user");
    tick();
    w.overturn("knowledge", second);
    expect([w.status(first), w.status(second)]).toEqual(["active", "archived"]);
  });

  it("K3 leaves it on the other computer after an import", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    tick();
    w.open().submit("knowledge", id, "archive");
    const other = w.second();
    tick();
    other.update(id, { status: "active" }, "user");
    other.update(id, { status: "archived" }, "user");
    tick();
    other.move(other.store, w.store);
    w.overturn("knowledge", id);
    expect(w.status(id)).toBe("archived");
  });

  it("K4 restores what the verdict archived, also when the record was edited since, here and after an import", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    tick();
    w.open().submit("knowledge", id, "archive");
    w.update(id, { body: "Edited." }, "user");
    const other = w.second();
    tick();
    w.overturn("knowledge", id);
    other.overturn("knowledge", id);
    expect([w.status(id), other.status(id)]).toEqual(["active", "active"]);
  });

  for (const again of [true, false])
    it(`K5 a verdict from before the link: ${again ? "leaves a later archive" : "restores its own"}`, () => {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      w.doubt(id);
      tick();
      w.open().submit("knowledge", id, "archive");
      w.db
        .prepare("UPDATE knowledge_audit SET id = 'legacy-' || id WHERE knowledge_id = ? AND action = 'archived'")
        .run(id);
      tick();
      if (again) for (const status of ["active", "archived"]) w.update(id, { status }, "user");
      tick();
      w.overturn("knowledge", id);
      expect(w.status(id)).toBe(again ? "archived" : "active");
    });

  it("K6 undoes the decision's verdict that its row holds, not a later one an import brought without its state", () => {
    const w = verdictWorld();
    const finalized = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "decisions",
      title: "Session",
      summary: "Session.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: "Use pears.", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    expect(finalized.outcome).toBe("finalized");
    const { id } = w.db.prepare("SELECT id FROM session_decisions").get() as { id: string };
    const other = w.second();
    tick();
    w.open().submit("decision", id, "confirm");
    tick();
    other.open().submit("decision", id, "reject");
    other.move(other.store, w.store, "merge");
    expect(w.db.prepare("SELECT review_status FROM session_decisions").get()).toEqual({ review_status: "confirmed" });
    tick();
    const result = w.overturn("decision", id);
    const marked = w.db
      .prepare("SELECT verdict FROM agent_review_request_items WHERE item_id = ? AND overturned_at IS NOT NULL")
      .all(id);
    expect({ outcome: result.outcome, marked }).toEqual({
      outcome: "agent_review_overturned",
      marked: [{ verdict: "confirm" }],
    });
  });

  it("K18 leaves a state an import did not replace, though its verdict arrived beside it", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    const other = w.second();
    tick();
    w.update(id, { status: "archived" }, "user");
    tick();
    other.open().submit("knowledge", id, "archive");
    other.move(other.store, w.store, "merge");
    tick();
    w.overturn("knowledge", id);
    expect(w.status(id)).toBe("archived");
  });

  for (const [theirs, restored] of [
    ["an edit", "active"],
    ["a person's archive", "archived"],
  ] as const)
    it(`K23 tells ${theirs} of the same version on another computer from its own write`, () => {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      w.doubt(id);
      const other = w.second();
      tick();
      if (theirs === "an edit") w.doubt(id);
      else w.update(id, { status: "archived" }, "user");
      other.open().submit("knowledge", id, "archive");
      other.move(w.store, other.store, "merge");
      tick();
      other.overturn("knowledge", id);
      expect(other.status(id)).toBe(restored);
    });

  it("K16 keeps a person's confirmation an import brought, when the Agent's later one is taken back", () => {
    const w = verdictWorld();
    const id = w.recorded("Rule");
    w.doubt(id);
    const other = w.second();
    tick();
    other.update(id, { confirm: true }, "user");
    tick();
    w.open().submit("knowledge", id, "confirm");
    other.move(other.store, w.store);
    tick();
    w.overturn("knowledge", id);
    expect(w.lastConfirmed(id)).toBe(new Date(START + 60_000).toISOString());
  });

  it("K7 keeps a person's confirmation given in the same millisecond, whichever ID is greater", () => {
    for (let round = 0; round < 12; round += 1) {
      const w = verdictWorld();
      const id = w.recorded("Rule");
      w.doubt(id);
      tick();
      w.open().submit("knowledge", id, "confirm");
      w.update(id, { confirm: true }, "user");
      w.overturn("knowledge", id);
      expect(w.lastConfirmed(id)).toBeDefined();
    }
  });
});

describe("a verdict already given in a copy of this data is not given again", () => {
  for (const verdict of ["confirm", "archive"] as const)
    it(`skips the item when a merge brought the ${verdict} it was given in the other copy`, () => {
      const directory = makeTemporaryDirectory("verdict-copy-");
      const w = verdictWorld();
      const id = w.recorded("Rule");
      // The second item keeps the request open: a merge closes one with nothing left to judge.
      w.doubt(id, w.recorded("Other"));
      const review = w.open();
      // A backup taken while the request is open, and the data as it went on afterwards.
      const file = join(directory, "backup.db");
      w.db.prepare("VACUUM INTO ?").run(file);
      tick();
      review.submit("knowledge", id, verdict);
      const later = w.store.exportProjectData(everyProject(w.store));
      const restored = new WorkIntelligenceStore(file);
      try {
        restored.importProjectData({ bundle: later, strategy: "merge" } as never);
        buildProjections(restored);
        tick();
        const item = { itemKind: "knowledge", itemId: id, verdict, reason: "Evidence." };
        const answer = restored.submitAgentReviewVerdicts({
          requestId: review.id,
          idempotencyKey: "again",
          verdicts: [{ ...item, seen: review.seen.get(id) } as never],
        });
        expect(answer).toMatchObject({ results: [{ outcome: "skipped_reviewed" }] });
      } finally {
        restored.close();
        rmSync(directory, { recursive: true, force: true });
      }
    });
});
