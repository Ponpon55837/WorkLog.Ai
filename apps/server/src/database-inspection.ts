import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { z } from "zod";

const MAINTENANCE_RUN_SCHEMA = z.object({
  started_at: z.string(),
  completed_at: z.string().nullable(),
  status: z.enum(["running", "completed", "failed"]),
  backup_file_name: z.string(),
  indexed_sessions: z.number().int().nonnegative(),
  indexed_knowledge: z.number().int().nonnegative(),
  indexed_chunks: z.number().int().nonnegative(),
  indexed_paths: z.number().int().nonnegative(),
  failure_code: z.enum(["DATABASE_INTEGRITY_FAILED", "DATABASE_MAINTENANCE_FAILED"]).nullable(),
});

type SqliteStatement = {
  all(): unknown[];
  get(): unknown;
};

export type ReadOnlySqliteDatabase = {
  prepare(sql: string): SqliteStatement;
  close(): void;
};

/** `name` must be a code constant: it is inlined, node:sqlite has no bound get here. */
export function readOnlyTableExists(database: ReadOnlySqliteDatabase, name: "schema_migrations" | "projects"): boolean {
  return Boolean(
    database.prepare(`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = '${name}'`).get(),
  );
}

// 0 when `schema_migrations` does not exist (a pre-migration database); null when the stored value is damaged.
export function readSchemaVersion(database: ReadOnlySqliteDatabase): number | null {
  if (!readOnlyTableExists(database, "schema_migrations")) {
    return 0;
  }
  const row = database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as
    { version?: number | null } | undefined;
  const version = Number(row?.version ?? 0);
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
}

export interface DatabaseMaintenanceInspection {
  startedAt: string;
  completedAt: string | null;
  status: "running" | "completed" | "failed";
  backupFileName: string;
  indexedSessions: number;
  indexedKnowledge: number;
  indexedChunks: number;
  indexedPaths: number;
  failureCode: "DATABASE_INTEGRITY_FAILED" | "DATABASE_MAINTENANCE_FAILED" | null;
}

export interface ReadOnlyDatabaseInspection {
  state: "missing" | "ok" | "unhealthy" | "unreadable";
  bytes?: number;
  integrity?: "ok" | "failed";
  /** Rows that break a foreign key, counted with the integrity check; absent when none or not counted. */
  foreignKeyViolations?: number;
  schemaVersion?: number;
  maintenance?: DatabaseMaintenanceInspection | null;
  reclaimableBytes?: number;
}

/**
 * A row that refers to something that is not there is kept and restored as it is (#665), so it does not make a database
 * unhealthy. A schema SQLite cannot check this on answers nothing.
 */
function countForeignKeyViolations(database: ReadOnlySqliteDatabase): number {
  try {
    const row = database.prepare("SELECT count(*) AS violations FROM pragma_foreign_key_check").get() as {
      violations?: number;
    };
    return Number(row.violations ?? 0);
  } catch {
    return 0;
  }
}

/** What reading the whole file finds: whether SQLite calls it sound, and the rows that break a foreign key, if any. */
function checkWholeFile(
  database: ReadOnlySqliteDatabase,
): Pick<ReadOnlyDatabaseInspection, "integrity" | "foreignKeyViolations"> {
  const checks = database.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check?: unknown }>;
  const foreignKeyViolations = countForeignKeyViolations(database);
  return {
    integrity: checks.length > 0 && checks.every((row) => row.integrity_check === "ok") ? "ok" : "failed",
    ...(foreignKeyViolations > 0 ? { foreignKeyViolations } : {}),
  };
}

export async function inspectDatabaseReadOnlyMetadata(
  databasePath: string,
  options: { checkIntegrity?: boolean } = {},
): Promise<ReadOnlyDatabaseInspection> {
  if (!existsSync(databasePath)) {
    return { state: "missing" };
  }

  let database: ReadOnlySqliteDatabase | undefined;
  try {
    // Keep this dynamic import so `pnpm check` can report the missing runtime on older Node versions.
    const { openDatabaseConnection } = await import("@work-intelligence/storage");
    database = openDatabaseConnection(databasePath, { readOnly: true }) as unknown as ReadOnlySqliteDatabase;
    const bytes = statSync(databasePath).size;
    const schemaVersion = readSchemaVersion(database);
    if (schemaVersion === null) {
      return {
        state: "unhealthy",
        ...(options.checkIntegrity ? { integrity: "failed" as const } : {}),
        bytes,
      };
    }

    let maintenance: ReadOnlyDatabaseInspection["maintenance"];
    const maintenanceTable = database
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'database_maintenance_runs'")
      .get();
    if (maintenanceTable) {
      const rawRun = database
        .prepare(
          `SELECT started_at, completed_at, status, backup_file_name, indexed_sessions,
                  indexed_knowledge, indexed_chunks, indexed_paths, failure_code
           FROM database_maintenance_runs ORDER BY started_at DESC LIMIT 1`,
        )
        .get();
      if (!rawRun) {
        maintenance = null;
      } else {
        const parsedRun = MAINTENANCE_RUN_SCHEMA.safeParse(rawRun);
        maintenance = parsedRun.success
          ? {
              startedAt: parsedRun.data.started_at,
              completedAt: parsedRun.data.completed_at,
              status: parsedRun.data.status,
              backupFileName: parsedRun.data.backup_file_name,
              indexedSessions: parsedRun.data.indexed_sessions,
              indexedKnowledge: parsedRun.data.indexed_knowledge,
              indexedChunks: parsedRun.data.indexed_chunks,
              indexedPaths: parsedRun.data.indexed_paths,
              failureCode: parsedRun.data.failure_code,
            }
          : null;
      }
    }

    const pageSize = (database.prepare("PRAGMA page_size").get() as { page_size?: number } | undefined)?.page_size;
    const freePages = (database.prepare("PRAGMA freelist_count").get() as { freelist_count?: number } | undefined)
      ?.freelist_count;
    const reclaimableBytes = Number(pageSize ?? 0) * Number(freePages ?? 0);

    const checked = options.checkIntegrity ? checkWholeFile(database) : {};

    return {
      state: checked.integrity === "failed" ? "unhealthy" : "ok",
      bytes,
      ...checked,
      schemaVersion,
      ...(maintenanceTable ? { maintenance: maintenance ?? null } : {}),
      ...(Number.isSafeInteger(reclaimableBytes) && reclaimableBytes >= 0 ? { reclaimableBytes } : {}),
    };
  } catch {
    return { state: "unreadable" };
  } finally {
    database?.close();
  }
}

export function resolveBackupDirectory(databasePath: string, configuredDirectory?: string): string {
  return configuredDirectory
    ? resolve(dirname(databasePath), configuredDirectory)
    : join(dirname(databasePath), "backups");
}

export function findLatestAutomaticBackup(databasePath: string, backupDirectory: string): Date | undefined {
  try {
    const prefix = basename(databasePath, extname(databasePath)) + "-automatic-";
    let latest: Date | undefined;
    for (const fileName of readdirSync(backupDirectory)) {
      if (!fileName.startsWith(prefix) || !fileName.endsWith(".sqlite")) {
        continue;
      }
      const stats = lstatSync(join(backupDirectory, fileName));
      if (!stats.isFile() || stats.isSymbolicLink()) {
        continue;
      }
      if (!latest || stats.mtime > latest) {
        latest = stats.mtime;
      }
    }
    return latest;
  } catch {
    return undefined;
  }
}

const RECLAIMABLE_SPACE_MIN_BYTES = 1024 * 1024;
const RECLAIMABLE_SPACE_SUGGEST_BYTES = 5 * 1024 * 1024;
const RECLAIMABLE_SPACE_SUGGEST_RATIO = 0.2;

export function shouldSuggestReclaim(reclaimableBytes: number, databaseBytes: number): boolean {
  if (reclaimableBytes < RECLAIMABLE_SPACE_MIN_BYTES) return false;
  return (
    reclaimableBytes >= RECLAIMABLE_SPACE_SUGGEST_BYTES ||
    (databaseBytes > 0 && reclaimableBytes / databaseBytes >= RECLAIMABLE_SPACE_SUGGEST_RATIO)
  );
}
