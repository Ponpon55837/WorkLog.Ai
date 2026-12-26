// The smallest counterexamples of #698 and #608. Each states what must hold; run on the base ref to see it fail there.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReviewItemKind, AgentReviewVerdict } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { fixture } from "../helpers/repro-fixture.js";
import { MCP_BUDGET } from "./mcp-budget.js";

const START = Date.UTC(2030, 0, 1);
const tick = (ms = 60_000) => vi.setSystemTime(Date.now() + ms);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

function world() {
  const f = fixture();
  const owner = f.project("one");
  let keys = 0;
  const on = (store: WorkIntelligenceStore, db: DatabaseSync, root: string) => {
    const record = (title: string, supersedesId?: string, review?: object, actor: "user" | "agent" = "agent") => {
      const input = {
        projectRoot: root,
        idempotencyKey: `k${++keys}`,
        kind: "gotcha" as const,
        title,
        body: `${title} body.`,
        appliesTo: [`src/${title.toLowerCase()}/**`],
        ...(supersedesId ? { supersedesId } : {}),
        ...(review ? { review } : {}),
      };
      return store.recordKnowledge(input as never, ...([actor] as never[]));
    };
    const recorded = (...args: Parameters<typeof record>) => {
      const result = record(...args);
      if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
      return result.knowledge.id;
    };
    const update = (id: string, change: object, actor: "user" | "agent") =>
      store.updateKnowledge({ projectRoot: root, knowledgeId: id, ...change } as never, actor);
    const status = (id: string) =>
      (db.prepare("SELECT status FROM knowledge WHERE id = ?").get(id) as { status: string }).status;
    const doubt = (...ids: string[]) => {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `s${++keys}`,
        title: "Session",
        summary: "Session.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        contradictedKnowledgeIds: ids,
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
    };
    const open = () => {
      const result = store.requestAgentReview({ projectRoot: root, idempotencyKey: `r${++keys}` });
      if (result.outcome !== "agent_review_request") throw new Error(result.outcome);
      const seen = new Map<string, string | undefined>();
      let cursor: string | undefined;
      do {
        const context = store.getAgentReviewContext({
          requestId: result.request.id,
          budget: MCP_BUDGET,
          ...(cursor ? { cursor } : {}),
        });
        if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
        for (const item of context.items) seen.set(item.id, (item as { seen?: string }).seen);
        cursor = (context.completeness as { nextCursor?: string }).nextCursor;
      } while (cursor);
      const submit = (itemKind: AgentReviewItemKind, itemId: string, verdict: string, extra: object = {}) => {
        const answer = store.submitAgentReviewVerdicts({
          requestId: result.request.id,
          idempotencyKey: `v${++keys}`,
          verdicts: [
            {
              itemKind,
              itemId,
              verdict,
              reason: "Evidence.",
              seen: seen.get(itemId),
              ...extra,
            } as unknown as AgentReviewVerdict,
          ],
        });
        if (answer.outcome !== "agent_review_verdicts_submitted") throw new Error(JSON.stringify(answer));
        return answer.results[0]!;
      };
      return { id: result.request.id, seen, submit };
    };
    const overturn = (itemKind: AgentReviewItemKind, itemId: string) =>
      overturnAsListed(store, db, { projectRoot: root, itemKind, itemId });
    const listed = () => {
      const result = store.listAgentReviewedKnowledge({ projectRoot: root });
      if (result.outcome !== "agent_reviewed_knowledge") throw new Error(result.outcome);
      return result.items.map((item) => item.knowledge.id);
    };
    const seenNow = (id: string) => {
      const read = store.getKnowledgeHistory({ knowledgeId: id, view: "current" } as never) as { seen?: string };
      return read.seen!;
    };
    return { store, db, root, record, recorded, update, status, doubt, open, overturn, listed, seenNow };
  };
  const second = () => {
    const g = fixture();
    const move = (
      from: WorkIntelligenceStore,
      to: WorkIntelligenceStore,
      strategy: "newer-wins" | "merge" = "newer-wins",
    ) => {
      const result = to.importProjectData({ bundle: from.exportProjectData({ type: "all" }), strategy } as never);
      if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 2000));
    };
    move(f.store, g.store);
    const root = (g.db.prepare("SELECT root_path FROM projects LIMIT 1").get() as { root_path: string }).root_path;
    g.db.exec("UPDATE projects SET status = 'tracked'");
    return { ...on(g.store, g.db, root), move };
  };
  return { ...on(f.store, f.db, owner.root), f, owner, second };
}

describe("an overturn takes back only the state its verdict made (#608)", () => {
  for (const [name, gap] of [
    ["a minute apart", 60_000],
    ["in one millisecond", 0],
  ] as const)
    it(`K1 leaves Knowledge a person restored and archived again, ${name}`, () => {
      const w = world();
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
    const w = world();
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
    const w = world();
    const first = w.recorded("First");
    const second = w.recorded("Second", first, undefined, "user");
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
    const w = world();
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
    const w = world();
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
      const w = world();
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
    const w = world();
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
    const w = world();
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
      const w = world();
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
    const w = world();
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
    const row = w.db.prepare("SELECT last_confirmed_at FROM knowledge WHERE id = ?").get(id);
    expect(row).toEqual({ last_confirmed_at: new Date(START + 60_000).toISOString() });
  });

  it("K17 keeps what a person overturned on another computer out of a request already open here", () => {
    const w = world();
    const id = w.recorded("Rule");
    w.doubt(id);
    const other = w.second();
    tick();
    const review = other.open();
    review.submit("knowledge", id, "confirm");
    tick();
    other.overturn("knowledge", id);
    tick();
    const here = w.open();
    other.move(other.store, w.store);
    // The Agent reads the item again after the import, so its seen is the current one.
    const again = w.open();
    expect(again.id).toBe(here.id);
    expect(again.submit("knowledge", id, "archive").outcome).not.toBe("applied");
  });

  for (const again of ["confirm", "archive"])
    it(`K15 a verdict sent again as ${again} leaves the applied one on the list`, () => {
      const w = world();
      const id = w.recorded("Rule");
      const waiting = w.recorded("Waiting");
      w.doubt(id, waiting);
      tick();
      const review = w.open();
      expect(review.submit("knowledge", id, "archive").outcome).toBe("applied");
      tick();
      expect(review.submit("knowledge", id, again).outcome).toBe("skipped_reviewed");
      expect(w.listed()).toEqual([id]);
      w.overturn("knowledge", id);
      expect(w.status(id)).toBe("active");
    });

  it("K7 keeps a person's confirmation given in the same millisecond, whichever ID is greater", () => {
    for (let round = 0; round < 12; round += 1) {
      const w = world();
      const id = w.recorded("Rule");
      w.doubt(id);
      tick();
      w.open().submit("knowledge", id, "confirm");
      w.update(id, { confirm: true }, "user");
      w.overturn("knowledge", id);
      const row = w.db.prepare("SELECT last_confirmed_at FROM knowledge WHERE id = ?").get(id) as {
        last_confirmed_at: string | null;
      };
      expect(row.last_confirmed_at).not.toBeNull();
    }
  });
});

describe("a verdict is bounded by the state the Agent read (#698)", () => {
  it("K8 refuses a Knowledge verdict after a person archived and restored it", () => {
    const w = world();
    const id = w.recorded("Rule");
    w.doubt(id);
    tick();
    const review = w.open();
    tick();
    w.update(id, { status: "archived" }, "user");
    w.update(id, { status: "active" }, "user");
    tick();
    expect(review.submit("knowledge", id, "archive").outcome).not.toBe("applied");
    expect(w.status(id)).toBe("active");
  });

  const candidates = (w: ReturnType<typeof world>, ...bodies: string[]) => {
    const session = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "source",
      title: "Session",
      summary: "Session.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (session.outcome !== "finalized") throw new Error(session.outcome);
    const asked = w.store.requestKnowledgeCandidates(w.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
    const proposed = w.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: bodies.map((body, index) => ({
        sourceSessionId: session.session.id,
        kind: "gotcha" as const,
        title: `Pears ${index}`,
        body,
        appliesTo: [],
        rationale: "Seen.",
      })),
    });
    if (proposed.outcome !== "knowledge_candidates_submitted") throw new Error(proposed.outcome);
    return proposed.candidates.map((candidate) => candidate.id);
  };

  for (const [name, body, whole] of [
    ["fits", "x".repeat(19_990), true],
    ["is cut", '\\"'.repeat(9_990), false],
  ] as const)
    it(`K19 a candidate whose text ${name} ${whole ? "can" : "cannot"} be accepted as read`, () => {
      const w = world();
      const [id] = candidates(w, body);
      const review = w.open();
      expect(review.seen.get(id!) !== undefined).toBe(whole);
      expect(review.submit("candidate", id!, "accept").outcome === "applied").toBe(whole);
    });

  it("K20 refuses it also when the reversal came without its request, still open there", () => {
    const w = world();
    const [id] = candidates(w, "Prune.", "Water.");
    const other = w.second();
    tick();
    const review = w.open();
    tick();
    other.open().submit("candidate", id!, "accept");
    tick();
    other.overturn("candidate", id!);
    other.move(other.store, w.store);
    tick();
    expect(review.submit("candidate", id!, "accept").outcome).not.toBe("applied");
  });

  it("K9 refuses a candidate verdict after a person reversed one like it on another computer", () => {
    const w = world();
    const session = w.store.finalizeSession({
      projectRoot: w.root,
      idempotencyKey: "source",
      title: "Session",
      summary: "Session.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (session.outcome !== "finalized") throw new Error(session.outcome);
    const asked = w.store.requestKnowledgeCandidates(w.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
    const proposed = w.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: [
        {
          sourceSessionId: session.session.id,
          kind: "gotcha",
          title: "Pears",
          body: "Prune.",
          appliesTo: [],
          rationale: "Seen.",
        },
      ],
    });
    if (proposed.outcome !== "knowledge_candidates_submitted") throw new Error(proposed.outcome);
    const id = proposed.candidates[0]!.id;
    const other = w.second();
    tick();
    const review = w.open();
    tick();
    other.open().submit("candidate", id, "accept");
    tick();
    other.overturn("candidate", id);
    other.move(other.store, w.store);
    tick();
    expect(review.submit("candidate", id, "accept").outcome).not.toBe("applied");
  });
});

describe("a general tool cannot step around a person's confirmation (#698)", () => {
  /** A (confirmed by a person, active) beneath an archived B that replaced it once. */
  const beneath = () => {
    const w = world();
    const a = w.recorded("Rule");
    const b = w.recorded("Other", a);
    tick();
    w.update(b, { status: "archived" }, "user");
    w.update(a, { status: "active" }, "user");
    w.update(a, { confirm: true }, "user");
    tick();
    return { w, a, b };
  };

  it("K10 by restoring a record that replaced it", () => {
    const { w, a, b } = beneath();
    w.update(b, { status: "active" }, "agent");
    expect(w.status(a) === "active" || w.listed().includes(a)).toBe(true);
  });

  it("K11 by replacing a record that replaced it", () => {
    const { w, a, b } = beneath();
    w.record("Third", b);
    expect(w.status(a) === "active" || w.listed().includes(a)).toBe(true);
  });

  it("K12 by rewriting its body in place", () => {
    const w = world();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "user");
    tick();
    w.update(id, { body: "Something else." }, "agent");
    expect(w.db.prepare("SELECT body FROM knowledge WHERE id = ?").get(id)).toEqual({ body: "Rule body." });
  });

  for (const how of ["archive", "supersede"] as const)
    it(`K13 ${how} with what the read sent is applied, listed, and undone by an overturn`, () => {
      const w = world();
      const id = w.recorded("Rule");
      w.update(id, { confirm: true }, "user");
      tick();
      const review = { seen: w.seenNow(id), reason: "The file is gone." };
      if (how === "archive") w.update(id, { status: "archived", review }, "agent");
      else w.record("Other", id, review);
      expect([w.status(id), w.listed()]).toEqual(["archived", [id]]);
      tick();
      expect(w.overturn("knowledge", id).outcome).toBe("agent_review_overturned");
      expect(w.status(id)).toBe("active");
      expect(w.update(id, { status: "archived", review: { ...review, seen: w.seenNow(id) } }, "agent")).toMatchObject({
        outcome: "rejected",
        reason: "overturned_by_person",
      });
    });

  it("K21 by an edit beside an archive, which an overturn would not bring back", () => {
    const w = world();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "user");
    tick();
    const review = { seen: w.seenNow(id), reason: "The file is gone." };
    w.update(id, { status: "archived", body: "Something else.", review }, "agent");
    expect(w.db.prepare("SELECT body FROM knowledge WHERE id = ?").get(id)).toEqual({ body: "Rule body." });
  });

  it("K14 an Agent's own confirmation is not a person's, and an old seen is refused", () => {
    const w = world();
    const id = w.recorded("Rule");
    w.update(id, { confirm: true }, "agent");
    tick();
    expect(w.update(id, { body: "Edited." }, "agent").outcome).toBe("knowledge_updated");
    const seen = w.seenNow(id);
    w.update(id, { confirm: true }, "user");
    expect(w.update(id, { status: "archived" }, "agent")).toMatchObject({ reason: "review_needed" });
    expect(w.update(id, { status: "archived", review: { seen, reason: "Old." } }, "agent")).toMatchObject({
      reason: "read_again",
    });
  });
});
