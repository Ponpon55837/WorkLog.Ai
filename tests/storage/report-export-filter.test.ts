import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ReportEvidenceKind } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const WEEK = { period: "week", date: "2030-01-10" } as const;
type Filter = { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string };

const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-export-filter-"));
  roots.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, root };
}

function record(store: WorkIntelligenceStore, root: string, name: string, events: string[] = []): void {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: name,
    title: `Demo ${name}`,
    summary: "Fictional.",
    completedAt: "2030-01-10T12:00:00.000Z",
    changedFiles: [`src/${name}.ts`],
    verification: { status: "passed" },
    events: events.map((summary, index) => ({
      type: "note",
      summary,
      occurredAt: `2030-01-10T11:00:0${index}.000Z`,
    })),
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
}

function download(
  store: WorkIntelligenceStore,
  format: "markdown" | "json",
  filter: Filter = {},
  language: "zh-TW" | "en-US" = "zh-TW",
) {
  const result = store.exportReport({ ...WEEK, language, format, ...filter });
  if (result.outcome !== "report_export") throw new Error(result.outcome);
  return result;
}

const sourceSection = (content: string) =>
  content.slice(content.search(/^## (?:來源證據|Source evidence)$/m), content.indexOf("\n---\n"));

describe("a report download says when its source evidence is filtered", () => {
  it("adds nothing without a filter", () => {
    const { store, root } = setup();
    record(store, root, "alpha");
    record(store, root, "beta");

    const markdown = download(store, "markdown");
    expect(markdown.report.evidence).toHaveLength(4);
    expect(sourceSection(markdown.content)).not.toContain("篩選");
    expect(JSON.parse(download(store, "json").content)).not.toHaveProperty("evidenceFilter");
    expect(download(store, "markdown", { evidenceQuery: "  " }).content).toBe(markdown.content);
  });

  it.each<[string, Filter, number, string, string]>([
    ["keyword", { evidenceQuery: "alpha" }, 2, "已依關鍵字篩選，列出 2 筆。", "Filtered by keyword: 2 items listed."],
    ["kind", { evidenceKind: "verification" }, 2, "已依類型篩選，列出 2 筆。", "Filtered by kind: 2 items listed."],
    [
      "both",
      { evidenceKind: "verification", evidenceQuery: "alpha" },
      1,
      "已依關鍵字與類型篩選，列出 1 筆。",
      "Filtered by keyword and kind: 1 item listed.",
    ],
  ])("marks a %s filter in both files and leaves the period as it was", (_name, filter, listed, zh, en) => {
    const { store, root } = setup();
    record(store, root, "alpha");
    record(store, root, "beta");
    const whole = download(store, "markdown");

    const markdown = download(store, "markdown", filter);
    expect(sourceSection(markdown.content).split("\n").slice(0, 3)).toEqual(["## 來源證據", "", zh]);
    expect(sourceSection(download(store, "markdown", filter, "en-US").content)).toContain(en);
    const json = JSON.parse(download(store, "json", filter).content);
    expect(json.evidenceFilter).toEqual({
      ...(filter.evidenceKind ? { kind: filter.evidenceKind } : {}),
      ...(filter.evidenceQuery ? { query: filter.evidenceQuery } : {}),
    });
    expect(json.evidence).toHaveLength(listed);
    expect(markdown.filename).toBe(whole.filename);
    expect(markdown.report.range).toEqual(whole.report.range);
    expect(markdown.report.totals).toEqual(whole.report.totals);
  });

  it("names only the listed count, since a filtered list can be longer than the unfiltered one", () => {
    const { store, root } = setup();
    record(store, root, "alpha", ["hive one", "hive two", "hive three"]);
    const filter: Filter = { evidenceKind: "event", evidenceQuery: "hive" };

    expect(download(store, "markdown", { evidenceKind: "event" }).report.evidence).toHaveLength(1);
    expect(sourceSection(download(store, "markdown", filter).content)).toContain("列出 3 筆。");
  });
});
