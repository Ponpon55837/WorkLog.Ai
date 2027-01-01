// A committed sample database (tests/fixtures/upgrade, tests/fixtures/time-hashes) copied for one test, its projects on
// this machine.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { setProjectRoot } from "./project-rows.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export interface SampleCopy {
  /** The copy's own temporary folder, removed after the test. */
  readonly directory: string;
  /** `<directory>/data/work-intelligence.sqlite`, the App's file name in its data folder. */
  readonly databasePath: string;
  /** Each project's recorded root, mapped to the folder of this machine the copy names instead. */
  readonly roots: ReadonlyMap<string, string>;
}

const directories: string[] = [];

// Registered before a test file's own hooks, so it runs after them: a store the test closes there is closed first.
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/**
 * A copy of `sample` in a new temporary folder, every project's root replaced by a folder there that exists, spelled as
 * `canonicalizeProjectRoot` spells it: the root the project policy looks a project up by. The samples were written on
 * POSIX with POSIX roots; Windows does not take those as absolute, so without this every read of their projects is
 * skipped there, and a test of the data would test the host. Only `projects.root_path` changes (no stored hash covers
 * it). A test whose subject is a recorded path itself writes its own rows instead.
 */
export function copySample(sample: string): SampleCopy {
  const directory = makeTemporaryDirectory("work-intelligence-sample-");
  directories.push(directory);
  mkdirSync(join(directory, "data"));
  const databasePath = join(directory, "data", "work-intelligence.sqlite");
  copyFileSync(sample, databasePath);
  const roots = new Map<string, string>();
  const db = new DatabaseSync(databasePath);
  try {
    const projects = db.prepare("SELECT id, root_path FROM projects ORDER BY id").all() as Array<{
      id: string;
      root_path: string;
    }>;
    projects.forEach((project, index) => {
      const folder = join(directory, "projects", String(index));
      mkdirSync(folder, { recursive: true });
      const root = canonicalizeProjectRoot(folder);
      setProjectRoot(db, root, { id: project.id });
      roots.set(project.root_path, root);
    });
  } finally {
    db.close();
  }
  return { directory, databasePath, roots };
}
