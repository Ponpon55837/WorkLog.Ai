import { Buffer } from "node:buffer";
import { closeSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import {
  boundedText,
  MAX_PROJECT_DATA_ROWS,
  PROJECT_DATA_FORMAT_VERSION,
  PROJECT_DATA_TABLES,
  projectDataRowExcess,
  type ProjectDataExportScope,
  type ProjectDataRow,
  type ProjectDataTable,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import {
  type ArchitectureDiagramRedactor,
  type ExportRowSource,
  existingRow,
  exportRowSources,
  fileRows,
  type ProjectDataOversize,
  ProjectDataTransferError,
  redactRow,
  refuseEmptyExport,
  redactStoredColumn,
  ListProjection,
  runReadTransaction,
  SessionRedactionTally,
} from "./project-data-export.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import type { DatabaseSync } from "node:sqlite";

// A Session's redaction_count includes its later rows' redactions, so the tables after `sessions` go to a side file
// first, then the Sessions, and the side file is appended.
const WRITE_BUFFER_BYTES = 1024 * 1024;
/** How many of the values over a limit a refusal names; the rest are only counted. */
const MAX_NAMED_OVERSIZE = 20;

function exportTooLarge(limit: "rows" | "bytes"): ProjectDataTransferError {
  const message =
    limit === "rows"
      ? "The export has more records than an import accepts."
      : "The export is larger than the allowed size.";
  return new ProjectDataTransferError("export_too_large", message, limit);
}

class ExportFileWriter {
  public bytes = 0;
  public carried = 0;
  public limit = Number.POSITIVE_INFINITY;
  public rows = 0;
  public carriedRows = 0;
  private readonly fd: number;
  private readonly buffer = Buffer.allocUnsafe(WRITE_BUFFER_BYTES);
  private buffered = 0;
  private closed = false;

  public constructor(public readonly path: string) {
    this.fd = openSync(path, "wx", 0o600);
  }

  public writeRow(text: string): void {
    this.rows += 1;
    if (this.carriedRows + this.rows > MAX_PROJECT_DATA_ROWS) throw exportTooLarge("rows");
    this.write(text);
  }

  public write(text: string): void {
    const length = Buffer.byteLength(text);
    if (length > this.buffer.byteLength - this.buffered) this.flush();
    if (length > this.buffer.byteLength) {
      this.writeAll(Buffer.from(text, "utf8"), length);
    } else {
      this.buffered += this.buffer.write(text, this.buffered, "utf8");
    }
    this.bytes += length;
    if (this.carried + this.bytes > this.limit) {
      throw exportTooLarge("bytes");
    }
  }

  public append(source: ExportFileWriter): void {
    this.flush();
    const fd = openSync(source.path, "r");
    try {
      let read: number;
      while ((read = readSync(fd, this.buffer, 0, this.buffer.byteLength, null)) > 0) this.writeAll(this.buffer, read);
    } finally {
      closeSync(fd);
    }
    this.bytes += source.bytes;
  }

  public close(): void {
    if (this.closed) return;
    try {
      this.flush();
    } finally {
      this.closed = true;
      closeSync(this.fd);
    }
  }

  public discard(): void {
    try {
      if (!this.closed) {
        this.closed = true;
        closeSync(this.fd);
      }
    } finally {
      rmSync(this.path, { force: true });
    }
  }

  private flush(): void {
    this.writeAll(this.buffer, this.buffered);
    this.buffered = 0;
  }

  private writeAll(bytes: Buffer, length: number): void {
    let done = 0;
    while (done < length) done += writeSync(this.fd, bytes, done, length - done);
  }
}

/** What of the export no import would take. From the first one on, rows are still read but no longer written. */
class OversizeFindings {
  private total = 0;
  private readonly items: Array<ProjectDataOversize["items"][number]> = [];

  public constructor(
    private readonly db: DatabaseSync,
    private readonly redactArchitectureDiagram: ArchitectureDiagramRedactor,
  ) {}

  public get found(): boolean {
    return this.total > 0;
  }

  /** `row` is the masked row: that is what an import reads. */
  public add(table: ProjectDataTable, index: number, row: ProjectDataRow): void {
    for (const excess of projectDataRowExcess(table, row)) {
      this.total += 1;
      if (this.items.length === MAX_NAMED_OVERSIZE) continue;
      const sessionId = table === "sessions" ? row.id : (row as { session_id?: unknown }).session_id;
      const sessionTitle = typeof sessionId === "string" ? this.title(sessionId) : undefined;
      this.items.push({
        ...excess,
        table,
        index,
        id: boundedText(String(row.id)),
        ...(sessionTitle === undefined ? {} : { sessionTitle }),
      });
    }
  }

  public error(): ProjectDataTransferError {
    return new ProjectDataTransferError("export_too_large", "The export has values no import accepts.", "values", {
      total: this.total,
      items: this.items,
    });
  }

  private title(sessionId: string): string | undefined {
    const row = this.db.prepare("SELECT id, title FROM sessions WHERE id = ?").get(sessionId) as
      ProjectDataRow | undefined;
    if (!row) return undefined;
    const masked = redactRow("sessions", row, this.redactArchitectureDiagram).row;
    return boundedText(String(masked.title));
  }
}

function exportOutline(scope: ProjectDataExportScope): [string, string] {
  const marker = "\u0000tables\u0000";
  const outline = JSON.stringify({
    format: "work-intelligence-export",
    formatVersion: PROJECT_DATA_FORMAT_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    exportedAt: nowIso(),
    scope,
    tables: marker,
  });
  const [prefix, suffix] = outline.split(JSON.stringify(marker));
  if (prefix === undefined || suffix === undefined) throw new Error("The export outline could not be built.");
  return [prefix, suffix];
}

function writeTable(
  writer: ExportFileWriter,
  db: DatabaseSync,
  source: ExportRowSource,
  first: boolean,
  emit: (row: ProjectDataRow) => ProjectDataRow,
  findings: OversizeFindings,
): number {
  writer.write(`${first ? "" : ","}${JSON.stringify(source.table)}:[`);
  let index = 0;
  for (const row of fileRows(db, source)) {
    const written = emit(row);
    findings.add(source.table, index, written);
    if (!findings.found) writer.writeRow(index === 0 ? JSON.stringify(written) : `,${JSON.stringify(written)}`);
    index += 1;
  }
  writer.write("]");
  return index;
}

export function writeProjectDataExport(
  db: DatabaseSync,
  scope: ProjectDataExportScope,
  redactArchitectureDiagram: ArchitectureDiagramRedactor,
  target: string,
  maxBytes?: number,
): { bytes: number } {
  const output = new ExportFileWriter(target);
  if (maxBytes !== undefined) output.limit = maxBytes;
  let later: ExportFileWriter | undefined;
  try {
    runReadTransaction(db, () => {
      if (scope.type === "project" && !existingRow(db, "projects", scope.projectId)) {
        throw new ProjectDataTransferError("project_not_found", "找不到要匯出的專案。");
      }
      const sources = exportRowSources(db, scope);
      const tally = new SessionRedactionTally();
      const projection = new ListProjection();
      const findings = new OversizeFindings(db, redactArchitectureDiagram);
      // The item rows are written before the Sessions, so each Session's masked list is read first.
      for (const row of fileRows(db, sources.sessions)) {
        const summary = row.work_summary_json;
        if (typeof summary !== "string") continue;
        const masked = redactStoredColumn("sessions", "work_summary_json", summary, row, redactArchitectureDiagram);
        projection.session(row, { ...row, work_summary_json: masked.value });
      }
      const mask = (table: ProjectDataTable) => (row: ProjectDataRow) => {
        const redacted = redactRow(table, row, redactArchitectureDiagram);
        tally.add(table, row, redacted.row, redacted.redactions);
        return table === "outstanding_items" ? projection.row(row, redacted.row) : redacted.row;
      };
      const [prefix, suffix] = exportOutline(scope);
      output.write(`${prefix}{`);
      refuseEmptyExport(writeTable(output, db, sources.projects, true, mask("projects"), findings));
      later = new ExportFileWriter(`${target}.later`);
      // The side file and the main file together are the export: each counts what the other has written.
      later.limit = output.limit;
      later.carried = output.bytes;
      later.carriedRows = output.rows;
      for (const table of PROJECT_DATA_TABLES.slice(2))
        writeTable(later, db, sources[table], false, mask(table), findings);
      later.close();
      output.carried = later.bytes;
      output.carriedRows = later.rows;
      // Every later row is counted by now.
      const maskSession = mask("sessions");
      writeTable(output, db, sources.sessions, false, (row) => tally.session(maskSession(row)), findings);
      if (findings.found) throw findings.error();
      output.carried = 0;
      output.append(later);
      output.write(`}${suffix}`);
    });
    output.close();
    return { bytes: output.bytes };
  } catch (error) {
    output.discard();
    throw error;
  } finally {
    (later as ExportFileWriter | undefined)?.discard();
  }
}
