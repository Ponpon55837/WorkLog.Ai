import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export interface QueryContractCounts {
  offset: number;
  selectStar: number;
  windows: string[];
}

const OFFSET_PATTERN = /\bOFFSET\s+(?:\?|\d|\$)/gi;
const SELECT_STAR_PATTERN = /\bSELECT\s+(?:DISTINCT\s+)?\*|\b[A-Za-z_]\w*\.\*(?=\s*(?:,|\s+FROM\b))/gi;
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
      windows,
    };
    if (counts.offset > 0 || counts.selectStar > 0 || windows.length > 0) {
      result.set(relative(repositoryRoot, file).split("\\").join("/"), counts);
    }
  }
  return result;
}
