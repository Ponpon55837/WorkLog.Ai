import type {
  ImportDifferenceGroup,
  ImportDifferenceRow,
  ImportDifferenceTie,
  ImportDifferences,
  ImportDifferencesPage,
  ImportDifferencesQuery,
  ImportSide,
  ImportTakenCounts,
  ProjectDataImportPreview,
  ProjectDataImportResult,
  ProjectDataStagedImportOptions,
} from "../../packages/core/src/index.js";

/** Synthetic records that differ on each side, and the answers an API would give about them, for tests and pictures. */

export const DIFFERENCE_PROJECTS = [
  { id: "hive", name: "Hive" },
  { id: "orchard", name: "Orchard" },
  { id: "meadow", name: "Meadow" },
];
const PAGE_SIZE = 50;
const EARLY = "2026-12-20T06:03:00.000Z";
const LATE = "2026-12-22T01:10:00.000Z";

type RowParts = Partial<ImportDifferenceRow> & { newer: ImportSide | null };

export function differenceRow(index: number, parts: RowParts): ImportDifferenceRow {
  const known = parts.newer !== null;
  return {
    projectId: "hive",
    table: "sessions",
    origin: "both_changed",
    id: `row-${index}`,
    name: `Session ${index}`,
    localChangedAt: known ? (parts.newer === "local" ? LATE : EARLY) : null,
    fileChangedAt: known ? (parts.newer === "file" ? LATE : EARLY) : null,
    fields: [{ field: "summary", local: `Local summary ${index}.`, file: `File summary ${index}.` }],
    ...parts,
  };
}

/** The first import after the upgrade: `count` records in three projects and three kinds, every 25th without a time. */
export function manyDifferences(count: number): ImportDifferenceRow[] {
  const tables = ["sessions", "sessions", "knowledge", "sessions", "knowledge_pages"] as const;
  return Array.from({ length: count }, (_, index) => {
    const table = tables[index % tables.length]!;
    return differenceRow(index, {
      projectId: DIFFERENCE_PROJECTS[index % 7 < 4 ? 0 : index % 7 < 6 ? 1 : 2]!.id,
      table,
      origin: index < 2 ? "both_changed" : "order_unknown",
      newer: index % 25 === 24 ? null : index % 3 === 0 ? "local" : "file",
    });
  });
}

function groupsOf(rows: readonly ImportDifferenceRow[]): ImportDifferenceGroup[] {
  const groups = new Map<string, ImportDifferenceGroup>();
  for (const { projectId, table, origin, newer } of rows) {
    const key = [projectId, table, origin, newer].join("/");
    const group = groups.get(key) ?? { projectId, table, origin, newer, count: 0 };
    groups.set(key, { ...group, count: group.count + 1 });
  }
  return [...groups.values()];
}

/** The side a row takes from what was sent, row by row: what the page shows is checked against this. */
export function sideTaken(row: ImportDifferenceRow, options: ProjectDataStagedImportOptions): keyof ImportTakenCounts {
  const { rules, picks } = options.choices!;
  const pick = picks.find(({ table, id }) => table === row.table && id === row.id);
  if (pick) return pick.side;
  const rule = rules.find(({ projectId, table }) => projectId === row.projectId && table === row.table);
  if (!rule) throw new Error(`No rule was sent for ${row.projectId} ${row.table}`);
  if (rule.take !== "newer") return rule.take;
  return row.newer ?? "undecided";
}

export class DifferencesServer {
  /** Part of both digests: another value stands for data that changed. */
  revision = 1;

  constructor(
    public rows: readonly ImportDifferenceRow[],
    private readonly plan: Partial<ProjectDataImportPreview> = {},
    private readonly ties: readonly ImportDifferenceTie[] = [],
  ) {}

  preview(options: ProjectDataStagedImportOptions): ProjectDataImportPreview {
    const { takeBack = [], strategy = "newer-wins" } = options;
    const rows = this.selected(options);
    const differences: ImportDifferences = {
      digest: `rows:${this.revision}:${options.projectId ?? ""}`,
      preselected: strategy === "newer-wins" ? "newer" : "undecided",
      groups: groupsOf(rows),
      ...(this.ties.length > 0 ? { ties: [...this.ties] } : {}),
    };
    return {
      outcome: "project_data_import_preview",
      planDigest: this.planDigest(options),
      strategy,
      additions: {},
      skipped: {},
      conflicts: {},
      updates: {},
      keptLocal: {},
      renumbered: {},
      replacedLocal: {},
      writesData: false,
      selectedProjects: DIFFERENCE_PROJECTS.map(({ id, name }) => ({
        id,
        name,
        sourceRootPath: `/work/${id}`,
        rootPath: `/work/${id}`,
        resolution: "existing",
        folderStatus: "found",
      })),
      deletedAlone: {},
      ...(rows.length > 0 ? { differences } : {}),
      remappedPaths: [],
      autoRemaps: [],
      conflictDetails: [],
      conflictDetailsTruncated: false,
      conflictGroups: [],
      ...this.plan,
      ...(takeBack.length > 0 ? { additions: { projects: takeBack.length, sessions: 12 }, writesData: true } : {}),
    };
  }

  /** `null` when the rows belong to another plan, which the API refuses with `import_plan_changed`. */
  page({ options, projectId, table, cursor }: ImportDifferencesQuery): ImportDifferencesPage | null {
    if (options.expectedPlanDigest !== this.planDigest(options)) return null;
    const rows = this.selected(options).filter(
      (row) => (!projectId || row.projectId === projectId) && (!table || row.table === table),
    );
    const from = Number(cursor ?? 0);
    const next = from + PAGE_SIZE;
    return {
      items: rows.slice(from, next),
      completeness:
        next < rows.length
          ? { state: "partial", reason: "page_limit", nextCursor: String(next) }
          : { state: "complete" },
    };
  }

  /** `null` as in `page`, and also when the choices were made on other rows. */
  import(options: ProjectDataStagedImportOptions): ProjectDataImportResult | null {
    const { differences, ...preview } = this.preview(options);
    if (options.expectedPlanDigest !== preview.planDigest) return null;
    if (differences && options.choices?.digest !== differences.digest) return null;
    const taken: ImportTakenCounts = { file: 0, local: 0, undecided: 0 };
    for (const row of this.selected(options)) taken[sideTaken(row, options)] += 1;
    return {
      ...preview,
      outcome: "project_data_imported",
      importedAt: LATE,
      changed: true,
      ...(differences ? { taken } : {}),
    };
  }

  private planDigest({ takeBack = [], strategy, projectId = "" }: ProjectDataStagedImportOptions): string {
    return `plan:${this.revision}:${strategy ?? ""}:${projectId}:${[...takeBack].sort().join("+")}`;
  }

  private selected({ projectId }: ProjectDataStagedImportOptions): ImportDifferenceRow[] {
    return this.rows.filter((row) => !projectId || row.projectId === projectId);
  }
}
