import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { asRead } from "../helpers/submit-as-read.js";

const TEXT = "Prune.",
  AUTO = "agent_autonomous",
  USER = "user_requested";
const stores: any[] = [],
  dirs: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const open = (): any => {
  const s = new WorkIntelligenceStore(":memory:");
  stores.push(s);
  return s;
};
const all = (s: any): any => s.exportProjectData({ type: "all" });
function machine() {
  const root = mkdtempSync(join(tmpdir(), "wi-import-state-"));
  dirs.push(root);
  const store = open(),
    id = store.addProject("O", root).id;
  store.updateProject(id, { status: "tracked" });
  return { store, root, id };
}
const list = (s: any, root: string, status: string) => s.listSessionDecisions({ projectRoot: root, status }).items;
const finalize = (s: any, root: string, key: string) =>
  s.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: key,
    summary: "s",
    completedAt: "2026-10-01T09:00:00.000Z",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: TEXT, origin: AUTO }],
      verification: [],
      nextSteps: [],
    },
  }).session.id;
function agentConfirms(s: any, root: string) {
  const requestId = s.requestAgentReview({ projectRoot: root, idempotencyKey: "r" }).request.id;
  const itemId = list(s, root, "all")[0].id;
  s.submitAgentReviewVerdicts(
    asRead(s, {
      requestId,
      idempotencyKey: "v",
      verdicts: [{ itemKind: "decision", itemId, verdict: "confirm", reason: "F" }],
    }),
  );
  return { requestId, itemId };
}
/** Agent verdict, then overturned: the decision is unjudged and its time only ranks versions. */
function overturned() {
  const m = machine(),
    sessionId = finalize(m.store, m.root, "f");
  const { requestId, itemId } = agentConfirms(m.store, m.root);
  m.store.overturnAgentReview({ projectRoot: m.root, itemKind: "decision", itemId, expectedRequestId: requestId });
  const correct = (s: any, key: string, origin: string) =>
    s.updateSessionWorkSummary({
      sessionId,
      idempotencyKey: key,
      mode: "patch",
      workSummary: { decisions: [{ text: TEXT, origin }] },
    });
  const seen = (s: any) => {
    const d = list(s, m.root, "all")[0];
    return { origin: d.origin, status: d.reviewStatus, by: d.reviewedBy, pending: list(s, m.root, "pending").length };
  };
  return { ...m, correct, seen };
}

describe.each(IMPORT_PATHS)("%s", (path) => {
  it("restoring a copy into an empty database makes no verdict", () => {
    const x = overturned();
    x.correct(x.store, "to-user", USER);
    const y = open();
    importThrough(path, y, all(x.store));
    y.updateProject(x.id, { status: "tracked" });
    const copy = x.seen(y);
    x.correct(y, "back", AUTO);
    expect({ copy, back: x.seen(y) }).toMatchObject({
      copy: { by: undefined },
      back: { status: "pending", pending: 1 },
    });
  });

  it("an older file does not undo the correction", () => {
    const x = overturned(),
      old = all(x.store);
    x.correct(x.store, "to-user", USER);
    importThrough(path, x.store, old, { strategy: "newer-wins" });
    expect(x.seen(x.store).origin).toBe(USER);
  });

  it("a summary's scope is the scope of the request stored here", () => {
    const { store, id: projectId } = machine();
    const publish = (date: string) => {
      const requestId = store.createReportSynthesisRequest({ period: "day", date, timeZone: "UTC", projectId }).request
        .id;
      store.saveReportSummary({
        requestId,
        title: "t",
        executiveSummary: "e",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds: [],
        generatedByAgent: "x",
        promptVersion: "v",
      });
      return requestId;
    };
    const a = publish("2026-01-02"),
      b = publish("2026-02-03"),
      file = all(store);
    const only = (id: string) => {
      const c = structuredClone(file);
      c.tables.report_synthesis_requests = c.tables.report_synthesis_requests.filter((r: any) => r.id === id);
      c.tables.report_summaries = c.tables.report_summaries.filter((r: any) => r.request_id === id);
      return c;
    };
    const forged = only(b);
    forged.tables.report_synthesis_requests[0].id = forged.tables.report_summaries[0].request_id = a;
    const target = open();
    importThrough(path, target, only(a));
    let refused = false;
    try {
      importThrough(path, target, forged);
    } catch {
      refused = true;
    }
    let restores = true;
    try {
      importThrough(path, open(), all(target));
    } catch {
      restores = false;
    }
    expect({ refused, restores }).toEqual({ refused: true, restores: true });
  });

  it("a review item names a decision of its own project", () => {
    const a = machine(),
      root = mkdtempSync(join(tmpdir(), "wi-import-state-"));
    dirs.push(root);
    const b = a.store.addProject("B", root);
    a.store.updateProject(b.id, { status: "tracked" });
    finalize(a.store, a.root, "a");
    finalize(a.store, root, "b");
    agentConfirms(a.store, a.root);
    const file = all(a.store),
      other = file.tables.session_decisions.find((d: any) => d.project_id === b.id);
    Object.assign(file.tables.agent_review_request_items[0], {
      item_id: other.id,
      source_session_id: other.session_id,
    });
    const target = open();
    try {
      importThrough(path, target, file);
    } catch {
      /* refused */
    }
    expect(
      target.db
        .prepare(
          `SELECT count(*) AS n FROM agent_review_request_items i JOIN session_decisions d ON d.id = i.item_id
      WHERE i.project_id <> d.project_id`,
        )
        .get().n,
    ).toBe(0);
  });
});
