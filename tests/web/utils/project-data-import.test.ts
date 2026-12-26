import { describe, expect, it } from "vitest";
import type { ProjectDataImportPreview } from "@work-intelligence/core";
import {
  deletedOnlyConflictCount,
  importBreakdown,
  needsFolder,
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
  it("needs a folder for a project whose folder is not there, never for a placeholder in the file", () => {
    const project = { id: "p", name: "P", rootPath: "/a", resolution: "new" } as const;
    const placeholder = "/dev/null/missing-project:p";
    expect(needsFolder({ ...project, sourceRootPath: "/a", folderStatus: "missing" })).toBe(true);
    expect(needsFolder({ ...project, sourceRootPath: "/a" })).toBe(true);
    expect(needsFolder({ ...project, sourceRootPath: "/a", folderStatus: "found" })).toBe(false);
    expect(needsFolder({ ...project, sourceRootPath: placeholder, folderStatus: "missing" })).toBe(false);
    // The database's own row is the placeholder and its folder is taken: one can still be chosen.
    expect(needsFolder({ ...project, sourceRootPath: "/a", rootPath: placeholder, folderStatus: "missing" })).toBe(
      true,
    );
  });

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

describe("deleted-only import conflicts", () => {
  const group = (category: "deleted" | "dependency" | "unique", count: number) => ({
    category,
    table: "sessions" as const,
    reason: "r",
    count,
    sampleIds: [],
  });

  it("counts deleted rows when only deleted and dependency conflicts block the import", () => {
    expect(deletedOnlyConflictCount(preview({ conflictGroups: [group("deleted", 2), group("dependency", 5)] }))).toBe(
      2,
    );
  });

  it("is zero with another conflict kind, with nothing deleted, or when the import writes data", () => {
    expect(deletedOnlyConflictCount(preview({ conflictGroups: [group("deleted", 2), group("unique", 1)] }))).toBe(0);
    expect(deletedOnlyConflictCount(preview({ conflictGroups: [group("dependency", 1)] }))).toBe(0);
    expect(deletedOnlyConflictCount(preview({ writesData: true, conflictGroups: [group("deleted", 1)] }))).toBe(0);
    expect(deletedOnlyConflictCount(preview({}))).toBe(0);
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
