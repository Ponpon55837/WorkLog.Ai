// Builds the template once before the tests of a run, by the product as it is now and under no test's mocks or clock.
// Nothing of it outlives the run, and a re-run in watch mode builds it again, so it is never of an earlier schema.
import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

declare module "vitest" {
  interface ProvidedContext {
    /** The folder of the template's two files; undefined where every database is built from nothing. */
    databaseTemplates: string | undefined;
  }
}

/** One for a database in memory and one for a file: a build leaves their freed pages and journal mode different. */
function build(folder: string): void {
  const memory = openDatabaseConnection(":memory:");
  initializeWorkIntelligenceDatabase(memory, ":memory:");
  writeFileSync(join(folder, "memory"), memory.serialize());
  memory.close();
  const built = join(folder, "built.sqlite");
  createDatabaseFile(built);
  copyFileSync(built, join(folder, "file"));
}

export default function setup(project: TestProject): (() => void) | undefined {
  // One run of CI for each suite sets it, so that the template cannot hide an error of the build (docs/testing.md).
  if (process.env.TEST_DATABASES_FROM_NOTHING === "1") {
    project.provide("databaseTemplates", undefined);
    return undefined;
  }
  const folder = makeTemporaryDirectory("wi-database-template-");
  build(folder);
  project.provide("databaseTemplates", folder);
  project.onTestsRerun(() => {
    rmSync(join(folder, "built.sqlite"), { force: true });
    build(folder);
  });
  return () => rmSync(folder, { recursive: true, force: true });
}
