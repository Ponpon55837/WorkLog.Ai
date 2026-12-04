// The base check of work-baseline.json against the red team's bypasses of round 1 (#659, F3): a second push, a rename,
// a deleted measure, a pending mark and a drift inside the band each passed; each now fails here.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkWorkBaseline } from "../../scripts/check-work-baseline.mjs";

const script = fileURLToPath(new URL("../../scripts/check-work-baseline.mjs", import.meta.url));
const values = { executions: 10, rows: 40, bytes: 900, vmSteps: 5000, changes: 0, appliesToUnits: 0 };
const base = { cases: { search: values } };
const clock = { version: "1.7.28", today: "2026-12-04" };
const pending = { reason: "re-record with the timeline stream", issue: "#659", until: "1.8.0" };
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function head(change: Record<string, unknown>, raised?: unknown[]) {
  return { cases: { search: { ...values, ...change, ...(raised ? { raised } : {}) } } };
}

function check(from: unknown, to: unknown) {
  return checkWorkBaseline(from, to, clock);
}

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "wi-work-baseline-"));
  directories.push(directory);
  return directory;
}

describe("check-work-baseline", () => {
  it("refuses a raise without a raised entry, as a hand edit would leave it", async () => {
    expect(await check(base, head({ executions: 11 }))).toEqual([
      expect.stringContaining("search: executions raised 10 -> 11 without a raised entry"),
    ]);
  });

  it("accepts a raise with a matching entry, and refuses one whose from, to, issue or reason do not match", async () => {
    const entry = { measure: "vmSteps", from: 5000, to: 12000, issue: "#659", reason: "K2-like check triggers" };
    expect(await check(base, head({ vmSteps: 12000 }, [entry]))).toEqual([]);
    for (const wrong of [{ from: 4000 }, { to: 11000 }, { issue: "659" }, { reason: " " }]) {
      expect(await check(base, head({ vmSteps: 12000 }, [{ ...entry, ...wrong }]))).toHaveLength(1);
    }
    // An entry the base already had does not explain a second raise.
    const again = head({ vmSteps: 20000 }, [entry]);
    expect(await check(head({ vmSteps: 12000 }, [entry]), again)).toHaveLength(1);
  });

  it("allows a new case, a lowered value and a value inside the tolerance without a reason", async () => {
    const added = { cases: { ...base.cases, recall: { executions: 99, rows: 1, bytes: 1, vmSteps: 1 } } };
    expect(await check(base, added)).toEqual([]);
    expect(await check(base, head({ executions: 3, vmSteps: 100 }))).toEqual([]);
    expect(await check(base, head({ vmSteps: 5100 }))).toEqual([]);
  });

  it("refuses a renamed case whose raise has no reason, and a case that leaves without a retired record", async () => {
    const renamed = { cases: { "search (renamed)": { ...values, vmSteps: 15000 } } };
    expect(await check(base, renamed)).toEqual([expect.stringContaining("search: in the base baseline but gone")]);
    const record = { name: "search", issue: "#659", reason: "split by query kind", renamedTo: "search (renamed)" };
    expect(await check(base, { ...renamed, retired: [record] })).toEqual([
      expect.stringContaining("search (renamed) (renamed from search): vmSteps raised 5000 -> 15000"),
    ]);
    const explained = { measure: "vmSteps", from: 5000, to: 15000, issue: "#659", reason: "now reads every kind" };
    const withRaise = { cases: { "search (renamed)": { ...renamed.cases["search (renamed)"], raised: [explained] } } };
    expect(await check(base, { ...withRaise, retired: [record] })).toEqual([]);
    const { renamedTo: _renamedTo, ...removal } = record;
    expect(await check(base, { cases: {}, retired: [removal] })).toEqual([]);
    expect(await check(base, { cases: {}, retired: [{ ...removal, issue: "later" }] })).toHaveLength(2);
    expect(await check(base, { ...base, retired: [removal] })).toEqual([
      expect.stringContaining("search: listed in retired but still in the baseline"),
    ]);
  });

  it("refuses a measure that disappears from a case", async () => {
    const { vmSteps: _vmSteps, ...withoutSteps } = values;
    expect(await check(base, { cases: { search: withoutSteps } })).toEqual([
      expect.stringContaining("search: vmSteps is in the base baseline but gone from the head"),
    ]);
  });

  it("refuses a pending mark without a reason, issue or deadline, one past its deadline, and one hiding a raise", async () => {
    expect(await check(base, head({ pending }))).toEqual([]);
    for (const wrong of [
      "re-record later, #1",
      { ...pending, issue: "#x" },
      { ...pending, reason: "" },
      { ...pending, until: undefined },
      { ...pending, until: "soon" },
    ]) {
      expect(await check(base, head({ pending: wrong })), JSON.stringify(wrong)).toHaveLength(1);
    }
    expect(await checkWorkBaseline(base, head({ pending }), { ...clock, version: "1.8.0" })).toEqual([
      expect.stringContaining("search: pending ended at 1.8.0"),
    ]);
    const dated = { ...pending, until: "2026-12-03" };
    expect(await check(base, head({ pending: dated }))).toEqual([expect.stringContaining("pending ended")]);
    expect(await check(base, head({ pending: { ...dated, until: "2026-12-04" } }))).toEqual([]);
    expect(await check(base, head({ pending, vmSteps: 15000 }))).toEqual([
      expect.stringContaining("search: vmSteps raised 5000 -> 15000"),
    ]);
  });

  it("compares with the merge base, so a second push does not make the first one's raise its own base", () => {
    const repo = temporaryDirectory();
    const file = join(repo, "packages/storage/bench/work-baseline.json");
    mkdirSync(join(repo, "packages/storage/bench"), { recursive: true });
    writeFileSync(join(repo, "package.json"), JSON.stringify({ version: "1.7.28" }));
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: repo,
        encoding: "utf8",
      });
    git("init", "-q", "-b", "integration");
    writeFileSync(file, JSON.stringify(base));
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "stream");
    writeFileSync(file, JSON.stringify(head({ vmSteps: 15000 })));
    git("commit", "-q", "-am", "push A: raise without a reason");
    writeFileSync(join(repo, "other.txt"), "b");
    git("add", ".");
    git("commit", "-q", "-m", "push B");
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [script, "--repo", repo, ...args], { encoding: "utf8" });
    expect(run("--base", "HEAD~1").status).toBe(0);
    const merged = run("--merge-base-with", "integration");
    expect(merged.status).toBe(1);
    expect(merged.stderr).toContain("vmSteps raised 5000 -> 15000");
  });

  it("exits non-zero from the command line on a raise without a reason", () => {
    const directory = temporaryDirectory();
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
