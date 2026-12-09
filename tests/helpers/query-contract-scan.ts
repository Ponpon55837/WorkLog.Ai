import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export interface QueryContractCounts {
  offset: number;
  selectStar: number;
  orCursors: number;
  windows: string[];
}

const OFFSET_PATTERN = /\bOFFSET\s+(?:\?|\d|\$)/gi;
const SELECT_STAR_PATTERN = /\bSELECT\s+(?:DISTINCT\s+)?\*|\b[A-Za-z_]\w*\.\*(?=\s*(?:,|\s+FROM\b))/gi;
// A cursor written as `x < ? OR (x = ? AND ...)` has no single bound on its leading column, so whether the walk seeks
// to the cursor or reads a branch per index is left to the planner statistics (docs/architecture.md,
// "資料庫沒有規劃器統計"). The bounded form is `x <= ? AND (x < ? OR ...)`; `query/keyset.ts` builds the generic one.
const OR_CURSOR_PATTERN = /([A-Za-z_][\w.]*)\s*[<>]=?\s*(?:\?|\$\{[^}]*\})\s+OR\s+\(?\s*\1\s*=\s*(?:\?|\$\{[^}]*\})/g;
const LIMIT_CONSTANT_PATTERN = /\bLIMIT\s+(?:\$\{([A-Z][A-Z0-9_]*)\}|(\d{2,}|[2-9])\b)/g;

function stripComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    // The registry quotes SQL text as data; it is not a query.
    return entry.name.endsWith(".ts") && entry.name !== "window-registry.ts" ? [path] : [];
  });
}

export function scanQueryContract(repositoryRoot: string): Map<string, QueryContractCounts> {
  const sourceRoot = join(repositoryRoot, "packages", "storage", "src");
  const result = new Map<string, QueryContractCounts>();
  for (const file of sourceFiles(sourceRoot).sort()) {
    const text = stripComments(readFileSync(file, "utf8"));
    const windows = [...text.matchAll(LIMIT_CONSTANT_PATTERN)].map((match) => match[1] ?? `LIMIT ${match[2]}`).sort();
    const counts = {
      offset: [...text.matchAll(OFFSET_PATTERN)].length,
      selectStar: [...text.matchAll(SELECT_STAR_PATTERN)].length,
      orCursors: [...text.matchAll(OR_CURSOR_PATTERN)].length,
      windows,
    };
    if (counts.offset > 0 || counts.selectStar > 0 || counts.orCursors > 0 || windows.length > 0) {
      result.set(relative(repositoryRoot, file).split("\\").join("/"), counts);
    }
  }
  return result;
}
