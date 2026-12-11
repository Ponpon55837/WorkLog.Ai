// The history check of work-baseline.json and the known violations' ceilings against the red team's bypasses (#659):
// round 1 (F3) a second push, a rename, a deleted measure, a pending mark and a drift inside the band; round 2 (H1) a
// merge base without the file, (M2) an unbounded pending mark and (M4) a hand-raised ceiling. Each passed; each fails
// here.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readBaseline } from "../../packages/storage/bench/lib/work-baseline.mjs";
import {
  compareToBaseline,
  knownCeilingProblems,
  ledgerProblems,
  readKnownViolations,
  toleranceBand,
} from "../../packages/storage/bench/lib/work-gates.mjs";
import { checkWorkBaseline } from "../../scripts/check-work-baseline.mjs";

// Each test spawns git and node many times; no outcome depends on time. On the Windows runners several tests take
// 2.5-3.3 s, half or more of vitest's 5 s default, and one run slowed by the runner took 7.4 s and failed (red team
// gates round 5), so the limit is set to stop only a hung process.
vi.setConfig({ testTimeout: 30_000 });

const script = fileURLToPath(new URL("../../scripts/check-work-baseline.mjs", import.meta.url));
const values = { executions: 10, rows: 40, bytes: 900, vmSteps: 5000, changes: 0, appliesToUnits: 0 };
const base = { cases: { search: values } };
const clock = { version: "1.7.28" };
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

const BASELINE = "packages/storage/bench/work-baseline.json";
const CEILINGS = "packages/storage/bench/scale-known-violations.json";
const GROWTH = "packages/storage/bench/read-budget-known-growth.json";

function write(repo: { root: string }, path: string, content: unknown) {
  mkdirSync(dirname(join(repo.root, path)), { recursive: true });
  writeFileSync(join(repo.root, path), typeof content === "string" ? content : JSON.stringify(content));
}

/** A temporary git repository on `branch`, with the package.json version the pending deadlines read. */
function repository(branch: string) {
  const root = temporaryDirectory();
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  git("init", "-q", "-b", branch);
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "1.7.28" }));
  return {
    root,
    git,
    commit(message: string) {
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", message);
    },
    check: (...args: string[]) => spawnSync(process.execPath, [script, "--repo", root, ...args], { encoding: "utf8" }),
  };
}

function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "wi-work-baseline-"));
  directories.push(directory);
  return directory;
}

describe("check-work-baseline", () => {
  it("refuses a raise without a raised entry, as a hand edit would leave it", async () => {
    expect(await check(base, head({ executions: 11 }))).toEqual([
      expect.stringContaining(
        "search: executions raised 10 -> 11 (10 at base, its lowest value since the merge base) without raised entries",
      ),
    ]);
  });

  it("accepts a raise with a matching entry, and refuses one whose from, to, issue or reason do not match", async () => {
    const entry = { measure: "vmSteps", from: 5000, to: 12000, issue: "#659", reason: "K2-like check triggers" };
    expect(await check(base, head({ vmSteps: 12000 }, [entry]))).toEqual([]);
    // A from below the floor carries the value too (red team gates round 5, M1); one above the floor's band does not.
    expect(await check(base, head({ vmSteps: 12000 }, [{ ...entry, from: 4000 }]))).toEqual([]);
    for (const wrong of [{ from: 6000 }, { to: 11000 }, { issue: "659" }, { reason: " " }]) {
      expect(await check(base, head({ vmSteps: 12000 }, [{ ...entry, ...wrong }]))).toHaveLength(1);
    }
    // An entry the base already had does not explain a second raise.
    const again = head({ vmSteps: 20000 }, [entry]);
    expect(await check(head({ vmSteps: 12000 }, [entry]), again)).toHaveLength(1);
  });

  it("allows a new case and a value inside the tolerance without a reason", async () => {
    const added = { cases: { ...base.cases, recall: { executions: 99, rows: 1, bytes: 1, vmSteps: 1 } } };
    expect(await check(base, added)).toEqual([]);
    expect(await check(base, head({ vmSteps: 5100 }))).toEqual([]);
    expect(await check(base, head({ vmSteps: 4900 }))).toEqual([]);
  });

  // #699 card 3c: a value below its band is a change like one above it. One row fewer passed in silence, and a vrf1
  // review had to match the statements by hand to find that it was a read no longer needed, not a result lost.
  it("refuses a lowering without a lowered entry, and accepts one with a matching entry", async () => {
    const fewer = head({ rows: 39 });
    expect(await check(base, fewer)).toEqual([
      expect.stringContaining(
        "search: rows lowered 40 -> 39 (40 at base, its highest value since the merge base) without lowered entries",
      ),
    ]);
    const lower = { measure: "rows", from: 40, to: 39, issue: "#699", reason: "one project row read no more" };
    expect(await check(base, { cases: { search: { ...fewer.cases.search, lowered: [lower] } } })).toEqual([]);
    // The mirror of a raise's record: a from above the ceiling carries the value too; one below the ceiling's band, a
    // to above the value, or a record without an issue or a reason does not.
    const steps = { ...lower, measure: "vmSteps", from: 5000, to: 3000 };
    const lowerSteps = (record: object) => ({
      cases: { search: { ...head({ vmSteps: 3000 }).cases.search, lowered: [{ ...steps, ...record }] } },
    });
    expect(await check(base, lowerSteps({}))).toEqual([]);
    expect(await check(base, lowerSteps({ from: 6000 }))).toEqual([]);
    for (const wrong of [{ from: 4000 }, { to: 4000 }, { issue: "699" }, { reason: " " }])
      expect(await check(base, lowerSteps(wrong))).toHaveLength(1);
    // The list says which way the value moved: a raised entry carries no lowering, and a lowered entry must go down.
    expect(await check(base, head({ rows: 39 }, [{ ...lower, from: 39, to: 40 }]))).toEqual([
      expect.stringContaining("rows lowered 40 -> 39"),
    ]);
    expect(await check(base, lowerSteps({ to: 6000 }))).toEqual([expect.stringContaining("from must be above to")]);
  });

  it("refuses a renamed case whose raise has no reason, and a case that leaves without a retired record", async () => {
    const renamed = { cases: { "search (renamed)": { ...values, vmSteps: 15000 } } };
    expect(await check(base, renamed)).toEqual([
      expect.stringContaining("search: in the history but gone from the head"),
    ]);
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

  it("keeps a rename whose new name retired later, and refuses one naming no case", async () => {
    const rename = { name: "search", issue: "#659", reason: "split by query kind", renamedTo: "search (text)" };
    const renamed = { cases: { "search (text)": values }, retired: [rename] };
    expect(await check(renamed, renamed)).toEqual([]);
    const gone = { name: "search (text)", issue: "#659", reason: "the second measurement is gone" };
    expect(await check(renamed, { cases: {}, retired: [rename, gone] })).toEqual([]);
    expect(await check(base, { cases: {}, retired: [rename] })).toEqual([
      expect.stringContaining('search: renamed to "search (text)", which is neither in the baseline nor retired'),
    ]);
  });

  it("refuses a measure that disappears from a case", async () => {
    const { vmSteps: _vmSteps, ...withoutSteps } = values;
    expect(await check(base, { cases: { search: withoutSteps } })).toEqual([
      expect.stringContaining("search: vmSteps is in the history (base) but gone from the head"),
    ]);
  });

  it("refuses a pending mark without a reason, issue or release deadline, one past it, and one hiding a raise", async () => {
    expect(await check(base, head({ pending }))).toEqual([]);
    for (const wrong of [
      "re-record later, #1",
      { ...pending, issue: "#x" },
      { ...pending, reason: "" },
      { ...pending, until: undefined },
      { ...pending, until: "soon" },
      { ...pending, until: "2026-12-31" },
    ]) {
      expect(await check(base, head({ pending: wrong })), JSON.stringify(wrong)).toHaveLength(1);
    }
    expect(await checkWorkBaseline(base, head({ pending }), { ...clock, version: "1.8.0" })).toEqual([
      expect.stringContaining("search: pending ended at 1.8.0"),
    ]);
    expect(await check(base, head({ pending, vmSteps: 15000 }))).toEqual([
      expect.stringContaining("search: vmSteps raised 5000 -> 15000"),
    ]);
  });

  it("bounds a pending mark by the next minor release (red team round 2, M2)", async () => {
    // A mark until 2099 switched the case off for good; --check then skipped it, so plant B's 3.4x VM steps passed.
    expect(await check(base, head({ pending: { ...pending, until: "2099.1.0" } }))).toEqual([
      expect.stringContaining("outlives the next minor release 1.8.0"),
    ]);
    expect(await check(base, head({ pending: { ...pending, until: "1.9.0" } }))).toHaveLength(1);
    expect(await check(base, head({ pending: { ...pending, until: "1.7.30" } }))).toEqual([]);
    expect(
      await checkWorkBaseline(base, head({ pending: { ...pending, until: "1.9.0" } }), { version: "1.8.3" }),
    ).toEqual([]);
  });

  it("checks the integration branch, whose merge base with main has no baseline (red team round 2, H1)", () => {
    const repo = repository("main");
    repo.commit("main before the gates");
    repo.git("checkout", "-q", "-b", "claude/backend-redesign-1.8");
    write(repo, BASELINE, { cases: { "getFileHistory (3 paths)": { ...values, vmSteps: 56115 } } });
    repo.commit("integrate the gates stream");
    write(repo, BASELINE, { cases: { "getFileHistory (3 paths)": { ...values, vmSteps: 189118 } } });
    repo.commit("integrate another stream: raise without a record");
    // ci.yml: a push to claude/backend-redesign-1.8 compares with main.
    const run = repo.check("--merge-base-with", "main");
    expect(run.status, run.stdout + run.stderr).toBe(1);
    expect(run.stderr).toContain("vmSteps raised 56115 -> 189118");
  });

  it("lets a record added later explain a raise pushed without one", () => {
    const repo = repository("integration");
    write(repo, BASELINE, base);
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("raise without a record");
    expect(repo.check("--merge-base-with", "integration").status).toBe(1);
    const record = { measure: "vmSteps", from: 5000, to: 15000, issue: "#659", reason: "reads every kind now" };
    write(repo, BASELINE, head({ vmSteps: 15000 }, [record]));
    repo.commit("record the raise");
    expect(repo.check("--merge-base-with", "integration").status).toBe(0);
  });

  it("checks the known violations' ceilings the same way (red team round 2, M4)", () => {
    const ceiling = { statements: 4, vmSteps: 36159 };
    const known = (at: unknown, raised?: unknown[]) => ({
      "sessions.list": [{ gate: "growth", phase: 3, issue: "#659", note: "count", at, ...(raised ? { raised } : {}) }],
    });
    const repo = repository("integration");
    write(repo, CEILINGS, known({ M: ceiling }));
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, CEILINGS, known({ M: { ...ceiling, vmSteps: 90000 } }));
    repo.commit("hand-raise a ceiling");
    const raised = repo.check("--merge-base-with", "integration");
    expect(raised.status).toBe(1);
    expect(raised.stderr).toContain("sessions.list (growth) at M: vmSteps raised 36159 -> 90000");
    const record = {
      tier: "M",
      measure: "vmSteps",
      from: 36159,
      to: 90000,
      issue: "#659",
      reason: "x",
    };
    write(repo, CEILINGS, known({ M: { ...ceiling, vmSteps: 90000 } }, [record]));
    repo.commit("record it");
    expect(repo.check("--merge-base-with", "integration").status).toBe(0);
    // A tier cannot leave an entry that stays (it could come back higher); a whole entry can leave (its gate applies).
    write(repo, CEILINGS, known({}, [record]));
    repo.commit("drop the M ceiling");
    expect(repo.check("--merge-base-with", "integration").stderr).toContain("gone from the head");
    // The head is what the bench reads: once the whole entry leaves, the tier dropped on the way no longer matters.
    write(repo, CEILINGS, {});
    repo.commit("the violation is fixed");
    expect(repo.check("--merge-base-with", "integration").status).toBe(0);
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

// Every shape a history can take between the merge base and HEAD, one test each (round 4). The rule they prove
// (lib/work-gates.mjs, ledgerProblems): the head is judged against every version since the merge base, a key against
// its lowest value anywhere in it, and raised and retired entries are append-only. Rounds 2 and 3 each compared one
// shape (two endpoints; each commit against its parents), and the red team found the shape each one missed (round 3:
// a duplicate entry, a removal and re-add, a retire and revive, a deleted record: tests/scripts history B1 to B4).
describe("the record files' history, every shape", () => {
  const record = (from: number, to: number, reason = "reads every kind now") => ({
    measure: "vmSteps",
    from,
    to,
    issue: "#659",
    reason,
  });
  const ceiling = { statements: 4, vmSteps: 36159 };
  const entry = (at: unknown, raised?: unknown[]) => ({
    gate: "growth",
    phase: 3,
    issue: "#659",
    note: "the page total counts every Session",
    at,
    ...(raised ? { raised } : {}),
  });
  const known = (at: unknown, raised?: unknown[]) => ({ "sessions.list": [entry(at, raised)] });

  /** A repository with `content` at `path` on `integration` and a stream branch checked out. */
  function stream(path: string, content: unknown) {
    const repo = repository("integration");
    write(repo, path, content);
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    return repo;
  }

  function verdict(repo: ReturnType<typeof repository>, ...args: string[]) {
    const run = repo.check(...(args.length > 0 ? args : ["--merge-base-with", "integration"]));
    return { status: run.status, output: run.stdout + run.stderr };
  }

  it("two pushes: the second push's base is not the first one's raise", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("push A: raise without a reason");
    write(repo, "other.txt", "b");
    repo.commit("push B");
    expect(verdict(repo, "--base", "HEAD~1").status).toBe(0);
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("vmSteps raised 5000 -> 15000");
  });

  it("merge conflict resolution: a raise made while merging is judged like any other", () => {
    const repo = stream(BASELINE, base);
    write(repo, "stream.txt", "work");
    repo.commit("stream work");
    repo.git("checkout", "-q", "integration");
    write(repo, BASELINE, { cases: { ...base.cases, recall: values } });
    repo.commit("integration adds a case");
    repo.git("checkout", "-q", "stream");
    repo.git("merge", "-q", "--no-commit", "integration");
    write(repo, BASELINE, { cases: { search: { ...values, rows: 80 }, recall: values } });
    repo.commit("merge integration, raising search while resolving");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("search: rows raised 40 -> 80");
  });

  it("side-branch merge: a raise without a record brought in by a merge, even one TREESAME to the side", () => {
    const repo = stream(BASELINE, base);
    repo.git("checkout", "-q", "-b", "side", "integration");
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("side raises without a record");
    repo.git("checkout", "-q", "stream");
    write(repo, "x.txt", "1");
    repo.commit("stream work");
    repo.git("merge", "-q", "--no-edit", "-X", "theirs", "side");
    expect(verdict(repo).status).toBe(1);
  });

  it("deleted file: every case leaves without a retired entry", () => {
    const repo = stream(BASELINE, base);
    repo.git("rm", "-q", BASELINE);
    repo.commit("delete the baseline");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("search: in the history but gone from the head");
  });

  it("renamed file: the old path is deleted, so its cases leave without a retired entry", () => {
    const repo = stream(BASELINE, base);
    repo.git("mv", BASELINE, "packages/storage/bench/work-baseline-v2.json");
    repo.commit("rename the baseline");
    expect(verdict(repo).status).toBe(1);
  });

  it("shallow checkout: without the merge base the check fails instead of passing", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("raise");
    write(repo, "x.txt", "1");
    repo.commit("more");
    const clone = temporaryDirectory();
    execFileSync("git", ["clone", "-q", "--depth", "1", "--no-single-branch", `file://${repo.root}`, clone]);
    const run = spawnSync(process.execPath, [script, "--repo", clone, "--merge-base-with", "origin/integration"], {
      encoding: "utf8",
    });
    expect(run.status, run.stdout + run.stderr).not.toBe(0);
    const pushed = spawnSync(process.execPath, [script, "--repo", clone, "--base", "HEAD^1"], { encoding: "utf8" });
    expect(pushed.status, pushed.stdout + pushed.stderr).not.toBe(0);
  });

  it("squash: a branch squashed into one commit is judged by what the commit holds", () => {
    const repo = stream(BASELINE, base);
    repo.git("checkout", "-q", "-b", "side");
    write(repo, BASELINE, head({ vmSteps: 15000 }, [record(5000, 15000)]));
    repo.commit("raise with a record");
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("drop the record");
    repo.git("checkout", "-q", "stream");
    repo.git("merge", "-q", "--squash", "side");
    repo.commit("squash");
    expect(verdict(repo).status).toBe(1);
  });

  it("cherry-pick: a raise picked from another branch needs its record like any commit", () => {
    const repo = stream(BASELINE, base);
    repo.git("checkout", "-q", "-b", "side", "integration");
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("side raises without a record");
    const picked = repo.git("rev-parse", "HEAD").trim();
    repo.git("checkout", "-q", "stream");
    repo.git("cherry-pick", picked);
    expect(verdict(repo).status).toBe(1);
  });

  it("duplicates: a known violation listed twice fails the check, the bench and the recorder (red team round 3, H1)", () => {
    const repo = stream(CEILINGS, known({ M: ceiling }));
    const raised = entry({ M: { ...ceiling, vmSteps: 900000 } });
    write(repo, CEILINGS, { "sessions.list": [raised, entry({ M: ceiling })] });
    repo.commit("add a duplicate entry first");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("sessions.list (growth): listed twice");
    expect(() => readKnownViolations(JSON.stringify({ "sessions.list": [raised, raised] }))).toThrow(/listed twice/);
  });

  it("remove and re-add: a known violation that leaves and comes back higher (red team round 3, B2)", () => {
    const repo = stream(CEILINGS, known({ M: ceiling }));
    write(repo, CEILINGS, {});
    repo.commit("the violation is fixed");
    write(repo, CEILINGS, known({ M: { ...ceiling, vmSteps: 900000 } }));
    repo.commit("it is back, with a 25x ceiling");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("vmSteps raised 36159 -> 900000");
  });

  it("retire and revive: a case retired and re-added higher, its retired entry dropped (red team round 3, B3)", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, { cases: {}, retired: [{ name: "search", issue: "#659", reason: "moved" }] });
    repo.commit("retire search");
    write(repo, BASELINE, { cases: { search: { ...values, vmSteps: 500000 } } });
    repo.commit("search is back, 100x");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("retired entries are append-only");
    expect(run.output).toContain("vmSteps raised 5000 -> 500000");
  });

  it("record deletion: a raised entry deleted after its raise, in either file (red team round 3, B4)", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: 15000 }, [record(5000, 15000)]));
    repo.commit("raise with a record");
    expect(verdict(repo).status).toBe(0);
    write(repo, BASELINE, head({ vmSteps: 15000 }));
    repo.commit("drop the record");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("raised entries are append-only");
    // A record is the raise it allows: its reason may be reworded, as long as the raise stays recorded.
    write(repo, BASELINE, head({ vmSteps: 15000 }, [record(5000, 15000, "reads every kind since the search split")]));
    repo.commit("restore the record with a better reason");
    expect(verdict(repo).status).toBe(0);
    const ceilings = stream(CEILINGS, known({ M: ceiling }));
    const raise = { tier: "M", ...record(36159, 90000) };
    write(ceilings, CEILINGS, known({ M: { ...ceiling, vmSteps: 90000 } }, [raise]));
    ceilings.commit("raise with a record");
    write(ceilings, CEILINGS, known({ M: { ...ceiling, vmSteps: 90000 } }));
    ceilings.commit("drop the record");
    expect(verdict(ceilings).status).toBe(1);
  });

  it("lower then raise back: a value lowered on the branch is the floor its next raise is judged from", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: 3000 }));
    repo.commit("less work");
    write(repo, BASELINE, head({ vmSteps: 5000 }));
    repo.commit("back to the merge base's value");
    expect(verdict(repo).output).toContain("vmSteps raised 3000 -> 5000");
    write(repo, BASELINE, head({ vmSteps: 5000 }, [record(3000, 5000, "the lower value skipped a check")]));
    repo.commit("record it");
    expect(verdict(repo).status).toBe(0);
  });

  it("drift: steps inside the band in separate commits cannot add up past it", () => {
    const repo = stream(BASELINE, base);
    for (const vmSteps of [5140, 5280, 5420]) {
      write(repo, BASELINE, head({ vmSteps }));
      repo.commit(`drift to ${vmSteps}`);
    }
    expect(verdict(repo).output).toContain("vmSteps raised 5000 -> 5420");
  });

  it("chained raises: records added in separate commits carry the value step by step", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: 15000 }, [record(5000, 15000)]));
    repo.commit("first raise");
    write(repo, BASELINE, head({ vmSteps: 30000 }, [record(5000, 15000), record(15000, 30000, "and one more")]));
    repo.commit("second raise");
    expect(verdict(repo).status).toBe(0);
    // A record the merge base already had explains nothing new.
    const again = stream(BASELINE, head({ vmSteps: 15000 }, [record(5000, 15000)]));
    write(again, BASELINE, head({ vmSteps: 3000 }, [record(5000, 15000)]));
    again.commit("lower");
    write(again, BASELINE, head({ vmSteps: 15000 }, [record(5000, 15000)]));
    again.commit("back up on the old record");
    expect(verdict(again).status).toBe(1);
  });
});

// Round 5 (red team gates round 4): each passed at a38dbec8.
describe("the record files, round 5", () => {
  const ceiling = { statements: 4, vmSteps: 36159 };
  const growth = (at: unknown, extra: Record<string, unknown> = {}) => ({
    "sessions.list": [
      { gate: "growth", phase: 3, issue: "#659", note: "the page total counts every Session", at, ...extra },
    ],
  });
  const raise = (from: unknown, to: unknown, measure = "vmSteps") => ({
    measure,
    from,
    to,
    issue: "#659",
    reason: "reads every kind now",
  });

  function stream(path: string, content: unknown) {
    const repo = repository("integration");
    write(repo, path, content);
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    return repo;
  }

  function verdict(repo: ReturnType<typeof repository>) {
    const run = repo.check("--merge-base-with", "integration");
    return { status: run.status, output: run.stdout + run.stderr };
  }

  // A quoted number made toleranceBand's `+` concatenate ("5000" + 150 = "5000150"), widening the band 1,000 times in
  // the history check, test:work and the scale bench at once (H1).
  const malformed: Array<[string, unknown]> = [
    ["a quoted number", "5000"],
    ["a fraction", 5000.5],
    ["a negative number", -1],
    ["NaN", Number.NaN],
    ["a one-element list", [5000]],
  ];

  it.each(malformed)("H1: the history check refuses %s as a baseline value", async (_label, value) => {
    expect(await check(base, head({ vmSteps: value }))).toEqual([expect.stringContaining("is not a count")]);
  });

  it.each(malformed)("H1: the history check refuses %s as a ceiling", (_label, value) => {
    const problems = ledgerProblems("ceilings", [], growth({ M: { ...ceiling, vmSteps: value } }));
    expect(problems).toEqual([expect.stringContaining("vmSteps: ")]);
    expect(problems[0]).toContain("is not a count");
  });

  it("H1: a raised record whose to is a string is refused, in either file", async () => {
    // {from: 5000, to: "5100"} read as +100 and allowed vmSteps up to 5,100,152 (P3).
    expect(await check(base, head({ vmSteps: 5100 }, [raise(5000, "5100")]))).toEqual([
      expect.stringContaining('to: "5100" is not a count'),
    ]);
    const known = growth(
      { M: ceiling },
      {
        raised: [{ tier: "M", ...raise(36159, "36200") }],
      },
    );
    expect(ledgerProblems("ceilings", [], known)).toEqual([expect.stringContaining('to: "36200" is not a count')]);
  });

  it("H1: test:work's and the scale bench's readers refuse the same files, and toleranceBand refuses a non-count", () => {
    const directory = temporaryDirectory();
    const path = join(directory, "work-baseline.json");
    for (const [, value] of malformed.filter(([label]) => label !== "NaN")) {
      writeFileSync(path, JSON.stringify(head({ vmSteps: value })));
      expect(() => readBaseline(path), JSON.stringify(value)).toThrow(/is not a count/);
      const known = JSON.stringify(growth({ M: { ...ceiling, vmSteps: value } }));
      expect(() => readKnownViolations(known), JSON.stringify(value)).toThrow(/is not a count/);
    }
    for (const [, value] of malformed)
      expect(() => toleranceBand("vmSteps", value as number), String(value)).toThrow(/is not a count/);
    // The last line of defence, the comparisons themselves (test:work, the bench's ceilings).
    expect(() =>
      compareToBaseline(
        { search: { vmSteps: "5000" as unknown as number } },
        { search: { vmSteps: 4_000_000 } },
        clock,
      ),
    ).toThrow(/is not a count/);
    const quoted = growth({ M: { ...ceiling, vmSteps: "36159" } })["sessions.list"][0];
    expect(() =>
      knownCeilingProblems("sessions.list", quoted as never, "M", { statements: 4, vmSteps: 30_000_000 }),
    ).toThrow(/is not a count/);
  });

  // A mistake pushed once fails at the head and is fixed there: a version that is not JSON is left out, and a value or
  // record that is not a count is not read; at 1df43c6b a version that was not JSON (a syntax error, a BOM) failed the
  // branch until it merged (red team gates round 5, L5).
  it.each([
    ["a quoted number", JSON.stringify(head({ vmSteps: "3000" }, [raise(5000, "5100")]))],
    ["a syntax error", `${JSON.stringify(head({ vmSteps: 3000 }))},`],
    ["a BOM", `\uFEFF${JSON.stringify(head({ vmSteps: 3000 }))}`],
  ])("H1: a version with %s pushed earlier fails at its head only, so fixing it there passes", (_label, text) => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, text);
    repo.commit("malformed, by mistake");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toMatch(/FAIL .*work-baseline\.json at HEAD: (not JSON|search: vmSteps: "3000" is not a count)/);
    // Fixed, and the lowering 5000 -> 3000 it makes carries its record (#699 card 3c).
    write(repo, BASELINE, {
      cases: { search: { ...head({ vmSteps: 3000 }).cases.search, lowered: [raise(5000, 3000)] } },
    });
    repo.commit("fixed");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
    // What is not a count sets no floor; the fixed version does.
    write(repo, BASELINE, {
      cases: { search: { ...head({ vmSteps: 5000 }).cases.search, lowered: [raise(5000, 3000)] } },
    });
    repo.commit("back up");
    expect(verdict(repo).output).toContain("vmSteps raised 3000 -> 5000 (3000 at");
  });

  // #699 card 3c: a ceiling moved down beyond its band is recorded like one moved up, with its tier.
  it("refuses a ceiling lowered without a lowered entry of its tier", () => {
    const history = [{ label: "base", file: growth({ M: ceiling }) }];
    expect(ledgerProblems("ceilings", history, growth({ M: { ...ceiling, vmSteps: 1000 } }))).toEqual([
      expect.stringContaining("sessions.list (growth) at M: vmSteps lowered 36159 -> 1000"),
    ]);
    const lowered = { tier: "M", ...raise(36159, 1000) };
    expect(
      ledgerProblems("ceilings", history, growth({ M: { ...ceiling, vmSteps: 1000 } }, { lowered: [lowered] })),
    ).toEqual([]);
    expect(
      ledgerProblems(
        "ceilings",
        history,
        growth({ M: { ...ceiling, vmSteps: 1000 } }, { lowered: [{ ...lowered, tier: "L" }] }),
      ),
    ).toHaveLength(1);
  });

  it("L6: a ceiling holds only the measures its gate compares, and the others leave with their records", () => {
    expect(ledgerProblems("ceilings", [], growth({ M: { ...ceiling, bytes: 3000 } }))).toEqual([
      expect.stringContaining("bytes is not compared by the growth gate"),
    ]);
    const repo = repository("integration");
    write(repo, CEILINGS, {
      "sessions.list": [{ ...growth({ M: { ...ceiling, rows: 20, bytes: 3000 } })["sessions.list"][0] }],
    });
    repo.commit("base, before round 5");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, CEILINGS, {
      "sessions.list": [
        {
          ...growth({ M: { ...ceiling, rows: 20, bytes: 3100 } })["sessions.list"][0],
          raised: [{ tier: "M", ...raise(3000, 3100, "bytes") }],
        },
      ],
    });
    repo.commit("a bytes raise no gate reads, recorded");
    write(repo, CEILINGS, growth({ M: ceiling }));
    repo.commit("drop what the growth gate does not compare");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
  });

  it("M1: read-budget-known-growth.json is a ledger like the scale bench's", () => {
    const repo = stream(GROWTH, growth({ 400: ceiling }));
    write(repo, GROWTH, growth({ 400: { ...ceiling, vmSteps: 3_615_900 } }));
    repo.commit("a 100x ceiling at 400 Sessions");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("read-budget-known-growth.json at HEAD: sessions.list (growth) at 400");
    expect(run.output).toContain("vmSteps raised 36159 -> 3615900");
  });

  it("L7: a record the merge base already had may go; one added since may not", () => {
    const old = raise(3000, 5000);
    const repo = stream(BASELINE, head({}, [old]));
    write(repo, BASELINE, head({}));
    repo.commit("drop a record from before the merge base");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
    write(repo, BASELINE, head({ vmSteps: 9000 }, [raise(5000, 9000)]));
    repo.commit("a raise with its record");
    write(repo, BASELINE, head({ vmSteps: 9000 }));
    repo.commit("drop it");
    expect(verdict(repo).output).toContain("raised entries are append-only");
  });

  it("L1: a rename cannot carry the merge base's old record over to explain a raise", () => {
    const repo = stream(BASELINE, head({}, [raise(3000, 5000)]));
    write(repo, BASELINE, head({ vmSteps: 3000 }, [raise(3000, 5000)]));
    repo.commit("less work");
    write(repo, BASELINE, {
      cases: { "search (text)": { ...values, raised: [raise(3000, 5000)] } },
      retired: [{ name: "search", renamedTo: "search (text)", issue: "#659", reason: "split by query kind" }],
    });
    repo.commit("rename, back up on the old record");
    expect(verdict(repo).output).toContain("search (text) (renamed from search): vmSteps raised 3000 -> 5000");
  });

  it("L2: a known violation without an issue or a note is refused", () => {
    const { note: _note, ...bare } = growth({ M: ceiling })["sessions.list"][0];
    for (const entry of [bare, { ...bare, note: " " }, { ...bare, note: "why", issue: undefined }])
      expect(() => readKnownViolations(JSON.stringify({ "sessions.list": [entry] }))).toThrow(/needs an issue/);
    const repo = stream(CEILINGS, {});
    write(repo, CEILINGS, { "sessions.list": [bare] });
    repo.commit("a new exemption without a word");
    expect(verdict(repo).output).toContain("needs an issue");
  });

  it("L3: onlyAt names a tier the entry bounds", () => {
    const entry = { ...growth({ M: ceiling, L: ceiling })["sessions.list"][0] };
    expect(() => readKnownViolations(JSON.stringify({ "sessions.list": [{ ...entry, onlyAt: "L" }] }))).not.toThrow();
    for (const onlyAt of ["Z", "toString", 2, ""])
      expect(() => readKnownViolations(JSON.stringify({ "sessions.list": [{ ...entry, onlyAt }] }))).toThrow(
        /onlyAt .* must name a tier of its at/,
      );
  });
});

// Red team gates round 5, M1: a pull request's merge (refs/pull/N/merge, main's head first) and that merge pushed to
// main have the branch's older commits on their other side. Their versions are the state before main's head, not values
// the change lowered; counted as floors, they failed every pull request whose branch touched a record file after main
// raised a value with a record, and the record the message named could not pass (main's head already had it).
describe("a pull request's merge and the merge pushed to main", () => {
  const raise = (from: number, to: number) => ({ measure: "vmSteps", from, to, issue: "#659", reason: "reads more" });
  // Indented, one value a line, so git merges the two sides' edits of different cases without a conflict.
  // The branch lowers recall 5000 -> 3000 with its record (#699 card 3c), and keeps the record from then on.
  const lowered = { measure: "vmSteps", from: 5000, to: 3000, issue: "#699", reason: "reads less" };
  const file = (search: number, recall: number, searchRaised?: unknown[], recallRaised?: unknown[]) =>
    JSON.stringify(
      {
        cases: {
          search: { ...values, vmSteps: search, ...(searchRaised ? { raised: searchRaised } : {}) },
          ...Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`pad ${index}`, values])),
          recall: {
            ...values,
            vmSteps: recall,
            ...(recallRaised ? { raised: recallRaised } : {}),
            ...(recall !== 5000 ? { lowered: [lowered] } : {}),
          },
        },
      },
      null,
      2,
    );

  function setup() {
    const repo = repository("main");
    write(repo, BASELINE, file(5000, 5000));
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "feature");
    write(repo, BASELINE, file(5000, 3000));
    repo.commit("feature: less work in recall");
    repo.git("checkout", "-q", "main");
    write(repo, BASELINE, file(6000, 5000, [raise(5000, 6000)]));
    repo.commit("main: more work in search, recorded");
    return repo;
  }

  /** The pull request's merge as CI checks it out: main's head, the branch merged into it. */
  function merge(repo: ReturnType<typeof repository>) {
    repo.git("checkout", "-q", "--detach", "main");
    repo.git("merge", "-q", "--no-edit", "feature");
    const pr = repo.check("--merge-base-with", "main");
    const pushed = repo.check("--base", "main");
    return { pr: { status: pr.status, output: pr.stdout + pr.stderr }, pushed: pushed.status };
  }

  it("passes a branch that brings no raise", () => {
    const { pr, pushed } = merge(setup());
    expect(pr).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
    expect(pushed).toBe(0);
  });

  /** The branch raises recall from its 3000 to 7000, with `raised` under recall. */
  function raiseOnBranch(repo: ReturnType<typeof repository>, raised?: unknown[]) {
    repo.git("checkout", "-q", "feature");
    write(repo, BASELINE, file(5000, 7000, undefined, raised));
    repo.commit("feature: more work in recall");
  }

  it("still judges a raise the branch brings, naming the record that carries it", () => {
    const repo = setup();
    raiseOnBranch(repo);
    // The branch's own check floors at its 3000; the merge at main's 5000.
    expect(repo.check("--merge-base-with", "main").stderr).toContain("recall: vmSteps raised 3000 -> 7000 (3000 at");
    const failed = merge(repo);
    expect(failed.pr.status).toBe(1);
    expect(failed.pr.output).toContain("recall: vmSteps raised 5000 -> 7000 (5000 at");
    expect(failed.pr.output).toContain('add {"measure":"vmSteps","from":5000,"to":7000,"issue":"#n","reason":"<why>"}');
    expect(failed.pushed).toBe(1);
  });

  it.each([
    [3000, 0],
    [5000, 1],
  ])("the record from %i passes the merge's checks; the branch's own check exits %i", (from, branchStatus) => {
    const repo = setup();
    raiseOnBranch(repo, [raise(from, 7000)]);
    expect(repo.check("--merge-base-with", "main").status).toBe(branchStatus);
    const fixed = merge(repo);
    expect(fixed.pr).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
    expect(fixed.pushed).toBe(0);
  });
});

// ci.yml's step for a push to main, run as CI runs it, with a stand-in for the check that prints its arguments.
describe("the main push's base (red team gates round 4, L4)", () => {
  const ci = readFileSync(fileURLToPath(new URL("../../.github/workflows/ci.yml", import.meta.url)), "utf8");
  const step = ci.slice(ci.indexOf("- name: Work baseline and ceiling changes carry a record"));
  const run = step
    .slice(step.indexOf("run: |") + "run: |".length)
    .split("\n")
    .slice(1)
    .filter((line, index, lines) =>
      lines.slice(0, index + 1).every((earlier) => earlier.trim() === "" || earlier.startsWith("          ")),
    )
    .map((line) => line.slice(10))
    .join("\n");

  function pushToMain(before: (repo: ReturnType<typeof repository>) => string) {
    const repo = repository("main");
    write(repo, "scripts/check-work-baseline.mjs", "console.log(process.argv.slice(2).join(' '));");
    repo.commit("one");
    const value = before(repo);
    const result = spawnSync("bash", ["-e", "-c", run], {
      cwd: repo.root,
      encoding: "utf8",
      env: { ...process.env, EVENT: "push", REF_NAME: "main", BASE_REF: "", BEFORE: value },
    });
    expect(result.status, result.stderr).toBe(0);
    return { args: result.stdout.trim(), rev: (ref: string) => repo.git("rev-parse", ref).trim() };
  }

  it("checks every commit of a push from the commit before it", () => {
    const pushed = pushToMain((repo) => {
      const before = repo.git("rev-parse", "HEAD").trim();
      repo.commit("two");
      repo.commit("three");
      return before;
    });
    expect(pushed.args).toBe(`--base ${pushed.rev("HEAD~2")}`);
  });

  it("falls back to the first parent for a new branch, and checks a force push from where the heads meet", () => {
    const created = pushToMain((repo) => {
      repo.commit("two");
      return "0000000000000000000000000000000000000000";
    });
    expect(created.args).toBe("--base HEAD^1");
    const forced = pushToMain((repo) => {
      repo.commit("two");
      const old = repo.git("rev-parse", "HEAD").trim();
      repo.git("reset", "-q", "--hard", "HEAD^");
      repo.commit("two, rewritten");
      repo.commit("three");
      return old;
    });
    expect(forced.args).toBe(`--base ${forced.rev("HEAD~2")}`);
  });
});

// Red team gates round 6, H1: at 5b1595b8 a version the current rules refuse was left out whole, so a rule added
// later dropped the versions written before it, the merge base's among them, and with it the floor and the base's
// records; a base its readers refused let the next push raise anything. Each of these passed there.
describe("the history as it was (red team gates round 6, H1)", () => {
  const raise = (from: number, to: number) => ({
    tier: "M",
    measure: "vmSteps",
    from,
    to,
    issue: "#659",
    reason: "reads every kind now",
  });
  /** One growth entry with `onlyAt: "L"`; without `at.L` it is what the rules allowed before round 6's L3. */
  const known = (vmSteps: number, { withL = true, raised }: { withL?: boolean; raised?: unknown[] } = {}) => ({
    "sessions.list": [
      {
        gate: "growth",
        phase: 3,
        issue: "#659",
        note: "the page total counts every Session",
        onlyAt: "L",
        at: {
          M: { statements: 2, vmSteps },
          ...(withL ? { L: { statements: 2, vmSteps: 20000 } } : {}),
        },
        ...(raised ? { raised } : {}),
      },
    ],
  });

  function stream(content: unknown) {
    const repo = repository("integration");
    write(repo, CEILINGS, content);
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    return repo;
  }

  function verdict(repo: ReturnType<typeof repository>, ...args: string[]) {
    const run = repo.check(...(args.length > 0 ? args : ["--merge-base-with", "integration"]));
    return { status: run.status, output: run.stdout + run.stderr };
  }

  it("D1: a commit that meets a new rule cannot raise a value the base held under the old one", () => {
    const repo = stream(known(1000, { withL: false }));
    write(repo, CEILINGS, known(9000));
    repo.commit("add at.L, and raise M nine times");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("sessions.list (growth) at M: vmSteps raised 1000 -> 9000");
  });

  it("D2: a record the base had under the old rule explains no raise", () => {
    const repo = stream(known(1000, { withL: false, raised: [raise(1000, 9000)] }));
    write(repo, CEILINGS, known(9000, { raised: [raise(1000, 9000)] }));
    repo.commit("raise on the base's record");
    expect(verdict(repo).output).toContain("vmSteps raised 1000 -> 9000");
  });

  it("C1: a base that is not JSON fails, so the push that fixes it cannot raise", () => {
    const repo = repository("main");
    write(repo, BASELINE, { cases: { X: values, Y: values } });
    repo.commit("base");
    write(repo, BASELINE, `${JSON.stringify({ cases: { X: values, Y: values } })},`);
    repo.commit("push 1: a syntax error");
    const before = repo.git("rev-parse", "HEAD").trim();
    write(repo, BASELINE, { cases: { X: values, Y: { ...values, vmSteps: 9000 } } });
    repo.commit("push 2: fixed, and Y raised");
    const run = verdict(repo, "--base", before);
    expect(run.status).toBe(1);
    expect(run.output).toContain("the file is not JSON at the base");
    // From the commit before the broken one, the raise is judged as usual; the broken version is left out and counted.
    const earlier = verdict(repo, "--base", "HEAD~2");
    expect(earlier.output).toContain("Y: vmSteps raised 5000 -> 9000");
    // Taking the raise back is a lowering 9000 -> 5000 against the history, recorded like any (#699 card 3c).
    const back = { measure: "vmSteps", from: 9000, to: 5000, issue: "#699", reason: "the raise taken back" };
    write(repo, BASELINE, { cases: { X: values, Y: { ...values, lowered: [back] } } });
    repo.commit("push 2, without the raise");
    expect(verdict(repo, "--base", "HEAD~3")).toEqual({
      status: 0,
      output: expect.stringContaining(", 1 left out as not JSON"),
    });
  });

  it("C2: a quoted value at the base reads as no value, as a key that was not there; other keys keep their floor", () => {
    const repo = repository("main");
    write(repo, BASELINE, { cases: { X: values, Y: values } });
    repo.commit("base");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: "5000" }, Y: values } });
    repo.commit("push 1: X quoted");
    const before = repo.git("rev-parse", "HEAD").trim();
    write(repo, BASELINE, { cases: { X: values, Y: { ...values, vmSteps: 9000 } } });
    repo.commit("push 2: X fixed, and Y raised");
    const run = verdict(repo, "--base", before);
    expect(run.status).toBe(1);
    expect(run.output).not.toContain("X:");
    expect(run.output).toContain("Y: vmSteps raised 5000 -> 9000");
    // In the middle of the history the quoted value is not read, and the lower value beside it is.
    const branch = repository("main");
    write(branch, BASELINE, { cases: { X: values, Y: values } });
    branch.commit("base");
    branch.git("checkout", "-q", "-b", "stream");
    write(branch, BASELINE, { cases: { X: { ...values, vmSteps: "5000" }, Y: { ...values, vmSteps: 3000 } } });
    branch.commit("Y lowered, X quoted by mistake");
    write(branch, BASELINE, { cases: { X: values, Y: values } });
    branch.commit("X fixed, Y back up");
    expect(verdict(branch, "--merge-base-with", "main").output).toContain("Y: vmSteps raised 3000 -> 5000");
  });

  // An older version's record carried a statistics state; it names no row now, so it counts for the whole item.
  it("K1: a record the base had with a field the rules do not know explains no raise; the head cannot drop the field", () => {
    const old = { ...raise(1000, 9000) };
    const repo = stream(known(1000, { withL: false, raised: [old] }));
    write(repo, CEILINGS, known(9000, { raised: [raise(1000, 9000)] }));
    repo.commit("drop the base's record's state, and raise");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("vmSteps raised 1000 -> 9000");
  });

  it("K2: a record the base had with a quoted from explains no raise; the head cannot make it a number", () => {
    const old = { measure: "vmSteps", from: "1000", to: 9000, issue: "#659", reason: "old" };
    const repo = repository("integration");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 1000, raised: [old] } } });
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 9000, raised: [{ ...old, from: 1000 }] } } });
    repo.commit("make from a number, and raise");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("X: vmSteps raised 1000 -> 9000");
  });

  it.each(["1e3", "1000.0", " 1000", "01000", "+1000", "0x3e8", "1000 "])(
    "L1: a base record whose from reads as the number 1000 (%j) explains no raise either",
    (text) => {
      const old = { measure: "vmSteps", from: text, to: 9000, issue: "#659", reason: "old" };
      const repo = repository("integration");
      write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 1000, raised: [old] } } });
      repo.commit("base");
      repo.git("checkout", "-q", "-b", "stream");
      write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 9000, raised: [{ ...old, from: 1000 }] } } });
      repo.commit("make from a number, and raise");
      expect(verdict(repo).output).toContain("X: vmSteps raised 1000 -> 9000");
    },
  );

  it("L1: a base record whose to has a trailing space explains no raise", () => {
    const old = { measure: "vmSteps", from: 1000, to: "9000 ", issue: "#659", reason: "old" };
    const repo = repository("integration");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 1000, raised: [old] } } });
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 9000, raised: [{ ...old, to: 9000 }] } } });
    repo.commit("make to a number, and raise");
    expect(verdict(repo).output).toContain("X: vmSteps raised 1000 -> 9000");
  });

  // Red team gates round 9, L1: a base record whose tier names no row of its item matched nothing, so the head
  // could rewrite it to a row that exists and take it as new. Such a record counts for the whole item.
  it.each([
    ["tier m", { tier: "m" }],
    ["an empty tier", { tier: "" }],
    ["tier XL", { tier: "XL" }],
    ["a statistics state", { state: "analyzed" }],
  ])("L1: a base record with %s names no row, so it explains no raise once the head corrects it", (_name, wrong) => {
    const repo = stream(known(1000, { withL: false, raised: [{ ...raise(1000, 9000), ...wrong }] }));
    write(repo, CEILINGS, known(9000, { raised: [raise(1000, 9000)] }));
    repo.commit("correct the base's record, and raise");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("vmSteps raised 1000 -> 9000");
  });

  // Round 9, L3: a base record whose from the head's rules cannot read as a count is matched loosely (its item and
  // measure), not by guessing which number its text stood for; a missing from, a null and a missing measure the same.
  it.each([
    ["1,000", "1,000"],
    ["1_000", "1_000"],
    ["a full-width number", "１０００"],
    ["1000n", "1000n"],
    ["null", null],
  ])("L3: a base record whose from is %s explains no raise once the head makes it a count", (_name, from) => {
    const old = { measure: "vmSteps", from, to: 9000, issue: "#659", reason: "old" };
    const repo = repository("integration");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 1000, raised: [old] } } });
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 9000, raised: [{ ...old, from: 1000 }] } } });
    repo.commit("make from a number, and raise");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("X: vmSteps raised 1000 -> 9000");
  });

  it.each([
    ["no from", { measure: "vmSteps", to: 9000 }, { measure: "vmSteps", from: 1000, to: 9000 }],
    ["no measure", { from: 1000, to: 9000 }, { measure: "vmSteps", from: 1000, to: 9000 }],
  ])("L3: a base record with %s explains no raise once the head fills it in", (_name, before, after) => {
    const repo = repository("integration");
    const why = { issue: "#659", reason: "old" };
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 1000, raised: [{ ...before, ...why }] } } });
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 9000, raised: [{ ...after, ...why }] } } });
    repo.commit("fill the record in, and raise");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("X: vmSteps raised 1000 -> 9000");
  });

  it("L3: a loosely read base record does not stop another measure's own record from explaining its raise", () => {
    const old = { measure: "vmSteps", from: "1,000", to: 9000, issue: "#659", reason: "old" };
    const repo = repository("integration");
    write(repo, BASELINE, { cases: { X: { ...values, vmSteps: 1000, executions: 10, raised: [old] } } });
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    const own = { measure: "executions", from: 10, to: 30, issue: "#659", reason: "reads more" };
    write(repo, BASELINE, {
      cases: { X: { ...values, vmSteps: 1000, executions: 30, raised: [{ ...old, from: 1000 }, own] } },
    });
    repo.commit("raise executions on its own record");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.not.stringContaining("raised") });
  });

  // Round 9, L2: a base record with no tier counts for the whole item, so the head's own record for another tier with
  // the same numbers is the base's too; the record is written with a from inside the band instead.
  it("L2: a legitimate raise at another tier fails on a record the base had without its tier, and passes with another from", () => {
    const { tier: _tier, ...old } = raise(1000, 9000);
    const at = (l: number) => ({ M: { statements: 2, vmSteps: 9000 }, L: { statements: 2, vmSteps: l } });
    const entry = (l: number, raised: unknown[]) => ({
      "sessions.list": [{ gate: "growth", phase: 3, issue: "#659", note: "n", at: at(l), raised }],
    });
    const repo = stream(entry(1000, [old]));
    const complete = { ...old, tier: "M" };
    write(repo, CEILINGS, entry(9000, [complete, { ...raise(1000, 9000), tier: "L" }]));
    repo.commit("complete the old record, and raise L with the same numbers");
    expect(verdict(repo).output).toContain("at L: vmSteps raised 1000 -> 9000");
    write(repo, CEILINGS, entry(9000, [complete, { ...raise(999, 9000), tier: "L" }]));
    repo.commit("a from inside the band");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.not.stringContaining("raised") });
  });

  // Red team gates round 8, M1: the key of a record had no tier, so a record the base had at one tier
  // made the head's own record at another one, with the same numbers, count as the base's, and a legitimate raise failed.
  const rows = (at: unknown, raised?: unknown[]) => ({
    X: [{ gate: "rows", phase: 2, issue: "#659", note: "n", at, ...(raised ? { raised } : {}) }],
  });
  const scoped = (tier: string, measure: string, from: number, to: number) => ({
    tier,
    measure,
    from,
    to,
    issue: "#659",
    reason: "reads every kind now",
  });

  it("M1: a record the base had at another tier does not fail this tier's own record (executions 4 -> 6)", () => {
    const at = (m: number, l: number) => ({
      M: { statements: m, vmSteps: 100 },
      L: { statements: l, vmSteps: 100 },
    });
    const growth = (statements: [number, number], raised: unknown[]) => ({
      X: [{ gate: "growth", phase: 2, issue: "#659", note: "n", at: at(...statements), raised }],
    });
    const old = scoped("M", "executions", 4, 6);
    const repo = stream(growth([6, 4], [old]));
    write(repo, CEILINGS, growth([6, 6], [old]));
    repo.commit("raise L on M's record");
    expect(verdict(repo).output).toContain("L: executions raised 4 -> 6");
    write(repo, CEILINGS, growth([6, 6], [old, scoped("L", "executions", 4, 6)]));
    repo.commit("record it at L");
    expect(verdict(repo).status).toBe(0);
  });

  it("M1: a record the base had at the same tier still explains nothing", () => {
    const old = scoped("M", "rows", 1000, 9000);
    const repo = stream(rows({ M: { rows: 1000 } }, [old]));
    write(repo, CEILINGS, rows({ M: { rows: 9000 } }, [old]));
    repo.commit("raise on the base's record");
    expect(verdict(repo).output).toContain("rows raised 1000 -> 9000");
  });
});

// Contracts round 3, L5: the ledger keyed a record by measure, from and to, so a merge that raised a case 274 -> 275
// again, for its own reason, after the base's B32 gate had, could not record it: a second 274 -> 275 read as the base's
// and explained nothing, and the record was written from 273 instead. A raised list is a multiset: each record explains
// one raise, and a record may be corrected by narrowing it.
describe("records of one step with their own reasons (contracts round 3, L5)", () => {
  const step = (from: number, to: number, reason: string) => ({
    measure: "executions",
    from,
    to,
    issue: "#659",
    reason,
  });
  const gate = step(10, 11, "each connection runs the node:sqlite gate");
  const merge = step(10, 11, "the merge reads the project by key");
  const version = (label: string, executions: number, raised: unknown[]) => ({
    label,
    file: head({ executions }, raised),
  });

  it("lets a second record of the base's step explain the raise it records, once", () => {
    const history = [version("base", 11, [gate]), version("merge of a lower line", 10, [gate])];
    expect(ledgerProblems("baseline", history, head({ executions: 11 }, [gate, merge]))).toEqual([]);
    // The base's record, reworded or not, is still the base's: it takes one record of its step and explains nothing.
    const reworded = { ...gate, reason: "the gate, said better" };
    for (const raised of [[gate], [reworded], [merge]])
      expect(ledgerProblems("baseline", history, head({ executions: 11 }, raised))).toEqual([
        expect.stringContaining("executions raised 10 -> 11"),
      ]);
    // The same record twice is one raise listed twice, not two.
    expect(ledgerProblems("baseline", history, head({ executions: 11 }, [gate, merge, merge]))).toEqual([
      expect.stringContaining("listed twice"),
    ]);
  });

  it("keeps each record added since the base, and lets one be narrowed but not widened or emptied", () => {
    const wide = step(9, 11, "the merge reads the project by key (written from 9)");
    const history = [version("base", 10, []), version("raise", 11, [gate, wide])];
    const verdict = (raised: unknown[]) => ledgerProblems("baseline", history, head({ executions: 11 }, raised));
    expect(verdict([gate, wide])).toEqual([]);
    expect(verdict([gate, merge])).toEqual([]);
    // The check reads the head as a version too: the narrowed record is the wide one, not a third raise.
    const corrected = [...history, version("correction", 11, [gate, merge])];
    expect(ledgerProblems("baseline", corrected, head({ executions: 11 }, [gate, merge]))).toEqual([]);
    expect(verdict([gate])).toEqual([expect.stringContaining('the raised entry ["executions","9","11"]')]);
    expect(verdict([merge, merge])).toEqual([expect.stringContaining("listed twice")]);
    expect(verdict([gate, step(11, 11, "nothing left")])).toEqual([expect.stringContaining("from must be below to")]);
    const narrowHistory = [version("base", 10, []), version("raise", 11, [gate, merge])];
    expect(ledgerProblems("baseline", narrowHistory, head({ executions: 11 }, [gate, wide]))).toEqual([
      expect.stringContaining('the raised entry ["executions","10","11"]'),
    ]);
  });
});
