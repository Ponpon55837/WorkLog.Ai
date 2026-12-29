import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import {
  emptyReportPresentation,
  type ReportPresentation,
  type ReportSummary,
  type ReportSummaryBlock,
} from "../../packages/core/src/index.js";
import { readReportWorks } from "../../packages/storage/src/report-works-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

export type FixtureStatus = "passed" | "partial" | "failed" | "in_progress" | "not_run";

interface AddOptions {
  project?: number;
  items?: string[];
  continues?: string;
  /** What a `partial` record did not check. */
  gaps?: string[];
  files?: string[];
}

export const summaryOf = (
  highlights: ReportSummaryBlock[],
  sourceSessionIds: string[],
  changes: Partial<ReportSummary> = {},
): ReportSummary => ({
  id: "report-1",
  requestId: "request-1",
  period: "week",
  range: { from: "2026-09-07", to: "2026-09-13" },
  timeZone: "UTC",
  title: "Week",
  executiveSummary: "Fictional.",
  themes: [],
  highlights,
  verification: [],
  comparison: [],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds,
  generatedByAgent: "fixture",
  promptVersion: "report-synthesis-v5",
  createdAt: "2026-09-14T00:00:00.000Z",
  isCurrent: true,
  ...changes,
});

export const presentationOf = (changes: Partial<ReportPresentation> = {}): ReportPresentation => ({
  outcome: "report_presentation",
  summaryId: "report-1",
  revision: 0,
  state: emptyReportPresentation(),
  history: { items: [], completeness: { state: "complete", omitted: 0, unreadable: 0 } } as never,
  sources: [],
  ...changes,
});

/** How many records an exported report says came after it: the lines it lists and the number it adds. */
export function laterListed(markdown: string): number {
  const section = markdown.split("**報告之後才發生的**")[1]?.split("---")[0] ?? "";
  const listed = section.split("\n").filter((line) => line.startsWith("- ") && !line.startsWith("- 另有 "));
  return listed.length + Number(section.match(/另有 (\d+) 項/)?.[1] ?? 0);
}

/** A week of synthetic records in two tracked projects, with a report request over 7–13 September 2026 (UTC). */
export function reportWorksWorld() {
  const store = new WorkIntelligenceStore(":memory:");
  const db = (store as unknown as { db: DatabaseSync }).db;
  const roots = [0, 1].map(() => mkdtempSync(join(tmpdir(), "wi-works-")));
  const projects = roots.map((root, index) => {
    const project = store.addProject(`Fictional ${index}`, root);
    store.updateProject(project.id, { status: "tracked" });
    return project;
  });
  let count = 0;

  const link = (sessionId: string, relatedSessionId: string, linked = true) =>
    expect(store.linkSessions({ sessionId, relatedSessionId, relation: "continues", linked }).outcome).toBe(
      "session_link_updated",
    );

  const add = (title: string, day: number, status: FixtureStatus, options: AddOptions = {}): string => {
    const result = store.finalizeSession({
      projectRoot: roots[options.project ?? 0]!,
      idempotencyKey: `works-${(count += 1)}`,
      title,
      summary: "Fictional.",
      completedAt: `2026-09-${String(day).padStart(2, "0")}T03:00:00.000Z`,
      changedFiles: options.files ?? ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"],
      git: { branch: "works-branch" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: options.items ?? [] },
      verification: status === "partial" ? { status: "passed", gaps: options.gaps ?? ["Phone not tried"] } : { status },
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    if (options.continues) link(result.session.id, options.continues);
    return result.session.id;
  };

  const ask = (project?: number) => {
    const created = store.createReportSynthesisRequest({
      period: "custom",
      from: "2026-09-07",
      to: "2026-09-13",
      timeZone: "UTC",
      ...(project === undefined ? {} : { projectId: projects[project]!.id }),
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(JSON.stringify(created));
    store.getReportSynthesisContext({ requestId: created.request.id });
    return created.request;
  };

  const blocks = (...sources: string[][]): ReportSummaryBlock[] =>
    sources.map((sourceSessionIds, index) => ({ title: `Work ${index}`, detail: "Fictional.", sourceSessionIds }));

  /** The works of blocks over the request's sources, read as the presentation reads them. */
  const read = (request: ReturnType<typeof ask>, sources: string[][], meter?: number) => {
    const row = db.prepare("SELECT read_revision FROM report_synthesis_requests WHERE id = ?").get(request.id) as {
      read_revision: number | null;
    };
    return readReportWorks(
      db,
      { projectId: request.projectId, highlights: blocks(...sources) },
      { sourceSessionIds: request.sourceSessionIds, readRevision: row.read_revision },
      meter,
    );
  };

  const close = () => {
    store.close();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  };

  return { store, db, projects, add, link, ask, blocks, read, close };
}
