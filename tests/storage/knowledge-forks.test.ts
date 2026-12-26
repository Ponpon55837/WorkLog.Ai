import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";

interface Machine {
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
}

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];
let sequence = 0;

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A computer of its own: its database and its checkout of the project. */
function machine(): Machine {
  const directory = mkdtempSync(join(tmpdir(), "wi-forks-"));
  directories.push(directory);
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "worklog.db"));
  stores.push(store);
  const project = store.addProject("orchard", canonicalizeProjectRoot(root));
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, projectId: project.id };
}

function record(
  m: Machine,
  title: string,
  supersedesId?: string,
  extra: { appliesTo?: string[]; sessionId?: string } = {},
): string {
  const result = m.store.recordKnowledge({
    projectRoot: m.root,
    idempotencyKey: `rule-${(sequence += 1)}`,
    kind: "decision",
    title,
    body: `${title}: pruning in winter`,
    ...(supersedesId ? { supersedesId } : {}),
    ...extra,
  });
  if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  return result.knowledge.id;
}

function setStatus(m: Machine, knowledgeId: string, status: "active" | "archived"): void {
  const result = m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, status });
  if (result.outcome !== "knowledge_updated") throw new Error(JSON.stringify(result));
}

function carry(from: Machine, to: Machine, path: ImportPath = "bundle") {
  return importThrough(path, to.store, from.store.exportProjectData({ type: "project", projectId: from.projectId }), {
    strategy: "newer-wins",
    remap: [{ from: from.root, to: to.root }],
  });
}

function forkReminders(m: Machine) {
  const result = m.store.getAttention({ kind: "knowledge" });
  if (result.outcome !== "attention") throw new Error(result.outcome);
  return result.items.filter((item) => item.reason === "forked");
}

function activeRules(m: Machine) {
  const result = m.store.searchKnowledge({ projectRoot: m.root });
  if (result.outcome !== "knowledge") throw new Error(result.outcome);
  return result.items.map((item) => [item.id, item.status]);
}

/** The rules the reader of `id` is told of. */
function othersOf(m: Machine, id: string): string[] | undefined {
  const result = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId: id });
  if (result.outcome !== "knowledge_history") throw new Error(result.outcome);
  return result.knowledge.forkedWith?.ids;
}

const keep = (m: Machine, knowledgeId: string, ruleIds: string[]) =>
  m.store.keepKnowledgeFork({ projectRoot: m.root, knowledgeId, ruleIds });

describe("two replacements of one Knowledge item", () => {
  it.each(IMPORT_PATHS)("shows both computers the same fork after both imports (%s)", (path) => {
    const [a, b] = [machine(), machine()];
    const rule = record(a, "Old rule");
    carry(a, b, path);
    const x = record(a, "Prune in winter", rule);
    const y = record(b, "Prune in summer", rule);
    carry(a, b, path);
    carry(b, a, path);
    for (const m of [a, b]) {
      expect(activeRules(m)).toEqual(
        expect.arrayContaining([
          [x, "active"],
          [y, "active"],
        ]),
      );
      expect(othersOf(m, rule)).toBeUndefined();
      expect(othersOf(m, x)).toEqual([y]);
      expect(othersOf(m, y)).toEqual([x]);
      expect(forkReminders(m)).toMatchObject([{ sourceId: rule, count: 2, target: { knowledgeIds: [x, y].sort() } }]);
    }
  });

  it("shows a fork made on one computer", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    expect(othersOf(m, x)).toBeUndefined();
    expect(forkReminders(m)).toEqual([]);
    const y = record(m, "Y", rule);
    expect(othersOf(m, x)).toEqual([y]);
    expect(forkReminders(m)).toHaveLength(1);
  });

  it("keeps asking when one of the replacements is replaced again", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const x2 = record(m, "X, second version", x);
    expect(othersOf(m, x2)).toEqual([y]);
    expect(othersOf(m, y)).toEqual([x2]);
    expect(forkReminders(m)).toMatchObject([{ sourceId: rule, count: 2 }]);
  });

  it("tells of every undecided fork above an item, the nearest first", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const [first, second] = [record(m, "X, one way", x), record(m, "X, another way", x)];
    expect(othersOf(m, first)).toEqual([second, y]);
    expect(othersOf(m, second)).toEqual([first, y]);
    expect(othersOf(m, y)).toEqual([first, second].sort());
  });

  it("marks the item for every reader an Agent or the app has, and adds nothing without a fork", () => {
    const m = machine();
    const session = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: "pruning",
      title: "Prune the orchard",
      summary: "Pruned the orchard.",
      changedFiles: ["src/orchard/prune.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: ["Pruned the orchard"],
        scope: [],
        decisions: [{ text: "Prune in winter", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    if (session.outcome !== "finalized") throw new Error(session.outcome);
    const rule = record(m, "Old rule");
    const about = { sessionId: session.session.id, appliesTo: ["src/orchard/**"] };
    const x = record(m, "Prune in winter", rule, about);
    const requested = m.store.requestKnowledgeCandidates(m.root);
    if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
    const scope = { projectRoot: m.root };
    const readers: Record<string, () => unknown> = {
      history: () => m.store.getKnowledgeHistory({ ...scope, knowledgeId: x }),
      list: () => m.store.searchKnowledge(scope),
      "Agent's list": () => m.store.searchKnowledgeForAgent({ ...scope, limit: 20 }),
      "compact list": () => m.store.searchKnowledgeCompactForAgent({ ...scope, limit: 20 }),
      "compact search": () => m.store.searchKnowledgeCompactForAgent({ ...scope, query: "winter", limit: 20 }),
      recall: () => m.store.recall({ ...scope, q: "prune winter" }),
      context: () => m.store.getContext(m.root),
      "file history": () => m.store.getFileHistory({ ...scope, paths: ["src/orchard/prune.ts"] }),
      graph: () => m.store.getGraph(scope),
      "graph path": () =>
        m.store.getGraphPath({ ...scope, from: `knowledge:${x}`, to: `session:${session.session.id}` }),
      "Session detail": () => m.store.getSessionDetail(session.session.id),
      "candidate titles": () => m.store.getKnowledgeCandidateContext({ requestId: requested.request.id }),
    };
    const sayFork = () => {
      buildProjections(m.store);
      return Object.keys(readers).filter((name) => JSON.stringify(readers[name]!()).includes('"fork'));
    };
    expect(sayFork()).toEqual([]);
    const y = record(m, "Prune in summer", rule);
    expect(sayFork()).toEqual(Object.keys(readers));
    const submitted = m.store.submitKnowledgeCandidates({
      requestId: requested.request.id,
      candidates: [
        {
          sourceSessionId: session.session.id,
          kind: "decision",
          title: "Prune in winter",
          body: "Prune in winter: pruning in winter",
          rationale: "Said in the Session.",
        },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
    expect(submitted.candidates[0]?.overlaps?.find(({ id }) => id === x)).toMatchObject({ forked: true });
    const review = m.store.requestAgentReview({ ...scope, idempotencyKey: "review" });
    if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
    const context = m.store.getAgentReviewContext({ requestId: review.request.id });
    expect(context).toMatchObject({
      existingKnowledge: { forked: { decision: expect.arrayContaining(["Prune in winter"]) } },
    });
    setStatus(m, y, "archived");
    expect(sayFork()).toEqual([]);
    setStatus(m, y, "active");
    expect(sayFork()).toEqual(Object.keys(readers).filter((name) => name !== "candidate titles"));
  });

  it("takes a decision only on the active rules as they are, and shows a hidden reminder again when they change", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const [seen] = forkReminders(m);
    m.store.updateAttentionPreference({
      projectId: seen!.projectId!,
      kind: "knowledge",
      sourceId: seen!.sourceId,
      sourceRevision: seen!.sourceRevision,
      expectedRevision: 0,
      action: "hide",
    });
    expect(forkReminders(m)).toEqual([]);
    const x2 = record(m, "X, second version", x);
    const audits = () => m.store.databaseHandle.prepare("SELECT COUNT(*) AS n FROM knowledge_audit").get();
    const before = audits();
    expect(keep(m, rule, [x, y])).toEqual({
      outcome: "rejected",
      reason: "fork_changed",
      knowledgeId: rule,
      ruleIds: [x2, y].sort(),
    });
    expect(audits()).toEqual(before);
    const [again] = forkReminders(m);
    expect(again?.sourceRevision).not.toBe(seen!.sourceRevision);
    expect(again?.target.knowledgeIds).toEqual([x2, y].sort());
  });

  it("keeps a decision made on a later version through the version after it", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const x2 = record(m, "X, second version", x);
    expect(keep(m, rule, [x2, y])).toMatchObject({ outcome: "knowledge_fork_kept" });
    const x3 = record(m, "X, third version", x2);
    expect([othersOf(m, x3), othersOf(m, y), forkReminders(m)]).toEqual([undefined, undefined, []]);
  });

  it("asks no more once every rule is kept, not after a new version either, and asks again about a new branch", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    const fork = () => m.store.getKnowledgeFork({ projectRoot: m.root, knowledgeId: rule });
    expect(fork()).toMatchObject({ outcome: "knowledge_fork", open: true, ruleIds: [x, y].sort() });
    for (const wrong of [[x], [x, y, rule], [x, "no-such-rule"]]) {
      expect(keep(m, rule, wrong)).toMatchObject({ outcome: "rejected", ruleIds: [x, y].sort() });
    }
    expect(keep(m, rule, [y, x])).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: false });
    const written = m.store.databaseHandle.prepare("SELECT data_revision FROM change_revisions").get();
    expect(keep(m, rule, [x, y])).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: true });
    expect(m.store.databaseHandle.prepare("SELECT data_revision FROM change_revisions").get()).toEqual(written);
    expect(fork()).toMatchObject({ open: false, rules: [{ status: "active" }, { status: "active" }] });
    expect([othersOf(m, x), othersOf(m, y), forkReminders(m)]).toEqual([undefined, undefined, []]);
    const x2 = record(m, "X, second version", x);
    expect([othersOf(m, x2), forkReminders(m)]).toEqual([undefined, []]);
    const z = record(m, "Z", rule);
    expect(othersOf(m, z)).toEqual(expect.arrayContaining([x2, y]));
    expect(forkReminders(m)).toMatchObject([{ sourceId: rule, count: 3 }]);
  });

  it("answers from the state of this moment after each way to settle or reopen a fork", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const x = record(m, "X", rule);
    const y = record(m, "Y", rule);
    setStatus(m, x, "archived");
    expect([othersOf(m, y), forkReminders(m)]).toEqual([undefined, []]);
    expect(keep(m, rule, [y])).toMatchObject({ outcome: "rejected", ruleIds: [y] });
    setStatus(m, x, "active");
    expect(othersOf(m, y)).toEqual([x]);
    // One new rule for both: it replaces one of them and the other is archived.
    const both = record(m, "Both", x);
    expect(othersOf(m, both)).toEqual([y]);
    setStatus(m, y, "archived");
    expect([othersOf(m, both), forkReminders(m)]).toEqual([undefined, []]);
  });

  it("takes no decision for a project that is not tracked, or about an item of another one", () => {
    const [m, other] = [machine(), machine()];
    const rule = record(m, "Old rule");
    const ids = [record(m, "X", rule), record(m, "Y", rule)];
    expect(keep(other, rule, ids)).toMatchObject({ outcome: "not_found" });
    m.store.updateProject(m.projectId, { status: "paused" });
    expect(keep(m, rule, ids)).toMatchObject({ outcome: "skipped" });
    m.store.updateProject(m.projectId, { status: "tracked" });
    expect(forkReminders(m)).toHaveLength(1);
  });

  it("answers for a line of 20,000 replacements and for items that replaced one another in a circle", () => {
    const m = machine();
    const db = m.store.databaseHandle;
    const first = record(m, "Old rule");
    const insert = db.prepare(
      `INSERT INTO knowledge (id, project_id, idempotency_key, kind, title, body, tags_json, references_json, status,
         created_at, updated_at, supersedes_id)
       VALUES (?, ?, ?, 'decision', 'Rule', 'Body', '[]', '[]', ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`,
    );
    const LINE = 20_000;
    db.exec("BEGIN");
    for (let at = 0; at < LINE; at += 1) {
      const status = at === LINE - 1 ? "active" : "archived";
      insert.run(`line-${at}`, m.projectId, `line-${at}`, status, at === 0 ? first : `line-${at - 1}`);
    }
    insert.run("other", m.projectId, "other", "active", first);
    insert.run("ring-a", m.projectId, "ring-a", "active", null);
    insert.run("ring-b", m.projectId, "ring-b", "active", "ring-a");
    insert.run("ring-c", m.projectId, "ring-c", "active", "ring-a");
    db.exec("UPDATE knowledge SET supersedes_id = 'ring-b' WHERE id = 'ring-a'");
    db.exec("COMMIT");
    expect(othersOf(m, "other")).toEqual([`line-${LINE - 1}`]);
    expect(othersOf(m, `line-${LINE - 1}`)).toEqual(["other"]);
    expect(othersOf(m, "ring-c")).toEqual(["ring-b"]);
    expect(forkReminders(m).map((item) => item.sourceId)).toEqual(expect.arrayContaining([first, "ring-a"]));
  });
});
