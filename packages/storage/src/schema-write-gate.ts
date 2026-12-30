import type { DatabaseSync } from "node:sqlite";
import { LanguageError } from "@work-intelligence/shared/language-error";
import { DATABASE_STOP } from "./database-error-text.js";
import { prepared } from "./prepared-statements.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";

export const DATABASE_SCHEMA_CHANGED_CODE = "DATABASE_SCHEMA_CHANGED";

export class DatabaseSchemaChangedError extends LanguageError {
  public readonly code = DATABASE_SCHEMA_CHANGED_CODE;

  public constructor(options?: ErrorOptions) {
    super(DATABASE_STOP.schemaChanged, options);
    this.name = "DatabaseSchemaChangedError";
  }
}

export function isDatabaseSchemaChangedError(error: unknown): error is DatabaseSchemaChangedError {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === DATABASE_SCHEMA_CHANGED_CODE,
  );
}

/*
 * Runs inside the write lock, so no migration can land between the check and the write. `data_version` and
 * `schema_version` tell cheaply that nothing changed, so the `schema_migrations` lookup repeats only after foreign commits.
 */
export class SchemaWriteGate {
  private verifiedStamp: string | undefined;
  private verifiedVersion: number | undefined;

  public constructor(
    private readonly db: DatabaseSync,
    public readonly expectedVersion: number,
  ) {}

  public assertCompatible(expectedVersion: number = this.expectedVersion): void {
    const stamp = this.readStamp();
    if (stamp === this.verifiedStamp && expectedVersion === this.verifiedVersion) return;
    if (this.readVersion() !== expectedVersion) {
      this.verifiedStamp = undefined;
      this.verifiedVersion = undefined;
      throw new DatabaseSchemaChangedError();
    }
    this.verifiedStamp = stamp;
    this.verifiedVersion = expectedVersion;
  }

  /**
   * What to answer a failed read with: version(file) > version(this process) ⇒ restart, since a newer build may have
   * changed what the statement names or the rows hold. An error that says what to do itself (busy, read-only, full disk)
   * stays, and so does every error while the file is not provably newer. Runs only after a failure: a read that this
   * build still can do is not refused.
   */
  public explain(error: unknown): unknown {
    if (databaseUnavailableReason(error)) return error;
    try {
      return (this.readVersion() ?? 0) > this.expectedVersion
        ? new DatabaseSchemaChangedError({ cause: error })
        : error;
    } catch {
      return error;
    }
  }

  private readVersion(): number | null | undefined {
    const row = this.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as
      { version?: number | null } | undefined;
    return row?.version;
  }

  private readStamp(): string {
    const row = prepared(
      this.db,
      `SELECT (SELECT data_version FROM pragma_data_version) AS dataVersion,
                (SELECT schema_version FROM pragma_schema_version) AS schemaVersion`,
    ).get() as { dataVersion: number; schemaVersion: number };
    return `${row.dataVersion}:${row.schemaVersion}`;
  }
}
