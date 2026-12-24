import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scanQueryContract, type QueryContractCounts } from "../helpers/query-contract-scan.js";

interface AllowlistEntry {
  offset?: { count: number; reason: string };
  selectStar?: { count: number; reason: string };
  orCursors?: { count: number; reason: string };
  windows?: { constants: string[]; reason: string; registry?: string[]; displayCaps?: string[] };
}

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const allowlist = JSON.parse(
  readFileSync(join(repositoryRoot, "tests", "storage", "fixtures", "query-contract-allowlist.json"), "utf8"),
) as Record<string, AllowlistEntry>;

function expected(file: string): QueryContractCounts {
  const entry = allowlist[file];
  return {
    offset: entry?.offset?.count ?? 0,
    selectStar: entry?.selectStar?.count ?? 0,
    orCursors: entry?.orCursors?.count ?? 0,
    windows: [...(entry?.windows?.constants ?? [])].sort(),
  };
}

describe("query contract inventory", () => {
  it("allows no new OFFSET, list SELECT *, unbounded OR cursor or window constant in packages/storage/src, and no stale allowance", () => {
    const found = scanQueryContract(repositoryRoot);
    const files = [...new Set([...found.keys(), ...Object.keys(allowlist)])].sort();
    const problems: string[] = [];
    for (const file of files) {
      const actual = found.get(file) ?? { offset: 0, selectStar: 0, orCursors: 0, windows: [] };
      const allowed = expected(file);
      for (const key of ["offset", "selectStar", "orCursors"] as const) {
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

  // An entry of a file that is gone, or that allows nothing, matches the scan of a file that holds nothing: green.
  it("lists only files that exist and still hold what they are allowed", () => {
    expect(scanQueryContract(repositoryRoot).size).toBeGreaterThan(0);
    const stale: string[] = [];
    for (const [file, entry] of Object.entries(allowlist)) {
      if (!existsSync(join(repositoryRoot, file))) stale.push(`${file}: no such file`);
      const held = [entry.offset?.count, entry.selectStar?.count, entry.orCursors?.count];
      const parts = [...held, entry.windows?.constants.length].filter((count) => count !== undefined);
      if (parts.length === 0 || parts.includes(0)) stale.push(`${file}: allows nothing`);
    }
    expect(stale).toEqual([]);
  });

  it("gives every allowance a reason", () => {
    for (const [file, entry] of Object.entries(allowlist)) {
      for (const part of [entry.offset, entry.selectStar, entry.orCursors, entry.windows]) {
        if (part) expect(part.reason.trim().length, file).toBeGreaterThan(10);
      }
    }
  });
});
