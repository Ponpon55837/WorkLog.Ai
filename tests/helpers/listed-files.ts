import { readdirSync } from "node:fs";

/*
 * A list of file names in a test is only a check while each name is a file: valid ⟺ L ⊆ F, where F is every file under
 * the directory, subfolders included, written with `/`. A moved or renamed file must turn the test red, not empty it.
 */
export function pathsUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .sort();
}

/** L \ F: the listed names that name no file. */
export function notIn(listed: Iterable<string>, files: Iterable<string>): string[] {
  const present = new Set(files);
  return [...listed].filter((name) => !present.has(name));
}
