import { Buffer } from "node:buffer";
import { closeSync, openSync, readSync, rmSync, writeSync } from "node:fs";
import {
  boundedText,
  MAX_PROJECT_DATA_ROWS,
  PROJECT_DATA_FORMAT_VERSION,
  PROJECT_DATA_TABLES,
  projectDataRowExcess,
  type ProjectDataExcess,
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
  ListProjection,
  runReadTransaction,
  SessionRedactionTally,
} from "./project-data-export.js";
import { LATEST_SCHEMA_VERSION } from "./schema-migrations.js";
import type { DatabaseSync } from "node:sqlite";

// The item rows need their Sessions' masked lists, and a Session's redaction_count includes its later rows'
// redactions. So each Session is read and masked once, into a side file without its count; the tables after `sessions`
// go to a second side file; then each Session is copied with its count, and the second side file is appended.
const WRITE_BUFFER_BYTES = 1024 * 1024;
/** How many of the values over a limit a refusal names; the rest are only counted. */
const MAX_NAMED_OVERSIZE = 20;
const COUNT_KEY = '"redaction_count":';

/** A Session's text in the side file, in two parts: up to where its count goes, and after it. */
interface HeldSession {
  id: ProjectDataRow["id"];
  redaction_count: ProjectDataRow["redaction_count"];
  excess: readonly ProjectDataExcess[];
  headBytes: number;
  tailBytes: number;
}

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

  /** Reads this closed file back from its start, a given number of bytes at a time. */
  public reader(): { take(length: number): string; close(): void } {
    const fd = openSync(this.path, "r");
    let chunk = Buffer.allocUnsafe(WRITE_BUFFER_BYTES);
    let start = 0;
    let end = 0;
    return {
      take: (length) => {
        if (end - start < length) {
          const held = chunk.subarray(start, end);
          if (length > chunk.byteLength) chunk = Buffer.allocUnsafe(length);
          held.copy(chunk);
          start = 0;
          end = held.byteLength;
          while (end < length) {
            const read = readSync(fd, chunk, end, chunk.byteLength - end, null);
            if (read === 0) throw new Error("The export side file ended early.");
            end += read;
          }
        }
        start += length;
        return chunk.toString("utf8", start - length, start);
      },
      close: () => closeSync(fd),
    };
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

/** A row is flat and its strings have their quotes escaped, so the key appears in its text once. */
function holdSession(side: ExportFileWriter, row: ProjectDataRow): HeldSession {
  const text = JSON.stringify(row);
  const at = text.indexOf(COUNT_KEY) + COUNT_KEY.length;
  const before = side.bytes;
  side.write(text.slice(0, at));
  const headBytes = side.bytes - before;
  side.write(text.slice(at + JSON.stringify(row.redaction_count).length));
  return {
    id: row.id ?? null,
    redaction_count: row.redaction_count ?? null,
    excess: projectDataRowExcess("sessions", row),
    headBytes,
    tailBytes: side.bytes - before - headBytes,
  };
}

function writeHeldSessions(
  writer: ExportFileWriter,
  side: ExportFileWriter,
  held: readonly HeldSession[],
  tally: SessionRedactionTally,
  findings: OversizeFindings,
): void {
  writer.write(`,${JSON.stringify("sessions")}:[`);
  const read = side.reader();
  try {
    held.forEach((session, index) => {
      findings.add("sessions", index, { id: session.id }, session.excess);
      if (findings.found) return;
      const head = read.take(session.headBytes);
      const count = JSON.stringify(
        tally.session({ id: session.id, redaction_count: session.redaction_count }).redaction_count,
      );
      writer.writeRow(`${index === 0 ? "" : ","}${head}${count}${read.take(session.tailBytes)}`);
    });
  } finally {
    read.close();
  }
  writer.write("]");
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
  let sessionSide: ExportFileWriter | undefined;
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
      const mask = (table: ProjectDataTable) => (row: ProjectDataRow) => {
        const redacted = redactRow(table, row, redactArchitectureDiagram);
        tally.add(table, row, redacted.row, redacted.redactions);
        if (table === "sessions") projection.session(row, redacted.row);
        return table === "outstanding_items" ? projection.row(row, redacted.row) : redacted.row;
      };
      // No limit on this side file: its rows and bytes are counted as they are copied to their place.
      sessionSide = new ExportFileWriter(`${target}.sessions`);
      const held: HeldSession[] = [];
      const maskSession = mask("sessions");
      for (const row of fileRows(db, sources.sessions)) held.push(holdSession(sessionSide, maskSession(row)));
      sessionSide.close();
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
      writeHeldSessions(output, sessionSide, held, tally, findings);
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
    (sessionSide as ExportFileWriter | undefined)?.discard();
    (later as ExportFileWriter | undefined)?.discard();
  }
}
