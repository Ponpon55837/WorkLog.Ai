import { describe, expect, it } from "vitest";
import type { AgentReviewVerdict } from "../../packages/core/src/index.js";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { observeReads } from "../helpers/observe-reads.js";
import { stillOpen } from "./still-open.js";

type Project = ReturnType<Fixture["project"]>;

/** One old page with a waiting update request in `asked`, and `newer` later pages in `others` that need nothing. */
function pagesAround(f: Fixture, asked: Project, others: Project, newer: number): string {
  const requested = f.store.requestKnowledgePageUpdate({
    projectRoot: asked.root,
    slug: "asked",
    title: "Asked",
    question: "What changed?",
  });
  if (requested.outcome !== "knowledge_page_update_requested") throw new Error(requested.outcome);
  const template = f.db.prepare("SELECT * FROM knowledge_pages WHERE slug = 'asked'").get() as Record<string, unknown>;
  f.db.prepare("UPDATE knowledge_pages SET updated_at = ? WHERE id = ?").run(at(0), template["id"] as string);
  const add = copyRows(f.db, "knowledge_pages", template);
  for (let index = 0; index < newer; index += 1) {
    add({
      id: `quiet-${index}`,
      project_id: others.id,
      slug: `quiet-${index}`,
      update_requested_at: null,
      updated_at: new Date(Date.UTC(2026, 5, 1) + index * 1000).toISOString(),
    });
  }
  return template["id"] as string;
}

function waitingPages(f: Fixture, projectId?: string): string[] {
  const result = f.store.getAttention({ kind: "knowledge_page", ...(projectId ? { projectId } : {}) });
  if (result.outcome !== "attention") throw new Error(result.outcome);
  return result.items.map((item) => item.sourceId);
}

describe("#654 a waiting page update request stays in the attention list", () => {
  it("lists the request beside 199 newer pages of another project", () => {
    const f = fixture();
    const asked = f.project("asked");
    const id = pagesAround(f, asked, f.project("others"), 199);
    expect(waitingPages(f)).toEqual([id]);
  });

  stillOpen("lists the request beside 200 newer pages of another project", () => {
    const f = fixture();
    const asked = f.project("asked");
    const id = pagesAround(f, asked, f.project("others"), 200);
    expect(waitingPages(f, asked.id)).toEqual([id]);
    expect(waitingPages(f)).toEqual([id]);
  });

  stillOpen("lists the request beside 200 newer pages of its own project", () => {
    const f = fixture();
    const asked = f.project("asked");
    const id = pagesAround(f, asked, asked, 200);
    expect(waitingPages(f, asked.id)).toEqual([id]);
  });
});

describe("#658 a file history page reads what it shows, not the whole history", () => {
  const PATH = "src/lamp/beam.ts";

  /** Rows returned to Node, and the most any one statement returned, for the first page and the next one. */
  function rowsRead(sessions: number) {
    const f = fixture();
    const owner = f.project("lamp");
    for (let index = 0; index < sessions; index += 1) {
      f.finalize(owner, `s-${index}`, { completedAt: at(Math.floor(index / 24), index % 24), files: [PATH] });
    }
    // The first read builds the path index; only the reads after it are counted.
    builtBeforeReads(f.store).getFileHistory({ projectRoot: owner.root, paths: [PATH], limit: 4 });
    const first = observeReads(f.db, () =>
      f.store.getFileHistory({ projectRoot: owner.root, paths: [PATH], limit: 4 }),
    );
    if (first.result.outcome !== "file_history") throw new Error(first.result.outcome);
    const file = first.result.files[0]!;
    const { completeness } = file.recent;
    if (completeness.state !== "partial" || !("nextCursor" in completeness)) throw new Error("Expected a next page.");
    const next = observeReads(f.db, () =>
      f.store.getFileHistory({
        projectRoot: owner.root,
        paths: [PATH],
        limit: 4,
        cursor: completeness.nextCursor!,
      }),
    );
    expect(file.totals.sessions).toBe(sessions);
    const rows = (reads: typeof first.reads) => reads.map((read) => read.rows);
    return { first: rows(first.reads), next: rows(next.reads) };
  }

  it("returns the same number of rows for 40 and for 160 Sessions of the path", () => {
    const small = rowsRead(40);
    expect(rowsRead(160)).toEqual(small);
    expect(Math.max(...small.first, ...small.next)).toBeLessThanOrEqual(10);
  });
});

/** An open review request holding one candidate of `body`, and one decision per entry of `decisions`. */
function review(body: string, decisions: string[]) {
  const f = fixture();
  const owner = f.project("review");
  const finalized = f.store.finalizeSession({
    projectRoot: owner.root,
    idempotencyKey: "source",
    title: "Source",
    summary: "Source.",
    completedAt: at(1),
    workSummary: {
      outcomes: ["Outcome"],
      scope: [],
      decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
      verification: [],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const asked = f.store.requestKnowledgeCandidates(owner.root);
  if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
  const proposed = f.store.submitKnowledgeCandidates({
    requestId: asked.request.id,
    candidates: [
      {
        sourceSessionId: finalized.session.id,
        kind: "gotcha",
        title: "Long rule",
        body,
        appliesTo: [],
        rationale: "Seen in the source.",
      },
    ],
  });
  if (proposed.outcome !== "knowledge_candidates_submitted") throw new Error(proposed.outcome);
  const opened = f.store.requestAgentReview({ projectRoot: owner.root, idempotencyKey: "review" });
  if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
  const context = f.store.getAgentReviewContext({ requestId: opened.request.id });
  if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
  return {
    f,
    owner,
    candidateId: proposed.candidates[0]!.id,
    context,
    submit: (verdict: AgentReviewVerdict) => {
      const result = f.store.submitAgentReviewVerdicts({
        requestId: opened.request.id,
        idempotencyKey: "submit",
        verdicts: [verdict],
      });
      if (result.outcome !== "agent_review_verdicts_submitted") throw new Error(result.outcome);
      return result.results[0]!.outcome;
    },
  };
}

const TAIL = "UNSENT TAIL";
const LONG = `${"word ".repeat(1_000)}${TAIL}`;

describe("#698 an Agent's verdict is bounded by what was sent to it", () => {
  stillOpen("does not accept a candidate whose body was sent cut, without edits.body", () => {
    const { submit, candidateId, context } = review(LONG, []);
    if (JSON.stringify(context).includes(TAIL)) throw new Error("The tail was sent.");
    const outcome = submit({ itemId: candidateId, itemKind: "candidate", verdict: "accept", reason: "Read it." });
    expect(outcome).not.toBe("applied");
  });

  stillOpen("does not confirm a decision whose text was sent cut", () => {
    const { submit, context } = review("Short body.", [LONG]);
    if (JSON.stringify(context).includes(TAIL)) throw new Error("The tail was sent.");
    const item = context.items.find((entry) => entry.itemKind === "decision")!;
    const outcome = submit({ itemId: item.id, itemKind: "decision", verdict: "confirm", reason: "Read it." });
    expect(outcome).not.toBe("applied");
  });

  stillOpen("does not apply a verdict on an item of a page that was not read", () => {
    const decisions = Array.from({ length: 40 }, (_, index) => `Decision ${index}: ${"detail ".repeat(200)}`);
    const { f, submit, context } = review("Short body.", decisions);
    if (context.completeness.state !== "partial") throw new Error("Everything fit on one page.");
    const sent = new Set(context.items.map((item) => item.id));
    const unread = (f.db.prepare("SELECT id FROM session_decisions").all() as Array<{ id: string }>).find(
      ({ id }) => !sent.has(id),
    )!;
    const outcome = submit({ itemId: unread.id, itemKind: "decision", verdict: "confirm", reason: "Read it." });
    expect(outcome).not.toBe("applied");
  });

  for (const how of ["archive", "supersede"] as const) {
    stillOpen(`puts an Agent's ${how} of Knowledge a person confirmed on the list a person can overturn`, () => {
      const f = fixture();
      const owner = f.project("confirmed");
      const rule = {
        projectRoot: owner.root,
        kind: "gotcha" as const,
        title: "Rule",
        body: "Rule body.",
        appliesTo: [],
      };
      const recorded = f.store.recordKnowledge({ ...rule, idempotencyKey: "rule" });
      if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
      const id = recorded.knowledge.id;
      f.store.updateKnowledge({ projectRoot: owner.root, knowledgeId: id, confirm: true }, "user");
      // What work_update_knowledge and work_record_knowledge run.
      if (how === "archive") f.store.updateKnowledge({ projectRoot: owner.root, knowledgeId: id, status: "archived" });
      else f.store.recordKnowledge({ ...rule, title: "Other", idempotencyKey: "other", supersedesId: id });
      const { status } = f.db.prepare("SELECT status FROM knowledge WHERE id = ?").get(id) as { status: string };
      const listed = f.db.prepare("SELECT COUNT(*) AS n FROM agent_review_request_items WHERE item_id = ?").get(id);
      expect({ status, listed }).not.toEqual({ status: "archived", listed: { n: 0 } });
    });
  }
});
