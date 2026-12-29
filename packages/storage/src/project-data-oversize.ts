import {
  boundedText,
  projectDataRowExcess,
  type ProjectDataExcess,
  type ProjectDataRow,
  type ProjectDataTable,
} from "@work-intelligence/core";

/** The values no import takes, for which an export is refused. */
export interface ProjectDataOversize {
  /** Every one found, of which `items` names the first. */
  readonly total: number;
  readonly items: ReadonlyArray<
    ProjectDataExcess & {
      readonly table: ProjectDataTable;
      /** The row's position in the file's table, from 0, as an import names it. */
      readonly index: number;
      readonly id: string;
      readonly sessionTitle?: string;
    }
  >;
}

/** How many of the values over a limit a refusal names; the rest are only counted. */
const MAX_NAMED_OVERSIZE = 20;

/** What of an export no import would take. */
export class OversizeFindings {
  private total = 0;
  private readonly items: Array<ProjectDataOversize["items"][number]> = [];

  /** `titleOf` gives a Session's title as the export masks it. */
  public constructor(private readonly titleOf: (sessionId: string) => string | undefined) {}

  /** Undefined while an import would take every row added. */
  public get oversize(): ProjectDataOversize | undefined {
    return this.total === 0 ? undefined : { total: this.total, items: this.items };
  }

  /** `row` is the masked row, or its IDs with the `found` measured on it: the masked row is what an import reads. */
  public add(
    table: ProjectDataTable,
    index: number,
    row: ProjectDataRow,
    found: readonly ProjectDataExcess[] = projectDataRowExcess(table, row),
  ): void {
    for (const excess of found) {
      this.total += 1;
      if (this.items.length === MAX_NAMED_OVERSIZE) continue;
      const sessionId = table === "sessions" ? row.id : row.session_id;
      const title = typeof sessionId === "string" ? this.titleOf(sessionId) : undefined;
      this.items.push({
        ...excess,
        table,
        index,
        id: boundedText(String(row.id)),
        ...(title === undefined ? {} : { sessionTitle: boundedText(title) }),
      });
    }
  }
}
