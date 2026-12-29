import { describe, expect, it } from "vitest";
import type { ProjectDataImportPreview } from "@work-intelligence/core";
import { importBreakdown, recordedTotal, totalCount } from "../../../apps/web/src/utils/project-data-import.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { leftOutText, tableCountsText } from "../../../apps/web/src/utils/labels.js";

function preview(overrides: Partial<ProjectDataImportPreview>): ProjectDataImportPreview {
  return {
    outcome: "project_data_import_preview",
    planDigest: "0".repeat(64),
    strategy: "newer-wins",
    additions: {},
    skipped: {},
    conflicts: {},
    deletedAlone: {},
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

describe("records an import leaves out", () => {
  it("are all counted, and named where a person knows the kind", () => {
    const kinds = tableCountsText([
      { table: "sessions", count: 2 },
      { table: "knowledge_pages", count: 1 },
    ]);
    expect(leftOutText({ work_events: 6, knowledge_pages: 1, sessions: 2 })).toBe(
      t("importPutBack.recordsOfKinds", { count: 9, kinds }),
    );
    expect(leftOutText({ projects: 1 })).toBe(t("importPutBack.records", { count: 1 }));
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
