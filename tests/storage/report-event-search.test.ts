import { rmSync } from "node:fs";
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
import { sequentialIds } from "../helpers/sequential-ids.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const root = makeTemporaryDirectory("work-intelligence-event-search-");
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
  const report = store.getReport({ ...DAY, ...filter });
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

// The answers of the rules before events and changed files were searched: the first eligible event, the first three files.
const FIRST = "10000000-0000-4000-8000-000000000002";
const SECOND = "10000000-0000-4000-8000-000000000008";
const EXPECTED = {
  all: [
    {
      sessionId: FIRST,
      sessionTitle: "Session a",
      projectName: "Apiary",
      kind: "handoff",
      label: "Handoff snapshot",
      detail: "Closing handoff 已保存為 raw snapshot。",
      reference: "captured handoff",
    },
    {
      sessionId: FIRST,
      sessionTitle: "Session a",
      projectName: "Apiary",
      kind: "verification",
      label: "Verification Passed",
      detail: "Checks passed. 未驗證範圍 1 項。",
    },
    {
      sessionId: FIRST,
      sessionTitle: "Session a",
      projectName: "Apiary",
      kind: "changed-files",
      label: "變更的檔案",
      detail: "記錄 5 個檔案變更；不等同 Git commit。",
      reference: "src/one.ts, src/two.ts, src/three.ts",
    },
    {
      sessionId: FIRST,
      sessionTitle: "Session a",
      projectName: "Apiary",
      kind: "event",
      label: "note event",
      detail: "initial setup marker",
      reference: "10000000-0000-4000-8000-000000000004",
    },
    {
      sessionId: SECOND,
      sessionTitle: "Session b",
      projectName: "Apiary",
      kind: "event",
      label: "closing event",
      detail: "closed",
      reference: "10000000-0000-4000-8000-000000000009",
    },
    {
      sessionId: FIRST,
      sessionTitle: "Session a",
      projectName: "Apiary",
      kind: "attached",
      label: "Evidence · test",
      detail: "Run.",
      reference: "artifacts/run.txt",
      evidenceId: "10000000-0000-4000-8000-00000000000b",
    },
  ],
  events: [
    {
      sessionId: FIRST,
      sessionTitle: "Session a",
      projectName: "Apiary",
      kind: "event",
      label: "note event",
      detail: "initial setup marker",
      reference: "10000000-0000-4000-8000-000000000004",
    },
    {
      sessionId: SECOND,
      sessionTitle: "Session b",
      projectName: "Apiary",
      kind: "event",
      label: "closing event",
      detail: "closed",
      reference: "10000000-0000-4000-8000-000000000009",
    },
  ],
  markdown: [
    "- **Handoff snapshot** — Closing handoff 已保存為 raw snapshot。（Session a · captured handoff）",
    "- **Verification Passed** — Checks passed. 未驗證範圍 1 項。（Session a）",
    "- **變更的檔案** — 記錄 5 個檔案變更；不等同 Git commit。（Session a · src/one.ts, src/two.ts, src/three.ts）",
    "- **note event** — initial setup marker（Session a）",
    "- **closing event** — closed（Session b）",
    "- **Evidence · test** — Run.（Session a · artifacts/run.txt）",
  ],
  agent: [
    {
      sessionId: FIRST,
      kind: "handoff",
      label: "Handoff snapshot",
      detail: "Closing handoff 已保存為 raw snapshot。",
      reference: "captured handoff",
    },
    {
      sessionId: FIRST,
      kind: "verification",
      label: "Verification Passed",
      detail: "Checks passed. 未驗證範圍 1 項。",
    },
    {
      sessionId: FIRST,
      kind: "changed-files",
      label: "變更的檔案",
      detail: "記錄 5 個檔案變更；不等同 Git commit。",
      reference: "src/one.ts, src/two.ts, src/three.ts",
    },
    {
      sessionId: FIRST,
      kind: "event",
      label: "note event",
      detail: "initial setup marker",
      reference: "10000000-0000-4000-8000-000000000004",
    },
    {
      sessionId: FIRST,
      kind: "attached",
      label: "Evidence · test",
      detail: "Run.",
      reference: "artifacts/run.txt",
      evidenceId: "10000000-0000-4000-8000-00000000000b",
    },
    {
      sessionId: SECOND,
      kind: "event",
      label: "closing event",
      detail: "closed",
      reference: "10000000-0000-4000-8000-000000000009",
    },
  ],
};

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
    const report = store.getReport({ ...DAY, projectId, evidenceQuery: "CANARY" });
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

  it("keeps every matching event though the Session title or project name holds the query too", () => {
    const { store, root } = setup("Canary apiary");
    record(store, root, "a", HIVE, { title: "Canary rollout" });
    expect(summaries(events(store, { evidenceQuery: "canary" }))).toEqual([
      "canary matrix retry",
      "canary follow-up",
      "canary closed",
    ]);
  });

  it("previews the first event when only the Session title or project name holds the query", () => {
    const { store, root } = setup("Apiary");
    record(store, root, "a", HIVE, { title: "Canary rollout" });
    expect(summaries(events(store, { evidenceQuery: "canary rollout" }))).toEqual(["initial setup marker"]);
    expect(summaries(events(store, { evidenceQuery: "apiary" }))).toEqual(["initial setup marker"]);
  });

  it("searches every changed file name and shows the first three that hold the query", () => {
    const { store, root } = setup();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "files",
      title: "Session files",
      summary: "Tended the hives.",
      completedAt: "2030-01-10T12:00:00.000Z",
      changedFiles: ["src/one.ts", "lib/two.ts", "src/three.ts", "lib/four.ts", "lib/Fifth.ts", "lib/six.ts"],
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    const referencesFor = (evidenceQuery: string) => {
      const report = store.getReport({
        ...DAY,
        evidenceKind: "changed-files",
        evidenceQuery,
      });
      if (report.outcome !== "report") throw new Error(report.outcome);
      return report.evidence.map((item) => item.reference);
    };
    const preview = "src/one.ts, lib/two.ts, src/three.ts";
    expect(referencesFor("fifth")).toEqual(["lib/Fifth.ts"]);
    expect(referencesFor("lib/")).toEqual(["lib/two.ts, lib/four.ts, lib/Fifth.ts"]);
    expect(referencesFor("session files")).toEqual([preview]);
    expect(referencesFor('"two.ts, src/"')).toEqual([preview]);
    expect(referencesFor("lib/ FIFTH")).toEqual(["lib/Fifth.ts"]);
    expect(referencesFor("five six")).toEqual([]);
    expect(referencesFor("fifth six")).toEqual(["lib/Fifth.ts, lib/six.ts"]);
    expect(referencesFor("files six")).toEqual(["lib/six.ts"]);
    expect(referencesFor("seventh")).toEqual([]);
  });

  it("tells the events that hold the words the title lacks, and the first where the title holds them all", () => {
    const { store, root } = setup();
    record(store, root, "hive", HIVE, { title: "Canary walk" });
    expect(summaries(events(store, { evidenceQuery: "walk retry" }))).toEqual(["canary matrix retry"]);
    expect(summaries(events(store, { evidenceQuery: "matrix canary" }))).toEqual(["canary matrix retry"]);
    expect(summaries(events(store, { evidenceQuery: "walk canary" }))).toEqual(["initial setup marker"]);
    expect(summaries(events(store, { evidenceQuery: "walk missing" }))).toEqual([]);
    expect(summaries(events(store, { evidenceQuery: '"' }))).toEqual(["initial setup marker"]);
  });

  it("lists the matching events as exactly what the export holds", () => {
    const { store, root } = setup();
    record(store, root, "a", HIVE, { hour: 12 });
    record(store, root, "b", HIVE, { hour: 13 });
    const filter = { evidenceKind: "event", evidenceQuery: "canary" } as const;
    const listed = store.getReportList("evidence", { ...DAY, ...filter });
    if (listed.outcome !== "report_list") throw new Error(listed.outcome);
    expect(listed.total).toBe(6);
    const paged = listed.items.flatMap(({ evidence }) => evidence);
    const exported = store.exportReport({ ...DAY, ...filter, format: "json" });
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

    const maxCharacters = 24_000;
    const sources = store.getReportSources({
      ...DAY,
      ...filter,
      budget: {
        capacity: maxCharacters,
        frame: (frame) => agentReportFrameLength(frame, maxCharacters, store.sessionSources()),
        weigh: agentSourceWeight,
      },
    });
    if (sources.outcome !== "report_sources") throw new Error(sources.outcome);
    const answer = toAgentReport(sources, maxCharacters, store.sessionSources());
    expect(JSON.stringify(answer).length).toBeLessThanOrEqual(maxCharacters);
    expect(answer.evidence.length).toBeGreaterThan(1);
    expect(answer.projection.budgetOmitted.evidence).toBe(1_000 - answer.evidence.length);
  });
});

describe("a report's source evidence without a query", () => {
  it("is byte for byte what the rules before the event and file search gave", () => {
    const restoreIds = sequentialIds();
    try {
      const { store, root } = setup();
      const finalize = (key: string, hour: number, extra: object) => {
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: key,
          title: `Session ${key}`,
          summary: "Tended the hives.",
          completedAt: `2030-01-10T${hour}:00:00.000Z`,
          ...extra,
        });
        if (result.outcome !== "finalized") throw new Error(result.outcome);
        return result.session.id;
      };
      const at = (second: number) => `2030-01-10T08:00:0${second}.000Z`;
      const first = finalize("a", 13, {
        handoffContent: "# Closing",
        verification: { status: "passed", summary: "Checks passed.", gaps: ["winter"] },
        changedFiles: ["src/one.ts", "src/two.ts", "src/three.ts", "src/four.ts", "src/five.ts"],
        events: [
          { type: "execution", summary: "opened the hive", occurredAt: at(0) },
          { type: "note", summary: "initial setup marker", occurredAt: at(1) },
          { type: "verification", summary: "canary matrix retry", occurredAt: at(2) },
        ],
      });
      finalize("b", 12, { events: [{ type: "closing", summary: "closed", occurredAt: at(3) }] });
      store.attachEvidence({ sessionId: first, kind: "test", reference: "artifacts/run.txt", summary: "Run." });

      const report = (filter: Filter) => {
        const result = store.getReport({ ...DAY, ...filter });
        if (result.outcome !== "report") throw new Error(result.outcome);
        return result;
      };
      const markdown = store.exportReport({ ...DAY, format: "markdown" });
      if (markdown.outcome !== "report_export") throw new Error(markdown.outcome);
      const sources = store.getReportSources({ ...DAY });
      if (sources.outcome !== "report_sources") throw new Error(sources.outcome);
      const answers = {
        all: report({}).evidence,
        events: report({ evidenceKind: "event" }).evidence,
        markdown: markdown.content.split("## 來源證據\n\n")[1]!.split("\n\n")[0]!.split("\n"),
        agent: toAgentReport(sources, 24_000, store.sessionSources()).evidence,
      };
      expect(JSON.stringify(answers, null, 2)).toBe(JSON.stringify(EXPECTED, null, 2));
    } finally {
      restoreIds();
    }
  });
});
