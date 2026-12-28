// The other tables with an idempotency key: two rows under one key, today and with a taken key yielding (#659).
import { describe, expect, it } from "vitest";
import type { ProjectDataTable } from "../../packages/core/src/index.js";
import {
  arriving,
  bringIn,
  exportOf,
  firstComputer,
  KEY,
  nextComputer,
  type Computer,
} from "../helpers/two-computers.js";

const PAGE = { slug: "hive-inspections", title: "Hive inspections", question: "How are hives inspected?" };
const ARCHITECTURE = JSON.stringify({ version: 1, nodes: [{ id: "hive", label: "Hive" }], edges: [] });

/** Makes one row under KEY on a computer; `text` differs between the two. */
type Write = (on: Computer, text: string) => void;

const finishedReport: Write = (on, text) => {
  const made = on.f.store.createReportSynthesisRequest({
    period: "day",
    date: "2026-01-02",
    projectId: on.id,
    idempotencyKey: KEY,
  });
  if (made.outcome !== "report_synthesis_request") throw new Error(made.outcome);
  const saved = on.f.store.saveReportSummary({
    requestId: made.request.id,
    title: text,
    executiveSummary: "A fictional period.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [],
    generatedByAgent: "codex",
    promptVersion: "report-synthesis-v2",
  });
  expect(saved.outcome).toBe("report_summary_saved");
};

const cancelledBackfill: Write = (on, text) => {
  const bare = { projectRoot: on.root, idempotencyKey: `bare-${text}`, title: text, summary: `Needs fields ${text}.` };
  on.f.store.finalizeSession(bare);
  const made = on.f.store.createMetadataBackfillRequest({ projectId: on.id, idempotencyKey: KEY });
  if (made.outcome !== "metadata_backfill_request") throw new Error(made.outcome);
  on.f.store.cancelMetadataBackfillRequest(made.request.id);
};

const pageVersion: Write = (on, text) => {
  const read = on.f.store.getKnowledgePageContext({ projectRoot: on.root, slug: PAGE.slug });
  if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
  const saved = on.f.store.saveKnowledgePage({
    projectRoot: on.root,
    slug: PAGE.slug,
    idempotencyKey: KEY,
    reviewToken: read.reviewToken,
    sections: [{ heading: "Frames", content: `Check ${text}.`, sourceSessionIds: [] }],
  });
  expect(saved.outcome).toBe("knowledge_page_saved");
};

const WRITES: Partial<Record<ProjectDataTable, Write>> = {
  knowledge: (on, text) => {
    const made = on.f.store.recordKnowledge({
      projectRoot: on.root,
      idempotencyKey: KEY,
      kind: "gotcha",
      title: `Rule ${text}`,
      body: `Body ${text}.`,
    });
    expect(made.outcome).toBe("knowledge_recorded");
  },
  session_summary_updates: (on, text) => {
    const made = on.f.store.updateSessionSummary({ sessionId: on.shared, idempotencyKey: KEY, summary: text });
    expect(made.outcome).toBe("summary_updated");
  },
  session_work_summary_updates: (on, text) => {
    const workSummary = { outcomes: [text] };
    const made = on.f.store.updateSessionWorkSummary({
      sessionId: on.shared,
      idempotencyKey: KEY,
      mode: "patch",
      workSummary,
    });
    expect(made.outcome).toBe("work_summary_updated");
  },
  report_synthesis_requests: finishedReport,
  metadata_backfill_requests: cancelledBackfill,
  knowledge_page_versions: pageVersion,
  session_diagrams: (on, text) => {
    const content = { kind: "architecture", formatVersion: 1, title: text, source: ARCHITECTURE } as const;
    const made = on.f.store.attachDiagram({ sessionId: on.shared, idempotencyKey: KEY, ...content });
    expect(made.outcome).toBe("diagram_attached");
  },
};

/** Both rows made, B's file brought to A: how many rows A has, and the conflicts of the preview. */
function broughtTogether(table: ProjectDataTable, yields: boolean) {
  const a = firstComputer();
  if (table === "knowledge_page_versions") a.f.store.requestKnowledgePageUpdate({ projectRoot: a.root, ...PAGE });
  const b = nextComputer(a);
  WRITES[table]!(a, "one");
  WRITES[table]!(b, "two");
  const bundle = exportOf(b);
  const preview = bringIn(a, yields ? arriving(a.f.db, bundle, "yield") : bundle);
  return {
    rows: Number(a.f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n),
    conflicts: preview.conflictGroups.map((group) => `${group.table}×${group.count} ${group.category}`).sort(),
  };
}

describe("two rows under one key", () => {
  it.each<[ProjectDataTable, string[]]>([
    ["knowledge", ["knowledge_audit×1 dependency", "knowledge×1 unique"]],
    ["session_summary_updates", ["session_summary_updates×1 unique"]],
    ["session_work_summary_updates", ["session_work_summary_updates×1 unique"]],
    ["report_synthesis_requests", ["report_summaries×1 dependency", "report_synthesis_requests×1 unique"]],
    ["metadata_backfill_requests", ["metadata_backfill_requests×1 unique"]],
    ["knowledge_page_versions", ["knowledge_page_versions×1 unique"]],
    ["session_diagrams", ["session_diagrams×1 unique"]],
  ])("%s: today one is left out, and none is when a taken key yields", (table, conflicts) => {
    expect(broughtTogether(table, false)).toEqual({ rows: 1, conflicts });
    expect(broughtTogether(table, true)).toEqual({ rows: 2, conflicts: [] });
  });
});
