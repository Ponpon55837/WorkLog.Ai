import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkWorkBaseline } from "../../scripts/check-work-baseline.mjs";

const script = fileURLToPath(new URL("../../scripts/check-work-baseline.mjs", import.meta.url));
const base = { cases: { search: { executions: 10, rows: 40, bytes: 900, vmSteps: 5000, appliesToUnits: 0 } } };
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function head(change: Record<string, unknown>, raised?: unknown[]) {
  return { cases: { search: { ...base.cases.search, ...change, ...(raised ? { raised } : {}) } } };
}

describe("check-work-baseline", () => {
  it("refuses a raise without a raised entry, as a hand edit would leave it", async () => {
    expect(await checkWorkBaseline(base, head({ executions: 11 }))).toEqual([
      expect.stringContaining("search: executions raised 10 -> 11 without a raised entry"),
    ]);
  });

  it("accepts a raise with a matching entry, and refuses one whose from, to, issue or reason do not match", async () => {
    const entry = { measure: "vmSteps", from: 5000, to: 12000, issue: "#659", reason: "K2-like check triggers" };
    expect(await checkWorkBaseline(base, head({ vmSteps: 12000 }, [entry]))).toEqual([]);
    for (const wrong of [{ from: 4000 }, { to: 11000 }, { issue: "659" }, { reason: " " }]) {
      expect(await checkWorkBaseline(base, head({ vmSteps: 12000 }, [{ ...entry, ...wrong }]))).toHaveLength(1);
    }
    // An entry the base already had does not explain a second raise.
    const again = head({ vmSteps: 20000 }, [entry]);
    expect(await checkWorkBaseline(head({ vmSteps: 12000 }, [entry]), again)).toHaveLength(1);
  });

  it("allows a new case, a lowered value and a value inside the tolerance without a reason", async () => {
    const added = { cases: { ...base.cases, recall: { executions: 99, rows: 1, bytes: 1, vmSteps: 1 } } };
    expect(await checkWorkBaseline(base, added)).toEqual([]);
    expect(await checkWorkBaseline(base, head({ executions: 3, vmSteps: 100 }))).toEqual([]);
    expect(await checkWorkBaseline(base, head({ vmSteps: 5100 }))).toEqual([]);
  });

  it("requires an issue on a case newly marked pending", async () => {
    expect(await checkWorkBaseline(base, head({ pending: "re-record later" }))).toHaveLength(1);
    expect(await checkWorkBaseline(base, head({ pending: "re-record with the timeline stream, #659" }))).toEqual([]);
  });

  it("exits non-zero from the command line on a raise without a reason", () => {
    const directory = mkdtempSync(join(tmpdir(), "wi-work-baseline-"));
    directories.push(directory);
    writeFileSync(join(directory, "base.json"), JSON.stringify(base));
    writeFileSync(join(directory, "head.json"), JSON.stringify(head({ rows: 41 })));
    const run = (headFile: string) =>
      spawnSync(process.execPath, [script, "--base-file", join(directory, "base.json"), "--head-file", headFile], {
        encoding: "utf8",
      });
    const failed = run(join(directory, "head.json"));
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("rows raised 40 -> 41");
    expect(run(join(directory, "base.json")).status).toBe(0);
  });
});
