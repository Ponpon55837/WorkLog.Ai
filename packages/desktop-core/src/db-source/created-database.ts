import { lstatSync, rmdirSync } from "node:fs";
import { dirname } from "node:path";

function lstatMissing(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as { code?: unknown } | null)?.code === "ENOENT";
  }
}

export function missingParentDirectories(path: string): string[] {
  const missing: string[] = [];
  let directory = dirname(path);
  while (lstatMissing(directory)) {
    missing.push(directory);
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return missing;
}

export function removeEmptyDirectories(directories: readonly string[]): void {
  for (const directory of directories) {
    try {
      rmdirSync(directory);
    } catch {
      return;
    }
  }
}
