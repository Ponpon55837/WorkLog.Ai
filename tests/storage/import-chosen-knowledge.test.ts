// Which Knowledge a decision or a candidate became is a person's or an Agent's choice (#659): it travels, and two
// computers that chose differently are asked. What only empties the column is no choice.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataImportStrategy } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { reviewAsEarlier } from "../helpers/earlier-review.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function machine(projectId?: string) {
  const directory = makeTemporaryDirectory("wi-chosen-");
  const root = join(directory, "root");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  undo.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  projectId ??= store.addProject("Fictional", root).id;
  return { store, db: store.databaseHandle, root, projectId };
}
type Machine = ReturnType<typeof machine>;

function finalized(m: Machine): string {
  m.store.updateProject(m.projectId, { status: "tracked" });
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: "one",
    title: "Valve",
    summary: "A fictional summary.",
    workSummary: {
      outcomes: ["The valve holds."],
      scope: ["src"],
      decisions: [{ text: "Keep it dry.", origin: "agent_autonomous" }],
      verification: ["Checked."],
      nextSteps: [],
    },
    changedFiles: ["src/valve.ts"],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

function recorded(m: Machine, sessionId: string, key: string): string {
  const result = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: key,
      sessionId,
      kind: "decision",
      title: `Title ${key}`,
      body: `Body ${key}.`,
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

const fileOf = (from: Machine) => from.store.exportProjectData({ projectIds: [from.projectId] });
const optionsOf = (to: Machine, from: Machine) => ({
  remap: [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }],
});

function bring(to: Machine, from: Machine, path: ImportPath, strategy: ProjectDataImportStrategy = "newer-wins") {
  const input = importInputThrough(path, fileOf(from), { ...optionsOf(to, from), strategy });
  const result = importChoosing(to.store, input);
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

const listed = ({ conflictDetails, asked }: ReturnType<typeof importChoosing>) => [
  ...conflictDetails.map(({ table, category }) => `${table} ${category}`),
  ...asked.map(({ table, origin }) => `${table} ${origin}`),
];

const decision = (m: Machine) =>
  m.db.prepare("SELECT id, review_status AS status, knowledge_id AS knowledge, vv FROM session_decisions").get() as {
    id: string;
    status: string;
    knowledge: string | null;
    vv: string;
  };

/** Promoted with the item it became, else as the status says. */
function review(m: Machine, reviewStatus: "rejected" | "confirmed" | "promoted", knowledgeId = ""): void {
  const given = { decisionId: decision(m).id, projectRoot: m.root };
  const result = reviewAsEarlier(
    m,
    reviewStatus === "promoted" ? { ...given, reviewStatus, knowledgeId } : { ...given, reviewStatus },
  );
  expect(result).toMatchObject({ outcome: "session_decision_reviewed", duplicate: false });
}

describe.each(IMPORT_PATHS)("the Knowledge a decision became (%s)", (path) => {
  /** Both computers hold the decision as the first of three Knowledge items. */
  function pair() {
    const a = machine();
    const sessionId = finalized(a);
    const [one, two, three] = ["k1", "k2", "k3"].map((key) => recorded(a, sessionId, key)) as [string, string, string];
    review(a, "promoted", one);
    const b = machine(a.projectId);
    bring(b, a, path);
    expect(decision(b)).toEqual(decision(a));
    return { a, b, one, two, three };
  }

  it("follows a decision pointed at another item, and changes nothing the second time", () => {
    const { a, b, two } = pair();
    review(a, "promoted", two);
    expect(listed(bring(b, a, path, "merge"))).toEqual(["session_decisions newer_content"]);
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    expect(decision(b)).toEqual(decision(a));
    expect(bring(b, a, path).changed).toBe(false);
    expect(bring(a, b, path).changed).toBe(false);
  });

  it("asks where both computers pointed it elsewhere, and keeps what is here", () => {
    const { a, b, two, three } = pair();
    review(a, "promoted", two);
    review(b, "promoted", three);
    for (const [to, from, here] of [[b, a, three] as const, [a, b, two] as const]) {
      const result = bring(to, from, path);
      expect(listed(result)).toEqual(["session_decisions both_changed"]);
      expect(result.changed).toBe(false);
      expect(decision(to).knowledge).toBe(here);
    }
  });

  it("does not let a rejection made elsewhere pass over the item chosen here", () => {
    const { a, b, two } = pair();
    review(b, "promoted", two);
    review(a, "rejected");
    expect(listed(bring(b, a, path))).toEqual(["session_decisions both_changed"]);
    expect(decision(b)).toMatchObject({ status: "promoted", knowledge: two });
  });

  it("does not write over an item chosen after the preview", () => {
    const { a, b, two } = pair();
    review(a, "rejected");
    const bundle = fileOf(a);
    const options = { ...optionsOf(b, a), strategy: "newer-wins" } as const;
    const { planDigest } = b.store.previewProjectDataImport(importInputThrough(path, bundle, options));
    review(b, "promoted", two);
    const input = importInputThrough(path, bundle, { ...options, expectedPlanDigest: planDigest });
    expect(() => b.store.importProjectData(input)).toThrow(expect.objectContaining({ code: "import_plan_changed" }));
    expect(decision(b)).toMatchObject({ status: "promoted", knowledge: two });
  });

  it.each([
    ["confirmed as it is", "confirmed", (m: Machine) => review(m, "confirmed")],
    [
      "put back to be confirmed",
      "pending",
      // As taking back an Agent's review writes it (`undoItemVerdict`).
      (m: Machine) =>
        m.db.exec(`UPDATE session_decisions SET review_status = 'pending', knowledge_id = NULL, reviewed_by = NULL,
          review_reason = NULL, review_request_id = NULL`),
    ],
  ])("follows a decision %s, by its status", (_label, status, takeBack) => {
    const { a, b } = pair();
    takeBack(a);
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    expect(decision(b)).toEqual(decision(a));
    expect(decision(b)).toMatchObject({ status, knowledge: null });
  });

  it("fills an item that one of two alike copies lacks, and counts nothing for it", () => {
    const { a, b, one } = pair();
    const before = decision(b).vv;
    b.db.exec("UPDATE session_decisions SET knowledge_id = NULL");
    expect(decision(b).vv).toBe(before);
    expect(bring(a, b, path).changed).toBe(false);
    expect(decision(a).knowledge).toBe(one);
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    expect(decision(b)).toMatchObject({ knowledge: one, vv: before });
    expect(bring(b, a, path).changed).toBe(false);
  });

  it("is not counted by a merge that leaves out the item one of two alike copies lacks", () => {
    const { a, b, one, two } = pair();
    review(a, "promoted", two);
    review(a, "promoted", one);
    b.db.exec("UPDATE session_decisions SET knowledge_id = NULL");
    const before = decision(b);
    expect(bring(b, a, path, "merge").changed).toBe(false);
    expect(decision(b)).toEqual(before);
    bring(b, a, path);
    expect(decision(b)).toEqual(decision(a));
  });
});

describe.each(IMPORT_PATHS)("the item only the copy here has (%s)", (path) => {
  it.each(["newer-wins", "merge"] as const)("keeps no count of the file's from being taken, by %s", (strategy) => {
    const a = machine();
    const item = recorded(a, finalized(a), "k1");
    review(a, "promoted", item);
    const b = machine(a.projectId);
    bring(b, a, path);
    // A newer copy's empty column is taken by newer-wins, so there both computers changed the row.
    for (const m of strategy === "merge" ? [b] : [a, b]) {
      review(m, "rejected");
      review(m, "promoted", item);
    }
    b.db.exec("UPDATE session_decisions SET knowledge_id = NULL");
    bring(a, b, path, strategy);
    expect(decision(a).knowledge).toBe(item);
    review(a, "rejected");
    expect(listed(bring(b, a, path))).toEqual([]);
    expect(decision(b)).toEqual(decision(a));
  });
});

describe.each(IMPORT_PATHS)("the Knowledge a candidate became (%s)", (path) => {
  /** A candidate nobody has decided, on both computers. */
  function pair() {
    const a = machine();
    const sessionId = finalized(a);
    const requested = a.store.requestKnowledgeCandidates(a.root);
    if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
    const candidate = { kind: "gotcha", title: "Valve order", body: "Dry first.", rationale: "It failed." } as const;
    const submitted = a.store.submitKnowledgeCandidates({
      requestId: requested.request.id,
      candidates: [{ ...candidate, sourceSessionId: sessionId }],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
    const candidateId = submitted.candidates[0]!.id;
    const b = machine(a.projectId);
    bring(b, a, path);
    const accept = (m: Machine) => {
      const result = m.store.decideKnowledgeCandidate({ candidateId, decision: "accept" });
      if (result.outcome !== "knowledge_candidate_decided") throw new Error(result.outcome);
      return result.knowledge!.id;
    };
    return { a, b, accept };
  }

  it("is not counted by a merge that leaves out the item one of two alike copies lacks", () => {
    const { a, b, accept } = pair();
    const read = (m: Machine) => m.db.prepare("SELECT status, knowledge_id, vv FROM knowledge_candidates").get()!;
    const { vv } = read(b);
    accept(a);
    bring(b, a, path);
    b.db.exec("UPDATE knowledge_candidates SET knowledge_id = NULL");
    b.db.prepare("UPDATE knowledge_candidates SET vv = ?").run(vv!);
    const before = read(b);
    expect(before).toEqual({ status: "accepted", knowledge_id: null, vv });
    expect(bring(b, a, path, "merge").changed).toBe(false);
    expect(read(b)).toEqual(before);
    bring(b, a, path);
    expect(read(b)).toEqual(read(a));
  });

  it("is asked about where both computers accepted the candidate as another item", () => {
    const { a, b, accept } = pair();
    const accepted = [a, b].map(accept);
    const chosen = (m: Machine) => m.db.prepare("SELECT knowledge_id AS id FROM knowledge_candidates").get()!.id;
    for (const round of [1, 2, 3]) {
      for (const [index, to, from] of [[1, b, a] as const, [0, a, b] as const]) {
        const result = bring(to, from, path);
        expect(listed(result), `round ${round}`).toContain("knowledge_candidates both_changed");
        expect(chosen(to)).toBe(accepted[index]);
      }
    }
  });
});
