import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkSummaryDecisionInput } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { applyMembership, membership, type PlacedRow } from "../../packages/storage/src/outstanding-item-membership.js";
import { DECISION_VERDICT_SQL, rowCarriesVerdict } from "../../packages/storage/src/session-decision-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface Machine {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  root: string;
  projectId: string;
}

interface DecisionRow {
  id: string;
  position: number;
  text: string;
  review_status: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  review_reason: string | null;
  knowledge_id: string | null;
  review_request_id: string | null;
  retired_at: string | null;
}

type DecisionInput = string | WorkSummaryDecisionInput;

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function machine(name = "a"): Machine {
  const parent = makeTemporaryDirectory("wi-decision-rewrite-");
  tempDirs.push(parent);
  const root = join(parent, `${name}-project`);
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(parent, `${name}.sqlite`));
  stores.push(store);
  const project = store.addProject("Rewrite fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId: project.id };
}

function autonomous(texts: DecisionInput[]): WorkSummaryDecisionInput[] {
  return texts.map((text) => (typeof text === "string" ? { text, origin: "agent_autonomous" } : text));
}

function finalize(m: Machine, key: string, decisions: DecisionInput[], status: "passed" | "in_progress" = "passed") {
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: key,
    title: `Rewrite ${key}`,
    summary: status === "in_progress" ? `Started ${key}.` : `Finished ${key}.`,
    completedAt: "2026-10-01T00:00:00.000Z",
    workSummary: { outcomes: [], scope: [], decisions: autonomous(decisions), verification: [], nextSteps: [] },
    changedFiles: ["src/rewrite.ts"],
    verification: { status },
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
  return result.session.id;
}

function rewrite(m: Machine, sessionId: string, key: string, decisions: DecisionInput[]): void {
  const result = m.store.updateSessionWorkSummary(
    { sessionId, idempotencyKey: key, mode: "patch", workSummary: { decisions: autonomous(decisions) } },
    "agent",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(`Expected an update, got ${result.outcome}.`);
}

function rows(m: Machine, sessionId: string): DecisionRow[] {
  return m.db
    .prepare(
      `SELECT id, position, text, review_status, reviewed_by, reviewed_at, review_reason, knowledge_id,
              review_request_id, retired_at
       FROM session_decisions WHERE session_id = ? ORDER BY position`,
    )
    .all(sessionId) as unknown as DecisionRow[];
}

function rowByText(m: Machine, sessionId: string, text: string): DecisionRow {
  const found = rows(m, sessionId).find((row) => row.text === text);
  if (!found) throw new Error(`No decision row with the text ${text}.`);
  return found;
}

function review(m: Machine, decisionId: string, reviewStatus: "confirmed" | "rejected"): void {
  const result = m.store.reviewSessionDecision({ decisionId, projectRoot: m.root, reviewStatus });
  if (result.outcome !== "session_decision_reviewed") throw new Error(`Expected a review, got ${result.outcome}.`);
}

function verdictOf(row: DecisionRow) {
  const { position: _position, retired_at: _retired, text: _text, ...verdict } = row;
  return verdict;
}

describe("a rewrite of the Session summary keeps every review verdict", () => {
  it("keeps a confirmed decision whose wording changed, retired, and adds the new wording as pending", () => {
    const m = machine();
    const sessionId = finalize(m, "reword", ["Cache the schema.", "Keep three retries."]);
    const confirmed = rowByText(m, sessionId, "Cache the schema.");
    review(m, confirmed.id, "confirmed");
    const before = rowByText(m, sessionId, "Cache the schema.");

    rewrite(m, sessionId, "reword-1", ["Cache the schema once per start.", "Keep three retries."]);

    const after = rows(m, sessionId);
    const kept = after.find((row) => row.id === confirmed.id);
    expect(kept).toBeDefined();
    expect(verdictOf(kept!)).toEqual(verdictOf(before));
    expect(kept).toMatchObject({ review_status: "confirmed", reviewed_by: "user", retired_at: expect.any(String) });
    expect(after.filter((row) => row.retired_at === null).map((row) => [row.text, row.review_status])).toEqual([
      ["Cache the schema once per start.", "pending"],
      ["Keep three retries.", "pending"],
    ]);
    expect(kept!.position).toBeGreaterThan(1);
  });

  it("keeps a rejected decision dropped from the summary, retired", () => {
    const m = machine();
    const sessionId = finalize(m, "drop", ["Drop me.", "Stay."]);
    const rejected = rowByText(m, sessionId, "Drop me.");
    review(m, rejected.id, "rejected");

    rewrite(m, sessionId, "drop-1", ["Stay."]);

    expect(rows(m, sessionId)).toMatchObject([
      { text: "Stay.", position: 0, retired_at: null },
      { id: rejected.id, review_status: "rejected", position: 1, retired_at: expect.any(String) },
    ]);
  });

  it("keeps a promoted decision and its Knowledge link when the wording changes", () => {
    const m = machine();
    const sessionId = finalize(m, "promote", ["Promote me."]);
    const decision = rowByText(m, sessionId, "Promote me.");
    const knowledge = m.store.recordKnowledge(
      {
        projectRoot: m.root,
        idempotencyKey: "promote-knowledge",
        kind: "decision",
        title: "Promoted decision",
        body: "Why the decision holds.",
        sessionId,
      },
      "agent",
    );
    if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    m.store.reviewSessionDecision({
      decisionId: decision.id,
      projectRoot: m.root,
      reviewStatus: "promoted",
      knowledgeId: knowledge.knowledge.id,
    });

    rewrite(m, sessionId, "promote-1", ["Promote me, reworded."]);

    expect(rows(m, sessionId).find((row) => row.id === decision.id)).toMatchObject({
      review_status: "promoted",
      knowledge_id: knowledge.knowledge.id,
      retired_at: expect.any(String),
    });
    const detail = m.store.getSessionDetail(sessionId);
    expect(detail?.decisions.find((item) => item.knowledgeId === knowledge.knowledge.id)?.id).toBe(decision.id);
  });

  it("keeps a decision inside an open Agent review request, and the review still applies to it", () => {
    const m = machine();
    const sessionId = finalize(m, "agent-review", ["Under review.", "Also open."]);
    const request = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "agent-review-1" });
    if (request.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${request.outcome}.`);
    const underReview = rowByText(m, sessionId, "Under review.");

    rewrite(m, sessionId, "agent-review-reword", ["Under review, reworded.", "Also open."]);
    expect(rows(m, sessionId).find((row) => row.id === underReview.id)).toMatchObject({
      review_status: "pending",
      retired_at: expect.any(String),
    });

    const submitted = m.store.submitAgentReviewVerdicts(
      asRead(m.store, {
        requestId: request.request.id,
        idempotencyKey: "agent-review-submit",
        verdicts: [{ itemKind: "decision", itemId: underReview.id, verdict: "confirm", reason: "Fictional reason." }],
      }),
    );
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
    expect(rows(m, sessionId).find((row) => row.id === underReview.id)).toMatchObject({
      review_status: "confirmed",
      reviewed_by: "agent",
      review_request_id: request.request.id,
    });
  });

  it("treats white space and a trailing full stop as the same decision", () => {
    const m = machine();
    const sessionId = finalize(m, "normalise", ["Keep  the cache.", "保留快取。"]);
    const first = rowByText(m, sessionId, "Keep  the cache.");
    const second = rowByText(m, sessionId, "保留快取。");
    review(m, first.id, "confirmed");
    review(m, second.id, "rejected");

    rewrite(m, sessionId, "normalise-1", [" Keep the\tcache ", "保留快取"]);

    expect(rows(m, sessionId)).toMatchObject([
      { id: first.id, text: "Keep the\tcache", review_status: "confirmed", retired_at: null },
      { id: second.id, text: "保留快取", review_status: "rejected", retired_at: null },
    ]);
  });

  it("pairs decisions that differ only in spacing or a full stop in the order of position, k-th with k-th", () => {
    const m = machine("same-after-normalising");
    const sessionId = finalize(m, "normalised", ["Same words", "Same words."]);
    const [plain, stopped] = rows(m, sessionId);
    review(m, stopped!.id, "confirmed");

    rewrite(m, sessionId, "respace", ["Same  words", "Same  words"]);

    expect(rows(m, sessionId).map((row) => [row.id, row.position, row.review_status])).toEqual([
      [plain!.id, 0, "pending"],
      [stopped!.id, 1, "confirmed"],
    ]);
  });

  it("brings a retired decision back with its verdict when its text returns", () => {
    const m = machine();
    const sessionId = finalize(m, "return", ["Comes back.", "Stays."]);
    const decision = rowByText(m, sessionId, "Comes back.");
    review(m, decision.id, "confirmed");
    rewrite(m, sessionId, "return-1", ["Stays."]);
    expect(rows(m, sessionId).find((row) => row.id === decision.id)?.retired_at).not.toBeNull();

    rewrite(m, sessionId, "return-2", ["Stays.", "Comes back."]);

    expect(rows(m, sessionId)).toMatchObject([
      { text: "Stays.", position: 0, retired_at: null },
      { id: decision.id, position: 1, review_status: "confirmed", retired_at: null },
    ]);
  });

  it("deletes an unreviewed decision whose wording changed, as before", () => {
    const m = machine();
    const sessionId = finalize(m, "pending", ["Unreviewed.", "Other."]);
    const unreviewed = rowByText(m, sessionId, "Unreviewed.");

    rewrite(m, sessionId, "pending-1", ["Unreviewed, reworded.", "Other."]);

    const after = rows(m, sessionId);
    expect(after).toHaveLength(2);
    expect(after.some((row) => row.id === unreviewed.id)).toBe(false);
    expect(after.every((row) => row.retired_at === null)).toBe(true);
  });

  it("gives each of two identical texts one row and never copies a verdict to the other", () => {
    const m = machine();
    const sessionId = finalize(m, "twins", ["Same.", "Same."]);
    const [, second] = rows(m, sessionId);
    review(m, second!.id, "confirmed");

    rewrite(m, sessionId, "twins-1", ["Same.", "Same.", "New."]);
    const after = rows(m, sessionId);
    // Same words pair k-th with k-th by position, so the reviewed row keeps its place; a verdict only decides which
    // rows go when the list is shorter (below).
    expect(after.map((row) => row.review_status)).toEqual(["pending", "confirmed", "pending"]);
    expect(after[1]!.id).toBe(second!.id);
    expect(after.filter((row) => row.review_status === "confirmed")).toHaveLength(1);

    rewrite(m, sessionId, "twins-2", ["Same."]);
    expect(rows(m, sessionId)).toMatchObject([{ id: second!.id, review_status: "confirmed", retired_at: null }]);
  });

  it.each([
    ["the same text", "Same words."],
    ["the same text after normalisation", "Same  words"],
  ])("keeps the live row over a retired one that carries a verdict, when the list is sent with %s", (_name, sent) => {
    const m = machine();
    const sessionId = finalize(m, "overturned", ["Same words.", "Same words."]);
    const both = rows(m, sessionId);
    const request = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "review" });
    if (request.outcome !== "agent_review_request") throw new Error("Expected a review request.");
    const submitted = m.store.submitAgentReviewVerdicts(
      asRead(m.store, {
        requestId: request.request.id,
        idempotencyKey: "review-submit",
        complete: true,
        verdicts: both.map((row) => ({
          itemKind: "decision" as const,
          itemId: row.id,
          verdict: "confirm" as const,
          reason: "Fictional reason.",
        })),
      }),
    );
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
    rewrite(m, sessionId, "overturned-1", ["Same words."]);
    const [live, retired] = rows(m, sessionId);
    const overturned = overturnAsListed(m.store, m.db, {
      projectRoot: m.root,
      itemKind: "decision",
      itemId: live!.id,
    });
    expect(overturned.outcome).toBe("agent_review_overturned");

    rewrite(m, sessionId, "overturned-2", [sent]);

    // The person took the verdict off the row the field holds; the retired row's verdict does not come back to it.
    const after = rows(m, sessionId);
    expect(after.filter((row) => row.retired_at === null).map((row) => [row.id, row.review_status])).toEqual([
      [live!.id, "pending"],
    ]);
    expect(after.find((row) => row.id === retired!.id)?.retired_at).not.toBeNull();
  });

  it("keeps the live row when only a retired one still has the exact words", () => {
    const m = machine();
    const sessionId = finalize(m, "near", ["Same words", "Same words."]);
    const request = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "review" });
    if (request.outcome !== "agent_review_request") throw new Error("Expected a review request.");
    const submitted = m.store.submitAgentReviewVerdicts(
      asRead(m.store, {
        requestId: request.request.id,
        idempotencyKey: "review-submit",
        complete: true,
        verdicts: rows(m, sessionId).map((row) => ({
          itemKind: "decision" as const,
          itemId: row.id,
          verdict: "confirm" as const,
          reason: "Fictional reason.",
        })),
      }),
    );
    expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
    rewrite(m, sessionId, "near-1", ["Same words."]);
    const live = rows(m, sessionId).find((row) => row.retired_at === null)!;
    const overturned = overturnAsListed(m.store, m.db, {
      projectRoot: m.root,
      itemKind: "decision",
      itemId: live.id,
    });
    expect(overturned.outcome).toBe("agent_review_overturned");

    rewrite(m, sessionId, "near-2", ["Same words"]);

    const after = rows(m, sessionId).filter((row) => row.retired_at === null);
    expect(after.map((row) => [row.id, row.review_status])).toEqual([[live.id, "pending"]]);
  });

  it("never gives a retired row the place of a live row of the same words, over random rewrites", () => {
    const m = machine();
    const words = ["Same words", "Same words.", "Same  words", "Other", "Other."];
    const key = (text: string) => text.replace(/\s+/g, " ").replace(/\.$/, "");
    let state = 7;
    const next = (bound: number) => (state = (state * 48_271) % 2_147_483_647) % bound;
    const list = () => Array.from({ length: 1 + next(4) }, () => words[next(words.length)]!);
    const sessionId = finalize(m, "random", list());
    let revived = 0;
    for (let step = 0; step < 200; step += 1) {
      // Some rows carry a verdict, so a dropped one is retired and not deleted.
      for (const row of rows(m, sessionId)) {
        if (!row.reviewed_at && next(3) === 0) review(m, row.id, "confirmed");
      }
      const before = rows(m, sessionId);
      rewrite(m, sessionId, `random-${step}`, list());
      const live = new Set(rows(m, sessionId).flatMap((row) => (row.retired_at === null ? [row.id] : [])));
      const back = before.filter((row) => row.retired_at !== null && live.has(row.id));
      const lost = before.filter((row) => row.retired_at === null && !live.has(row.id));
      revived += back.length;
      expect([step, back.filter((row) => lost.some((gone) => key(gone.text) === key(row.text)))]).toEqual([step, []]);
    }
    // The walk does bring retired rows back, so the check above is not empty.
    expect(revived).toBeGreaterThan(0);
  });

  it("swaps two reviewed decisions without a position collision", () => {
    const m = machine();
    const sessionId = finalize(m, "swap", ["First.", "Second."]);
    const [first, second] = rows(m, sessionId);
    review(m, first!.id, "confirmed");
    review(m, second!.id, "rejected");

    rewrite(m, sessionId, "swap-1", ["Second.", "First."]);

    expect(rows(m, sessionId).map((row) => [row.id, row.position, row.review_status])).toEqual([
      [second!.id, 0, "rejected"],
      [first!.id, 1, "confirmed"],
    ]);
  });

  it("keeps reviewed decisions when finalize rewrites an open start record", () => {
    const m = machine();
    const sessionId = finalize(m, "start", ["Planned choice.", "Second choice."], "in_progress");
    const planned = rowByText(m, sessionId, "Planned choice.");
    review(m, planned.id, "confirmed");

    expect(finalize(m, "start", ["Final choice.", "Second choice."])).toBe(sessionId);

    const after = rows(m, sessionId);
    expect(after.find((row) => row.id === planned.id)).toMatchObject({
      review_status: "confirmed",
      retired_at: expect.any(String),
    });
    expect(after.filter((row) => row.retired_at === null).map((row) => row.text)).toEqual([
      "Final choice.",
      "Second choice.",
    ]);
  });

  it("leaves retired decisions out of the review counts and lists them on request", () => {
    const m = machine();
    const sessionId = finalize(m, "counts", ["Retire me.", "Keep me."]);
    const retired = rowByText(m, sessionId, "Retire me.");
    m.db
      .prepare("UPDATE session_decisions SET retired_at = ? WHERE id = ?")
      .run("2026-10-02T00:00:00.000Z", retired.id);

    expect(m.store.listSessionDecisions({ projectRoot: m.root })).toMatchObject({
      pendingCount: 1,
      items: [{ text: "Keep me." }],
    });
    expect(m.store.getContext(m.root)).toMatchObject({ pendingRequests: { agentDecisions: 1 } });
    const only = m.store.listSessionDecisions({ projectRoot: m.root, status: "all", retired: "only" });
    expect(only).toMatchObject({ items: [{ id: retired.id, retiredAt: "2026-10-02T00:00:00.000Z" }] });
    const all = m.store.listSessionDecisions({ projectRoot: m.root, status: "all", retired: "include" });
    if (all.outcome !== "session_decisions") throw new Error("Expected a decision list.");
    expect(all.items.map((item) => item.text).sort()).toEqual(["Keep me.", "Retire me."]);
  });
});

describe("decision verdicts across computers", () => {
  function pair(name: string) {
    const a = machine(`${name}-a`);
    const sessionId = finalize(a, name, ["Confirm on A.", "Shared."]);
    const b = machine(`${name}-b`);
    b.store.importProjectData({
      bundle: a.store.exportProjectData({ projectIds: [a.projectId] }),
      remap: [{ from: canonicalizeProjectRoot(a.root), to: canonicalizeProjectRoot(b.root) }],
    });
    return { a, b, sessionId };
  }

  it.each(IMPORT_PATHS)("keeps a confirmation from A when B rewords the summary (%s path)", (path) => {
    const { a, b, sessionId } = pair(`verdict-${path}`);
    const confirmed = rowByText(a, sessionId, "Confirm on A.");
    review(a, confirmed.id, "confirmed");
    rewrite(b, sessionId, "reword-on-b", ["Reworded on B.", "Shared."]);

    const result = importThrough(path, a.store, b.store.exportProjectData(everyProject(b.store)), {
      remap: [{ from: canonicalizeProjectRoot(b.root), to: canonicalizeProjectRoot(a.root) }],
      strategy: "newer-wins",
    });

    expect(Object.values(result.conflicts).reduce((sum, count) => sum + (count ?? 0), 0)).toBe(0);
    const after = rows(a, sessionId);
    expect(after.find((row) => row.id === confirmed.id)).toMatchObject({
      review_status: "confirmed",
      retired_at: expect.any(String),
    });
    expect(after.filter((row) => row.retired_at === null).map((row) => row.text)).toEqual([
      "Reworded on B.",
      "Shared.",
    ]);
  });

  it.each(IMPORT_PATHS)("accepts a file without retired_at and leaves local retired rows alone (%s path)", (path) => {
    const { a, b, sessionId } = pair(`legacy-${path}`);
    const dropped = rowByText(a, sessionId, "Confirm on A.");
    review(a, dropped.id, "rejected");
    rewrite(a, sessionId, "drop-on-a", ["Shared."]);
    const before = rows(a, sessionId);

    const legacy = b.store.exportProjectData(everyProject(b.store));
    legacy.formatVersion = 1;
    for (const row of legacy.tables.session_decisions) delete row.retired_at;
    importThrough(path, a.store, legacy, {
      remap: [{ from: canonicalizeProjectRoot(b.root), to: canonicalizeProjectRoot(a.root) }],
    });

    expect(rows(a, sessionId)).toEqual(before);
  });

  it.each(IMPORT_PATHS)("round-trips retired rows into a fresh database (%s path)", (path) => {
    const a = machine(`round-${path}`);
    const sessionId = finalize(a, `round-${path}`, ["Retired one.", "Live one."]);
    review(a, rowByText(a, sessionId, "Retired one.").id, "confirmed");
    rewrite(a, sessionId, "round-reword", ["Live one."]);
    const fresh = new WorkIntelligenceStore(":memory:");
    stores.push(fresh);

    importThrough(path, fresh, a.store.exportProjectData({ projectIds: [a.projectId] }));

    expect(fresh.exportProjectData(everyProject(fresh)).tables.session_decisions).toEqual(
      a.store.exportProjectData(everyProject(a.store)).tables.session_decisions,
    );
  });
});

describe("the decision verdict definition", () => {
  it("has an in-memory twin that agrees with the SQL form, and a default confirmation is not a verdict", () => {
    const m = machine("verdict-twin");
    const cases = [
      { origin: "agent_autonomous", review_status: "pending", verdict: false },
      { origin: "agent_autonomous", review_status: "confirmed", verdict: true },
      { origin: "agent_autonomous", review_status: "rejected", verdict: true },
      { origin: "user_requested", review_status: "confirmed", verdict: false },
      { origin: "unspecified", review_status: "confirmed", verdict: false },
      { origin: "user_requested", review_status: "confirmed", reviewed_at: "2030-01-01T00:00:00.000Z", verdict: true },
      { origin: "user_requested", review_status: "promoted", knowledge_id: "k-1", verdict: true },
      { origin: "agent_autonomous", review_status: "pending", review_request_id: "r-1", verdict: true },
    ];
    for (const { verdict, ...row } of cases) {
      const full = { reviewed_at: null, knowledge_id: null, review_request_id: null, ...row };
      const stored = m.db
        .prepare(
          `WITH d (id, project_id, origin, review_status, reviewed_at, knowledge_id, review_request_id)
             AS (VALUES ('x', 'p', ?, ?, ?, ?, ?))
           SELECT ${DECISION_VERDICT_SQL("d")} AS verdict FROM d`,
        )
        .get(full.origin, full.review_status, full.reviewed_at, full.knowledge_id, full.review_request_id) as {
        verdict: number;
      };
      expect([row, Boolean(stored.verdict)]).toEqual([row, verdict]);
      expect([row, rowCarriesVerdict(full)]).toEqual([row, verdict]);
    }
  });
});

describe("moving decision rows under the unique index on every row's place", () => {
  const places = (m: Machine, sessionId: string) =>
    rows(m, sessionId).map((row) => [row.text, row.position, row.retired_at !== null] as const);
  const placed = (m: Machine, sessionId: string): PlacedRow[] =>
    rows(m, sessionId).map((row) => ({
      id: row.id,
      position: row.position,
      retiredAt: row.retired_at,
      text: row.text,
    }));

  function write(m: Machine, sessionId: string, list: string[]): void {
    const current = placed(m, sessionId);
    const { place } = membership(list, current, (left, right) => left.position - right.position, {
      retireAt: () => "2026-10-02T00:00:00.000Z",
    });
    applyMembership(m.db, "session_decisions", current, place);
  }

  it("lets a row that leaves the list take the place a listed row is still on", () => {
    const m = machine();
    const sessionId = finalize(m, "shrink", ["D1", "D2"]);
    write(m, sessionId, ["D2"]);
    expect(places(m, sessionId)).toEqual([
      ["D2", 0, false],
      ["D1", 1, true],
    ]);
  });

  it("swaps two rows that both left the list", () => {
    const m = machine();
    const sessionId = finalize(m, "swap", ["K", "D1", "D2"]);
    write(m, sessionId, ["K"]);
    const current = placed(m, sessionId);
    const [kept, first, second] = current;
    applyMembership(
      m.db,
      "session_decisions",
      current,
      new Map([
        [kept!.id, kept!],
        [first!.id, { ...first!, position: second!.position }],
        [second!.id, { ...second!, position: first!.position }],
      ]),
    );
    expect(places(m, sessionId)).toEqual([
      ["K", 0, false],
      ["D2", 1, true],
      ["D1", 2, true],
    ]);
  });

  for (const far of [1_000_000, Number.MAX_SAFE_INTEGER]) {
    it(`rewrites a list beside a retired row recorded at ${far}`, () => {
      const m = machine();
      const sessionId = finalize(m, "far", ["D1", "D2", "D3"]);
      m.db.prepare("UPDATE session_decisions SET reviewed_at = '2026-10-01T00:00:00.000Z'").run();
      rewrite(m, sessionId, "retire", ["D1", "D2"]);
      m.db.prepare("UPDATE session_decisions SET position = ? WHERE text = 'D3'").run(far);
      rewrite(m, sessionId, "again", ["D2"]);
      expect(places(m, sessionId)).toEqual([
        ["D2", 0, false],
        ["D1", 1, true],
        ["D3", 2, true],
      ]);
      m.db.prepare("UPDATE session_decisions SET position = ? WHERE text = 'D3'").run(far);
      write(m, sessionId, ["N", "D2"]);
      expect(places(m, sessionId).map(([text, , retired]) => [text, retired])).toEqual([
        ["D2", false],
        ["D1", true],
        ["D3", true],
      ]);
    });
  }
});
