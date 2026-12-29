import { describe, expect, it } from "vitest";
import type { ProjectDataImportPreview, ProjectDataTable } from "@work-intelligence/core";
import {
  deletedAlone,
  hasDeletedRows,
  importBreakdown,
  onlyDeletedStaysOut,
  recordedTotal,
  totalCount,
} from "../../../apps/web/src/utils/project-data-import.js";

function preview(overrides: Partial<ProjectDataImportPreview>): ProjectDataImportPreview {
  return {
    outcome: "project_data_import_preview",
    planDigest: "0".repeat(64),
    strategy: "newer-wins",
    additions: {},
    skipped: {},
    conflicts: {},
    updates: {},
    keptLocal: {},
    renumbered: {},
    replacedLocal: {},
    writesData: false,
    selectedProjects: [],
    remappedPaths: [],
    autoRemaps: [],
    conflictDetails: [],
    conflictDetailsTruncated: false,
    conflictGroups: [],
    ...overrides,
  };
}

describe("project data import summary", () => {
  it("totals counts across every record type", () => {
    expect(totalCount({ sessions: 3, work_events: 4, outstanding_items: 2 })).toBe(9);
    expect(totalCount({})).toBe(0);
  });

  it("breaks counts down by record type in table order and skips empty types", () => {
    const rows = importBreakdown(
      preview({
        additions: { work_events: 28, sessions: 3 },
        skipped: { sessions: 5, knowledge_pages: 1 },
        keptLocal: { outstanding_items: 2 },
      }),
    );
    expect(rows).toEqual([
      { table: "sessions", counts: { additions: 3, skipped: 5 } },
      { table: "work_events", counts: { additions: 28 } },
      { table: "knowledge_pages", counts: { skipped: 1 } },
      { table: "outstanding_items", counts: { keptLocal: 2 } },
    ]);
    expect(rows.reduce((sum, row) => sum + (row.counts.additions ?? 0), 0)).toBe(31);
  });
});

describe("rows deleted on this computer", () => {
  const group = (
    category: "deleted" | "dependency" | "unique",
    count: number,
    table: ProjectDataTable = "sessions",
  ) => ({ category, table, reason: "r", count, sampleIds: [] });
  const project = (deletedHere?: true) => ({
    id: "p",
    name: "Hive",
    sourceRootPath: "/work/hive",
    rootPath: "/work/hive",
    resolution: "existing" as const,
    ...(deletedHere ? { deletedHere } : {}),
  });

  it("are the only reason nothing imports beside the rows that depend on them", () => {
    expect(onlyDeletedStaysOut(preview({ conflictGroups: [group("deleted", 2), group("dependency", 5)] }))).toBe(true);
  });

  it("are not the only reason with another conflict kind, with nothing deleted, or when the import writes data", () => {
    expect(onlyDeletedStaysOut(preview({ conflictGroups: [group("deleted", 2), group("unique", 1)] }))).toBe(false);
    expect(onlyDeletedStaysOut(preview({ conflictGroups: [group("dependency", 1)] }))).toBe(false);
    expect(onlyDeletedStaysOut(preview({ writesData: true, conflictGroups: [group("deleted", 1)] }))).toBe(false);
    expect(onlyDeletedStaysOut(preview({}))).toBe(false);
  });

  it("are told from the other conflicts", () => {
    expect(hasDeletedRows(preview({ conflictGroups: [group("unique", 1), group("deleted", 2)] }))).toBe(true);
    expect(hasDeletedRows(preview({ conflictGroups: [group("unique", 1)] }))).toBe(false);
  });

  it("counts what was deleted by itself as the API does, without the rows under it", () => {
    const conflictGroups = [
      group("deleted", 9, "work_events"),
      group("deleted", 2),
      group("deleted", 1, "knowledge_pages"),
      group("unique", 4),
    ];
    expect(deletedAlone(preview({ selectedProjects: [project()], conflictGroups }))).toEqual([
      { table: "sessions", count: 2 },
      { table: "knowledge_pages", count: 1 },
    ]);
    expect(deletedAlone(preview({ selectedProjects: [project()] }))).toEqual([]);
  });

  it("does not count them while a deleted project stays out, whose rows are in the same group", () => {
    const selectedProjects = [project(), project(true)];
    expect(deletedAlone(preview({ selectedProjects, conflictGroups: [group("deleted", 5)] }))).toBeNull();
  });
});

describe("counts an import did not record", () => {
  it("stay apart from zero", () => {
    expect(recordedTotal(null)).toBeNull();
    expect(recordedTotal({})).toBe(0);
    expect(importBreakdown({ additions: { sessions: 2 }, updates: null })).toEqual([
      { table: "sessions", counts: { additions: 2 } },
    ]);
  });
});
