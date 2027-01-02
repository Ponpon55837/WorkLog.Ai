import { describe, expect, it, vi } from "vitest";
import { onCircle } from "../../packages/storage/src/knowledge-forks.js";
import { contradictDirectly } from "../helpers/doubt-knowledge.js";
import { everyReminder } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS, importInputThrough, importThrough } from "../helpers/import-paths.js";
import {
  activeRules,
  carry,
  forkReminders,
  keep,
  machine,
  othersOf,
  record,
  setStatus,
  type Machine,
} from "../helpers/knowledge-machines.js";
import { asRead } from "../helpers/submit-as-read.js";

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

  it("takes each decision for the branches it was about: several do not add up, and a wide one covers fewer", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const asks = () => forkReminders(m).length === 1;
    const [x, y] = [record(m, "X", rule), record(m, "Y", rule)];
    keep(m, rule, [x, y]);
    const z = record(m, "Z", rule);
    setStatus(m, y, "archived");
    expect(asks()).toBe(true);
    keep(m, rule, [x, z]);
    expect(asks()).toBe(false);
    setStatus(m, z, "archived");
    setStatus(m, y, "active");
    expect(asks()).toBe(false);
    setStatus(m, x, "archived");
    setStatus(m, z, "active");
    expect(asks()).toBe(true);
    keep(m, rule, [y, z]);
    // Every two of the three were kept together, the three never were.
    setStatus(m, x, "active");
    expect(asks()).toBe(true);
    const w = record(m, "W", rule);
    keep(m, rule, [x, y, z, w]);
    setStatus(m, z, "archived");
    expect(asks()).toBe(false);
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
    // Back to X, then to the rule that replaced it: the branch has one active rule at a time.
    setStatus(m, both, "archived");
    setStatus(m, x, "active");
    expect(othersOf(m, y)).toEqual([x]);
    setStatus(m, both, "active");
    expect(othersOf(m, y)).toEqual([both]);
    setStatus(m, y, "archived");
    expect([othersOf(m, both), forkReminders(m)]).toEqual([undefined, []]);
  });

  it("keeps its answer and its decision when the Session of a rule is voided, restored or deleted for good", () => {
    const m = machine();
    const finalized = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: "pruning",
      title: "Prune the orchard",
      summary: "Pruned the orchard.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
    const sessionId = finalized.session.id;
    const [rule, decided] = [record(m, "Old rule"), record(m, "Another old rule")];
    const x = record(m, "X", rule, { sessionId });
    const y = record(m, "Y", rule);
    keep(m, decided, [record(m, "V", decided, { sessionId }), record(m, "W", decided)]);
    const answers = () => [othersOf(m, x), othersOf(m, y), forkReminders(m).map(({ sourceId }) => sourceId)];
    const before = answers();
    expect(before).toEqual([[y], [x], [rule]]);
    m.store.setSessionVoid({ sessionId, voided: true, reason: "Wrong orchard" });
    expect(answers()).toEqual(before);
    m.store.setSessionVoid({ sessionId, voided: false });
    expect(answers()).toEqual(before);
    m.store.setSessionVoid({ sessionId, voided: true, reason: "Wrong orchard" });
    m.store.deleteSession(sessionId);
    expect(m.store.getSessionDetail(sessionId)).toBeUndefined();
    expect(answers()).toEqual(before);
    m.store.deleteProject(m.projectId, "orchard");
    expect(forkReminders(m)).toEqual([]);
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

  it("says so where a finalize, a review or the pending list names one of the rules, and nowhere without a fork", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
    const tick = () => vi.setSystemTime(Date.now() + 60_000);
    const m = machine();
    buildProjections(m.store);
    const rule = record(m, "Old rule", undefined, { appliesTo: ["src/orchard/prune.ts"] });
    const work = (key: string, startedAt: string) => {
      tick();
      const result = m.store.finalizeSession(
        {
          projectRoot: m.root,
          idempotencyKey: key,
          title: "Prune the orchard",
          summary: "Pruned the orchard.",
          changedFiles: ["src/orchard/prune.ts"],
          verification: { status: "passed" },
          startedAt,
        },
        { agentClient: "orchard-agent" },
      );
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      return result;
    };
    // The Agent replaces the item it was asked about, which makes the first branch.
    work("doubt", new Date().toISOString());
    const asked = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: "review" });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    tick();
    const verdict = m.store.submitAgentReviewVerdicts(
      asRead(m.store, {
        requestId: asked.request.id,
        idempotencyKey: "verdict",
        verdicts: [
          {
            itemKind: "knowledge",
            itemId: rule,
            verdict: "supersede",
            reason: "The orchard moved.",
            knowledge: { title: "Prune in winter", body: "Prune in winter." },
          },
        ],
      }),
    );
    if (verdict.outcome !== "agent_review_verdicts_submitted") throw new Error(verdict.outcome);
    const x = verdict.results[0]!.knowledgeId!;
    tick();
    const z = record(m, "Water at dawn");
    let y: string | undefined;
    let saves = 0;
    const said = () => {
      tick();
      const startedAt = new Date().toISOString();
      m.store.recordAgentRead({
        tool: "work_get_context",
        agentClient: "orchard-agent",
        projectId: m.projectId,
        result: {
          items: [z, y].flatMap((id) =>
            id ? [{ id, projectId: m.projectId, kind: "decision", title: id, body: id }] : [],
          ),
        },
        now: startedAt,
      });
      const saved = work(`save-${(saves += 1)}`, startedAt);
      const reviewed = m.store.listAgentReviewedKnowledge({ projectRoot: m.root });
      if (reviewed.outcome !== "agent_reviewed_knowledge") throw new Error(reviewed.outcome);
      const pending = everyReminder(m.store, { kind: "knowledge" });
      const request = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: `review-${saves}` });
      if (request.outcome !== "agent_review_request") throw new Error(request.outcome);
      const context = m.store.getAgentReviewContext({ requestId: request.request.id });
      if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
      m.store.cancelAgentReviewRequest(request.request.id);
      return {
        review: saved.knowledgeToReview?.map(({ id, forked }) => [id, forked]),
        unreported: saved.unreportedKnowledge?.items.map(({ id, forked }) => [id, forked]).sort(),
        successor: reviewed.items.map(({ successor }) => [successor?.id, successor?.forked]),
        pending: pending.filter(({ reason }) => reason !== "forked").map(({ sourceId, forked }) => [sourceId, forked]),
        asked: context.items.map(({ id, forked }) => [id, forked]),
      };
    };
    expect(said()).toEqual({
      review: [[x, undefined]],
      unreported: [[z, undefined]],
      successor: [[x, undefined]],
      pending: [[x, undefined]],
      asked: [[x, undefined]],
    });
    m.store.updateKnowledge({ projectRoot: m.root, knowledgeId: x, confirm: true }, "user");
    tick();
    y = record(m, "Prune in summer", rule);
    expect(said()).toEqual({
      review: [[x, true]],
      unreported: [
        [y, true],
        [z, undefined],
      ].sort(),
      successor: [[x, true]],
      pending: [[x, true]],
      asked: [[x, true]],
    });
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
    for (const id of ["out-a", "out-b"]) insert.run(id, m.projectId, id, "active", "ring-b");
    db.exec("UPDATE knowledge SET supersedes_id = 'ring-b' WHERE id = 'ring-a'");
    db.exec("COMMIT");
    expect(othersOf(m, "other")).toEqual([`line-${LINE - 1}`]);
    expect(othersOf(m, `line-${LINE - 1}`)).toEqual(["other"]);
    // The two links of the circle do not count: ring-a keeps the one branch ring-c, ring-b the two outside it.
    for (const id of ["ring-a", "ring-b", "ring-c"]) expect(othersOf(m, id)).toBeUndefined();
    expect(othersOf(m, "out-a")).toEqual(["out-b"]);
    expect(othersOf(m, "out-b")).toEqual(["out-a"]);
    expect(forkReminders(m).map((item) => item.sourceId)).toEqual(expect.arrayContaining([first, "ring-b"]));
    expect(forkReminders(m)).toHaveLength(2);
  });

  it("finds the items on a circle, not those that lead to one, in whatever order they come", () => {
    const replaced: Record<string, string> = {
      a: "b",
      b: "c",
      c: "a",
      self: "self",
      far: "near",
      near: "a",
      last: "first",
    };
    const ids = [...Object.keys(replaced), "first"];
    for (const order of [ids, [...ids].reverse()])
      expect([...onCircle(order, (id) => replaced[id])].sort()).toEqual(["a", "b", "c", "self"]);
    expect(onCircle([], () => undefined).size).toBe(0);
  });

  it.each(IMPORT_PATHS)(
    "says before an import what it will ask, and never asks again what was decided (%s)",
    (path) => {
      const [a, b] = [machine(), machine()];
      const rule = record(a, "Old rule");
      carry(a, b, path);
      const x = record(a, "X", rule);
      const y = record(b, "Y", rule);
      const file = b.store.exportProjectData({ projectIds: [b.projectId] });
      const preview = (strategy: "merge" | "newer-wins") =>
        a.store.previewProjectDataImport(
          importInputThrough(path, file, { strategy, remap: [{ from: b.root, to: a.root }] }),
        );
      // Both hold the replaced rule alike: only the fork is told of.
      for (const strategy of ["merge", "newer-wins"] as const)
        expect(preview(strategy)).toMatchObject({
          knowledgeForks: 1,
          additions: { knowledge: 1 },
          conflicts: { knowledge: 0 },
        });
      expect(forkReminders(a)).toEqual([]);

      expect(carry(b, a, path)).toMatchObject({ knowledgeForks: 1 });
      expect(activeRules(a)).toEqual(expect.arrayContaining([x, y].map((id) => [id, "active"])));
      expect(carry(b, a, path).knowledgeForks).toBeUndefined();
      expect(keep(a, rule, [x, y])).toMatchObject({ duplicate: false });
      expect(carry(a, b, path).knowledgeForks).toBeUndefined();
      expect([forkReminders(a), forkReminders(b), othersOf(b, x)]).toEqual([[], [], undefined]);
      const x2 = record(b, "X, second version", x);
      expect(carry(b, a, path).knowledgeForks).toBeUndefined();
      const z = record(b, "Z", rule);
      expect(carry(b, a, path)).toMatchObject({ knowledgeForks: 1 });
      expect(forkReminders(a)).toMatchObject([{ count: 3, target: { knowledgeIds: [x2, y, z].sort() } }]);
    },
  );

  it("tells of the fork beside the question about a replaced rule that both computers edited", () => {
    const [a, b] = [machine(), machine()];
    const rule = record(a, "Old rule");
    carry(a, b);
    for (const [on, title] of [[a, "On A"] as const, [b, "On B"] as const]) {
      on.store.updateKnowledge({ projectRoot: on.root, knowledgeId: rule, title }, "agent");
      record(on, `${title}, replaced`, rule);
    }
    const { asked, knowledgeForks } = carry(b, a);
    expect(asked).toMatchObject([{ table: "knowledge", id: rule, origin: "both_changed" }]);
    expect(knowledgeForks).toBe(1);
  });

  it.each(["{}", '{"keptSuccessorIds":null}', '{"keptSuccessorIds":7}'])(
    "asks when a file's decision names no branch (%s)",
    (after) => {
      const [a, b] = [machine(), machine()];
      const rule = record(a, "Old rule");
      keep(a, rule, [record(a, "X", rule), record(a, "Y", rule)]);
      const file = a.store.exportProjectData({ projectIds: [a.projectId] });
      const decision = file.tables.knowledge_audit.find((row) => String(row.after_json).includes("keptSuccessorIds"));
      decision!.after_json = after;
      expect(importThrough("bundle", b.store, file, { remap: [{ from: a.root, to: b.root }] }).knowledgeForks).toBe(1);
      expect(forkReminders(b)).toHaveLength(1);
    },
  );

  it("imports a line of 12,000 replacements written newest first", () => {
    const [a, b] = [machine(), machine()];
    const rule = record(a, "Old rule");
    const file = a.store.exportProjectData({ projectIds: [a.projectId] });
    const LINE = 12_000;
    const [row] = file.tables.knowledge;
    file.tables.knowledge = Array.from({ length: LINE }, (_, at) => ({
      ...row!,
      id: `line-${at}`,
      idempotency_key: `line-${at}`,
      status: at === 0 ? "active" : "archived",
      supersedes_id: at === LINE - 1 ? rule : `line-${at + 1}`,
    }));
    file.tables.knowledge.push(
      { ...row!, id: rule },
      { ...row!, id: "other", idempotency_key: "o", supersedes_id: rule },
    );
    const result = importThrough("bundle", b.store, file, { remap: [{ from: a.root, to: b.root }] });
    expect(result).toMatchObject({ additions: { knowledge: LINE + 2 }, knowledgeForks: 1 });
    expect(othersOf(b, "line-0")).toEqual(["other"]);
  });

  it("counts for an import only the forks it adds a rule to, after what it archives", () => {
    const [a, b] = [machine(), machine()];
    const rule = record(a, "Old rule");
    const x = record(a, "X", rule);
    carry(a, b);
    record(a, "Y", rule);
    record(a, "X, second version", x);
    expect(forkReminders(a)).toHaveLength(1);
    record(b, "Unrelated, second version", record(b, "Unrelated"));
    const unrelated = carry(b, a);
    expect([unrelated.additions.knowledge, unrelated.knowledgeForks]).toEqual([2, undefined]);
    // B corrects X, knowing that A replaced it: a rule taken from the file, and no other branch.
    carry(a, b);
    b.store.updateKnowledge({ projectRoot: b.root, knowledgeId: x, title: "X, corrected" }, "agent");
    const touched = carry(b, a);
    expect([touched.updates.knowledge, touched.knowledgeForks]).toEqual([1, undefined]);
    expect(activeRules(a)).not.toContainEqual([x, "active"]);
  });

  it.each(IMPORT_PATHS)(
    "leaves the whole group as it is, reports and history too, until a person answers opposite decisions (%s)",
    (path) => {
      const [a, b] = [machine(), machine()];
      const first = record(a, "First rule");
      const rule = record(a, "Old rule", first);
      const [x, y] = [record(a, "X", rule), record(a, "Y", rule)];
      carry(a, b, path);
      setStatus(a, x, "archived");
      setStatus(b, y, "archived");
      contradictDirectly(b.store, b.store.databaseHandle, b.root, x);
      const group = [first, rule, x, y].sort();
      const stored = (m: Machine) =>
        ["knowledge WHERE id", "knowledge_audit WHERE knowledge_id", "knowledge_feedback WHERE knowledge_id"].map(
          (from) =>
            m.store.databaseHandle
              .prepare(`SELECT * FROM ${from} IN (SELECT value FROM json_each(?)) ORDER BY id`)
              .all(JSON.stringify(group)),
        );
      const before = stored(a);
      for (const _again of [1, 2]) {
        const { conflictDetails } = carry(b, a, path);
        const told = conflictDetails.filter(({ table }) => table === "knowledge").map(({ id }) => id);
        expect(told.sort()).toEqual(group);
        expect(stored(a)).toEqual(before);
      }
      setStatus(b, y, "active");
      carry(b, a, path);
      expect(activeRules(a)).toContainEqual([y, "active"]);
      expect(stored(a)[2]).toHaveLength(1);
    },
  );

  const LOST: Array<[string, string, string]> = [
    ["what it kept", "after_json", "{"],
    ["what it kept", "after_json", '{"keptSuccessorIds":7}'],
    ["which field it is of", "changed_fields_json", "{"],
  ];
  it.each(IMPORT_PATHS.flatMap((path) => LOST.map((lost) => [...lost, path] as const)))(
    "asks before a branch goes that a decision kept, where nobody can read %s (%s %s, %s)",
    (_what, column, text, path) => {
      for (const decides of ["here", "there"] as const) {
        const [a, b] = [machine(), machine()];
        const rule = record(a, "Old rule");
        const [x, y, z] = [record(a, "X", rule), record(a, "Y", rule), record(a, "Z", rule)];
        carry(a, b, path);
        const [keeps, drops] = decides === "here" ? [a, b] : [b, a];
        keep(keeps, rule, [x, y, z]);
        const { changes } = keeps.store.databaseHandle
          .prepare(`UPDATE knowledge_audit SET ${column} = ? WHERE changed_fields_json LIKE '%keptSuccessorIds%'`)
          .run(text);
        expect(changes).toBe(1);
        vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
        setStatus(drops, x, "archived");
        const { conflictDetails } = carry(b, a, path);
        vi.useRealTimers();
        const told = conflictDetails.filter(({ table }) => table === "knowledge").map(({ id }) => id);
        expect(told.sort()).toEqual([rule, x, y, z].sort());
        expect(activeRules(a).some(([id]) => id === x)).toBe(decides === "here");
      }
    },
  );
});
