import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

/** A day with finished work (one Session over the changed-file limit) and a start record, and a day with nothing. */
function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2031-03-10T09:00:00.000Z"));
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const projects = ["Fictional orchard", "Fictional apiary"].map((name) => {
    const root = mkdtempSync(join(tmpdir(), "wi-report-language-"));
    directories.push(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, root };
  });
  function finalize(root: string, key: string, files: number, status: "passed" | "in_progress"): void {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: `Fictional ${key} summary.`,
      changedFiles: Array.from({ length: files }, (_, index) => `src/${key}-${index}.ts`),
      events: [{ type: "note", summary: `note of ${key}` }],
      verification: { status },
    });
    if (result.outcome !== "finalized") throw new Error("Expected tracked fixture");
  }
  finalize(projects[0]!.root, "small", 2, "passed");
  finalize(projects[1]!.root, "wide", 21, "passed");
  finalize(projects[0]!.root, "start", 0, "in_progress");
  return { store, projectId: projects[0]!.id };
}

function summary(store: WorkIntelligenceStore, language: "zh-TW" | "en-US", date: string, projectId?: string): string {
  const report = store.getReport({ language, period: "day", date, ...(projectId ? { projectId } : {}) });
  if (report.outcome !== "report") throw new Error("Expected report");
  return report.periodSummary;
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("periodSummary in each language", () => {
  it("reads in 繁體中文 byte for byte as before", () => {
    const { store, projectId } = setup();
    expect(summary(store, "zh-TW", "2031-03-10")).toBe(
      "2031-03-10 至 2031-03-10，2 個記錄中專案完成 2 個 Session，留下 4 個事件與 2 筆檔案變更 metadata（另有 1 個 Session 列出超過 20 個檔案，未計入）。另有 1 筆進行中的工作記錄，未計入完成。",
    );
    expect(summary(store, "zh-TW", "2031-03-10", projectId)).toBe(
      "2031-03-10 至 2031-03-10，專案「Fictional orchard」完成 1 個 Session，留下 2 個事件與 2 筆檔案變更 metadata。另有 1 筆進行中的工作記錄，未計入完成。",
    );
    expect(summary(store, "zh-TW", "2031-03-09")).toBe("2031-03-09 至 2031-03-09 沒有可彙整的完成工作。");
  });

  it("reads in English without a Chinese character", () => {
    const { store, projectId } = setup();
    const all = [
      summary(store, "en-US", "2031-03-10"),
      summary(store, "en-US", "2031-03-10", projectId),
      summary(store, "en-US", "2031-03-09"),
    ];
    expect(all).toEqual([
      "From 2031-03-10 to 2031-03-10, 2 tracked projects completed 2 Sessions, leaving 4 events and 2 file change metadata records (1 more Session lists over 20 files and is not counted). 1 more work record is in progress and not counted as completed.",
      'From 2031-03-10 to 2031-03-10, project "Fictional orchard" completed 1 Session, leaving 2 events and 2 file change metadata records. 1 more work record is in progress and not counted as completed.',
      "There is no completed work to summarize from 2031-03-09 to 2031-03-09.",
    ]);
    for (const text of all) expect(text).not.toMatch(/\p{Script=Han}/u);
  });
});
