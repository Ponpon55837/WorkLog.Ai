import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";

/** The real path of `path`; a part that does not exist yet is appended to the real path of its nearest existing ancestor. */
/**
 * @param {string} path
 * @returns {string}
 */
function canonical(path) {
  const absolute = resolve(path);
  /** @type {string[]} */
  const missing = [];
  let existing = absolute;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return absolute;
    missing.unshift(existing.slice(parent.length).replace(/^[\\/]+/, ""));
    existing = parent;
  }
  return join(realpathSync(existing), ...missing);
}

const CASE_INSENSITIVE = process.platform === "darwin" || process.platform === "win32";
/** @param {string} path */
const comparable = (path) => (CASE_INSENSITIVE ? path.toLowerCase() : path);

/**
 * @param {string} directory
 * @param {string} path
 */
function inside(directory, path) {
  const from = relative(comparable(directory), comparable(path));
  return from === "" || (!from.startsWith("..") && !isAbsolute(from));
}

/**
 * @param {string} left
 * @param {string} right
 */
function sameFile(left, right) {
  return comparable(left) === comparable(right) || left.split(sep).join("/") === right.split(sep).join("/");
}

/** Where a live database can be: the configured file, the repository data folder, and the per-user data folder. */
/**
 * @typedef {object} LiveLocations
 * @property {string[]} files
 * @property {string[]} directories
 */

/**
 * @param {string | undefined} path
 * @returns {path is string}
 */
const present = (path) => Boolean(path);

/**
 * @param {{ env: Record<string, string | undefined>, home: string, repositoryRoot: string }} input
 * @returns {LiveLocations}
 */
export function liveLocations({ env, home, repositoryRoot }) {
  const files = [env.WORK_INTELLIGENCE_DB, join(repositoryRoot, "data", "work-intelligence.sqlite")];
  const directories = [repositoryRoot, join(home, ".work-intelligence"), env.WORK_INTELLIGENCE_CONFIG_DIR];
  return {
    files: files.filter(present).map(canonical),
    directories: directories.filter(present).map(canonical),
  };
}

/** Throws when `path` could be a live database or is not a quiet copy. The messages never contain the path. */
/**
 * @param {string} path
 * @param {LiveLocations} locations
 * @returns {string} the canonical path of the copy
 */
export function assertRealCopyAllowed(path, locations) {
  if (typeof path !== "string" || path === "" || path.startsWith("--"))
    throw new Error("--real-copy needs a file path.");
  const target = canonical(path);
  if (!existsSync(target) || !statSync(target).isFile()) throw new Error("The real copy must be an existing file.");
  if (locations.files.some((file) => sameFile(file, target)))
    throw new Error("Refused: this is the location of a live database.");
  if (locations.directories.some((directory) => inside(directory, target)))
    throw new Error("Refused: the file is inside the repository or a live data folder; copy it somewhere else first.");
  for (const suffix of ["-wal", "-shm", "-journal"])
    if (existsSync(`${target}${suffix}`))
      throw new Error("Refused: the file has a write-ahead log beside it, so it is not a quiet copy.");
  return target;
}

/** Reads the schema version of a copy this run made itself (never of the original). */
/**
 * @param {string} copyPath
 * @returns {number}
 */
export function schemaVersionOf(copyPath) {
  const db = new DatabaseSync(copyPath, { readOnly: true });
  try {
    return Number(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()?.version ?? 0);
  } finally {
    db.close();
  }
}

/**
 * @param {string} copyPath
 * @param {number} baseSchemaVersion
 * @returns {number}
 */
export function assertSchemaSupported(copyPath, baseSchemaVersion) {
  const version = schemaVersionOf(copyPath);
  if (version > baseSchemaVersion) throw new Error("Refused: the copy has a newer schema than the base build.");
  return version;
}
