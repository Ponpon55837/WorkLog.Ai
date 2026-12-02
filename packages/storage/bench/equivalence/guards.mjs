import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

function canonical(path) {
  const absolute = resolve(path);
  return existsSync(absolute) ? realpathSync(absolute) : absolute;
}

function inside(directory, path) {
  const from = relative(directory, path);
  return from === "" || (!from.startsWith("..") && !isAbsolute(from));
}

/** Where a live database can be: the configured file, the repository data folder, and the per-user data folder. */
export function liveLocations({ env, home, repositoryRoot }) {
  const files = [env.WORK_INTELLIGENCE_DB, join(repositoryRoot, "data", "work-intelligence.sqlite")];
  const directories = [repositoryRoot, join(home, ".work-intelligence"), env.WORK_INTELLIGENCE_CONFIG_DIR];
  return {
    files: files.filter(Boolean).map(canonical),
    directories: directories.filter(Boolean).map(canonical),
  };
}

/** Throws when `path` could be a live database or is not a quiet copy. The messages never contain the path. */
export function assertRealCopyAllowed(path, locations) {
  if (typeof path !== "string" || path === "" || path.startsWith("--"))
    throw new Error("--real-copy needs a file path.");
  const target = canonical(path);
  if (!existsSync(target) || !statSync(target).isFile()) throw new Error("The real copy must be an existing file.");
  if (locations.files.includes(target)) throw new Error("Refused: this is the location of a live database.");
  if (locations.directories.some((directory) => inside(directory, target)))
    throw new Error("Refused: the file is inside the repository or a live data folder; copy it somewhere else first.");
  for (const suffix of ["-wal", "-shm", "-journal"])
    if (existsSync(`${target}${suffix}`))
      throw new Error("Refused: the file has a write-ahead log beside it, so it is not a quiet copy.");
  return target;
}

/** Reads the schema version of a copy this run made itself (never of the original). */
export function schemaVersionOf(copyPath) {
  const db = new DatabaseSync(copyPath, { readOnly: true });
  try {
    return db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version ?? 0;
  } finally {
    db.close();
  }
}

export function assertSchemaSupported(copyPath, baseSchemaVersion) {
  const version = schemaVersionOf(copyPath);
  if (version > baseSchemaVersion) throw new Error("Refused: the copy has a newer schema than the base build.");
  return version;
}
