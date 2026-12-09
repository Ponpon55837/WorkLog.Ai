import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// `CROSS JOIN` fixes only the order of the loops, not how the joined table is read: without a named index the
// planner statistics still choose between its indexes, or a scan of it once per outer row (docs/architecture.md,
// "資料庫沒有規劃器統計"). So the table a `CROSS JOIN` joins is one of:
// - a table through a named index, `${throughIndex(index, alias)}` or `${perTrackedProject(index, alias)}`, or a module
//   constant that is exactly one;
// - a table read by its rowid, `${byRowid(table, alias)}`, or a row's tracked project, `${TRACKED_PROJECT_OF(projectId)}`
//   (a named index);
// - `json_each(...)`, a bound list, which has no index to choose;
// - a common table expression the file defines (`name AS (`), which has no index either.
const CROSS_JOIN = /\bCROSS\s+JOIN\s+/g;
const NAMED = /^\$\{(throughIndex|perTrackedProject|byRowid|TRACKED_PROJECT_OF)\(/;
const LIST = /^json_each\(/;
const CONSTANT = /^\$\{([A-Za-z_]\w*)\}/;

/** Drops `//` and JSDoc lines, which quote SQL as prose. */
function stripComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

/** The joined text of each `CROSS JOIN` in `source` whose table is not read through a named index. */
export function unnamedCrossJoins(source: string): string[] {
  const text = stripComments(source);
  const named = new Set([...text.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*=\s*throughIndex\(/g)].map((match) => match[1]!));
  const tableExpressions = new Set(
    [...text.matchAll(/\b([A-Za-z_]\w*)\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/g)].map((match) => match[1]!),
  );
  return [...text.matchAll(CROSS_JOIN)]
    .map((match) => text.slice(match.index + match[0].length))
    .filter((joined) => {
      if (NAMED.test(joined) || LIST.test(joined)) return false;
      if (tableExpressions.has(/^([A-Za-z_]\w*)\b/.exec(joined)?.[1] ?? "")) return false;
      const constant = CONSTANT.exec(joined)?.[1];
      return constant === undefined || !named.has(constant);
    })
    .map((joined) => joined.split("\n")[0]!.trim().slice(0, 60));
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** Each storage source file with an unnamed `CROSS JOIN`, and the joined text of each one. */
export function scanCrossJoins(repositoryRoot: string): Array<{ file: string; joined: string }> {
  const sourceRoot = join(repositoryRoot, "packages", "storage", "src");
  return sourceFiles(sourceRoot)
    .sort()
    .flatMap((file) =>
      unnamedCrossJoins(readFileSync(file, "utf8")).map((joined) => ({
        file: relative(repositoryRoot, file).split("\\").join("/"),
        joined,
      })),
    );
}
