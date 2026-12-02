// Runs one import through the whole-bundle path or the streaming file path, so a merge rule is tested on both.
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type {
  ProjectDataExport,
  ProjectDataImportResult,
  ProjectDataImportStrategy,
  ProjectPathRemap,
} from "../../packages/core/src/index.js";
import { readProjectDataImportBytes, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";

export const IMPORT_PATHS = ["bundle", "stream"] as const;
export type ImportPath = (typeof IMPORT_PATHS)[number];

const spillDirectories: string[] = [];

afterEach(() => {
  for (const directory of spillDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

export function importThrough(
  path: ImportPath,
  store: WorkIntelligenceStore,
  bundle: ProjectDataExport,
  options: { remap?: ProjectPathRemap[]; strategy?: ProjectDataImportStrategy } = {},
): ProjectDataImportResult {
  if (path === "bundle") return store.importProjectData({ bundle, ...options });
  const directory = mkdtempSync(join(tmpdir(), "wi-import-path-"));
  spillDirectories.push(directory);
  const bytes = Buffer.from(JSON.stringify({ bundle, ...options }));
  return store.importProjectData(
    readProjectDataImportBytes(bytes, { envelope: "request", spillPath: join(directory, "import.spill") }),
  );
}
