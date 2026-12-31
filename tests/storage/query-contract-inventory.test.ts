import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scanQueryContract, type QueryContractCounts } from "../helpers/query-contract-scan.js";

interface AllowlistEntry {
  offset?: { count: number; reason: string };
  orCursors?: { count: number; reason: string };
  windows?: { constants: string[]; reason: string; registry?: string[]; displayCaps?: string[] };
}

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const allowlist = JSON.parse(
  readFileSync(join(repositoryRoot, "tests", "storage", "fixtures", "query-contract-allowlist.json"), "utf8"),
) as Record<string, AllowlistEntry>;

/** Product reads of `session_links` go through query/link-candidates.ts; each other file is here for its own reason. */
const SESSION_LINK_FILES = [
  "database-schema.ts", // index definitions
  "first-versions.ts", // the columns of a first count
  "project-data-difference-fields.ts", // names the columns a person chooses by, per table
  "project-data-difference-marks.ts", // names a listed link by its two Sessions
  "project-data-export-preview.ts", // counts the links an export leaves out
  "project-data-export-rows.ts", // the export copies the table
  "project-data-fields.ts", // classifies the table's columns
  "project-data-import-parents.ts", // the import planner reads the rows it is about to write
  "project-data-references.ts", // the parents of a row
  "project-data-transfer.ts", // the import writes the table
  "project-deletion-service.ts", // counts and deletes the rows of a project
  "query/link-candidates.ts",
  "query/thread-starts.ts", // counts and lists the threads from the ends of their links
  "schema-migrations.ts",
  "session-deletion-service.ts", // counts the rows of a Session it deletes
  "session-link-merge.ts", // the one read and write of a pair's row
  "session-record-service.ts", // names the outcome `session_links_page`
  "version-rank.ts", // the columns that version a row
];

function expected(file: string): QueryContractCounts {
  const entry = allowlist[file];
  return {
    offset: entry?.offset?.count ?? 0,
    orCursors: entry?.orCursors?.count ?? 0,
    windows: [...(entry?.windows?.constants ?? [])].sort(),
  };
}

describe("query contract inventory", () => {
  it("allows no new OFFSET, unbounded OR cursor or window constant in packages/storage/src, and no stale allowance", () => {
    const found = scanQueryContract(repositoryRoot);
    const files = [...new Set([...found.keys(), ...Object.keys(allowlist)])].sort();
    const problems: string[] = [];
    for (const file of files) {
      const actual = found.get(file) ?? { offset: 0, orCursors: 0, windows: [] };
      const allowed = expected(file);
      for (const key of ["offset", "orCursors"] as const) {
        if (actual[key] > allowed[key]) problems.push(`${file}: ${key} rose from ${allowed[key]} to ${actual[key]}`);
        if (actual[key] < allowed[key])
          problems.push(`${file}: ${key} fell from ${allowed[key]} to ${actual[key]}; lower the allowlist`);
      }
      if (JSON.stringify(actual.windows) !== JSON.stringify(allowed.windows)) {
        problems.push(
          `${file}: windows are ${JSON.stringify(actual.windows)}, allowlist says ${JSON.stringify(allowed.windows)}`,
        );
      }
    }
    expect(problems).toEqual([]);
  });

  it("names session_links only in the files listed here", () => {
    const source = join(repositoryRoot, "packages", "storage", "src");
    const found = readdirSync(source, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && readFileSync(join(source, file), "utf8").includes("session_links"))
      .map((file) => file.replaceAll("\\", "/"))
      .sort();
    expect(found).toEqual(SESSION_LINK_FILES);
  });

  it("gives every allowance a reason", () => {
    for (const [file, entry] of Object.entries(allowlist)) {
      for (const part of [entry.offset, entry.orCursors, entry.windows]) {
        if (part) expect(part.reason.trim().length, file).toBeGreaterThan(10);
      }
    }
  });
});
