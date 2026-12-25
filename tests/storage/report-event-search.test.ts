import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ReportEvidence, ReportEvidenceKind } from "../../packages/core/src/index.js";
import {
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
} from "../../packages/storage/src/report-agent-view.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

// Storage tests run with TZ=UTC.
const DAY = { language: "zh-TW", period: "day", date: "2030-01-10" } as const;
type Filter = { evidenceQuery?: string; evidenceKind?: ReportEvidenceKind };
type EventSeed = { type: "note" | "verification" | "closing" | "execution"; summary: string };

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(projectName = "Apiary") {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-event-search-"));
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const add = (name: string, folder: string) => {
    const project = store.addProject(name, folder);
    store.updateProject(project.id, { status: "tracked" });
    return project.id;
  };
  const projectId = add(projectName, root);
  return { store, root, projectId, add };
}

function record(
  store: WorkIntelligenceStore,
  root: string,
  key: string,
  events: EventSeed[],
  extra: { title?: string; hour?: number } = {},
) {
  const hour = String(extra.hour ?? 12).padStart(2, "0");
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: extra.title ?? `Session ${key}`,
    summary: "Tended the hives.",
    completedAt: `2030-01-10T${hour}:00:00.000Z`,
    events: events.map((event, index) => ({
      ...event,
      occurredAt: new Date(Date.UTC(2030, 0, 10, 8, 0, index)).toISOString(),
    })),
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

function events(store: WorkIntelligenceStore, filter: Filter = {}): ReportEvidence[] {
  const report = store.getReport({ ...DAY, ...filter, includeAllEvidence: true });
  if (report.outcome !== "report") throw new Error(report.outcome);
  return report.evidence.filter((item) => item.kind === "event");
}

const summaries = (items: ReportEvidence[]) => items.map((item) => item.detail);

const HIVE: EventSeed[] = [
  { type: "note", summary: "initial setup marker" },
  { type: "verification", summary: "canary matrix retry" },
  { type: "note", summary: "canary follow-up" },
  { type: "closing", summary: "canary closed" },
];

describe("a report's search of a Session's events", () => {
  it("finds a later event of the same Session by its own words, with its id and type", () => {
    const { store, root } = setup();
    const sessionId = record(store, root, "a", HIVE.slice(0, 2));
    const stored = store.getSessionDetail(sessionId)!.events;
    const idOf = (summary: string) => stored.find((event) => event.summary === summary)!.id;
    expect(events(store, { evidenceQuery: "setup marker" })).toEqual([
      expect.objectContaining({ sessionId, label: "note event", reference: idOf("initial setup marker") }),
    ]);
    expect(events(store, { evidenceQuery: "matrix retry" })).toEqual([
      expect.objectContaining({ sessionId, label: "verification event", reference: idOf("canary matrix retry") }),
    ]);
  });

  it("keeps every match in reading order, none without a match, and none of another project", () => {
    const { store, root, projectId, add } = setup();
    record(store, root, "a", [...HIVE, { type: "execution", summary: "canary execution" }]);
    add("Orchard", join(root, "orchard"));
    record(store, join(root, "orchard"), "b", [{ type: "note", summary: "canary elsewhere" }]);
    const report = store.getReport({ ...DAY, projectId, evidenceQuery: "CANARY", includeAllEvidence: true });
    if (report.outcome !== "report") throw new Error(report.outcome);
    expect(summaries(report.evidence)).toEqual(["canary matrix retry", "canary follow-up", "canary closed"]);
    expect(events(store, { evidenceQuery: "no such words" })).toEqual([]);
  });

  it("previews only the first eligible event without a query", () => {
    const { store, root } = setup();
    record(store, root, "a", [{ type: "execution", summary: "not eligible" }, ...HIVE]);
    expect(summaries(events(store))).toEqual(["initial setup marker"]);
    expect(summaries(events(store, { evidenceKind: "event", evidenceQuery: "   " }))).toEqual(["initial setup marker"]);
  });

  it("previews only the first event when the Session title or project name holds the query", () => {
    const { store, root } = setup("Apiary");
    record(store, root, "a", HIVE, { title: "Canary rollout" });
    expect(summaries(events(store, { evidenceQuery: "canary rollout" }))).toEqual(["initial setup marker"]);
    expect(summaries(events(store, { evidenceQuery: "canary" }))).toEqual(["initial setup marker"]);
    expect(summaries(events(store, { evidenceQuery: "apiary" }))).toEqual(["initial setup marker"]);
  });

  it("pages the matching events into exactly what the export holds", () => {
    const { store, root } = setup();
    record(store, root, "a", HIVE, { hour: 12 });
    record(store, root, "b", HIVE, { hour: 13 });
    const filter = { evidenceKind: "event", evidenceQuery: "canary" } as const;
    const paged: ReportEvidence[] = [];
    for (let page = 1; page <= 3; page++) {
      const report = store.getReport({ ...DAY, ...filter, evidencePage: page, evidencePageSize: 2 });
      if (report.outcome !== "report") throw new Error(report.outcome);
      expect(report.evidencePageInfo).toMatchObject({ total: 6, totalPages: 3 });
      paged.push(...report.evidence);
    }
    const exported = store.exportReport({ ...DAY, ...filter, format: "json", evidencePage: 2, evidencePageSize: 2 });
    if (exported.outcome !== "report_export") throw new Error(exported.outcome);
    expect(paged).toEqual(JSON.parse(exported.content).evidence);
    expect(paged).toHaveLength(6);
  });

  it("bounds the answers of a Session with very many matching events and says there are more", () => {
    const { store, root } = setup();
    record(
      store,
      root,
      "a",
      Array.from({ length: 1_000 }, (_, index) => ({ type: "note" as const, summary: `canary ${index}` })),
    );
    const filter = { evidenceKind: "event", evidenceQuery: "canary" } as const;

    const web = store.getReport({ ...DAY, ...filter, evidencePageSize: 0 });
    if (web.outcome !== "report") throw new Error(web.outcome);
    expect(web.evidence).toHaveLength(100);
    expect(web.evidencePageInfo).toMatchObject({ total: 1_000, totalPages: 10, truncated: true });

    const maxCharacters = 24_000;
    const sources = store.getReportSources({
      ...DAY,
      ...filter,
      budget: {
        capacity: maxCharacters,
        frame: (frame) => agentReportFrameLength(frame.report, maxCharacters),
        weigh: agentSourceWeight,
      },
    });
    if (sources.outcome !== "report_sources") throw new Error(sources.outcome);
    const answer = toAgentReport(sources, maxCharacters);
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(maxCharacters);
    expect(answer.evidence.length).toBeGreaterThan(1);
    expect(answer.projection.budgetOmitted.evidence).toBe(1_000 - answer.evidence.length);
  });
});
