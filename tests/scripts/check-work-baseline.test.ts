// The history check of work-baseline.json and the known violations' ceilings against the red team's bypasses (#659):
// round 1 (F3) a second push, a rename, a deleted measure, a pending mark and a drift inside the band; round 2 (H1) a
// merge base without the file, (M2) an unbounded pending mark and (M4) a hand-raised ceiling. Each passed; each fails
// here.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readBaseline } from "../../packages/storage/bench/lib/work-baseline.mjs";
import {
  compareToBaseline,
  knownCeilingProblems,
  ledgerProblems,
  readKnownViolations,
  toleranceBand,
} from "../../packages/storage/bench/lib/work-gates.mjs";
import { checkWorkBaseline } from "../../scripts/check-work-baseline.mjs";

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
    write(repo, CEILINGS, known({ M: { "no-stats": ceiling } }));
    repo.commit("base");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, CEILINGS, known({ M: { "no-stats": { ...ceiling, vmSteps: 90000 } } }));
    repo.commit("hand-raise a ceiling");
    const raised = repo.check("--merge-base-with", "integration");
    expect(raised.status).toBe(1);
    expect(raised.stderr).toContain("sessions.list (growth) at M (no-stats): vmSteps raised 36159 -> 90000");
    const record = {
      tier: "M",
      state: "no-stats",
      measure: "vmSteps",
      from: 36159,
      to: 90000,
      issue: "#659",
      reason: "x",
    };
    write(repo, CEILINGS, known({ M: { "no-stats": { ...ceiling, vmSteps: 90000 } } }, [record]));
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
    const repo = stream(CEILINGS, known({ M: { "no-stats": ceiling } }));
    const raised = entry({ M: { "no-stats": { ...ceiling, vmSteps: 900000 } } });
    write(repo, CEILINGS, { "sessions.list": [raised, entry({ M: { "no-stats": ceiling } })] });
    repo.commit("add a duplicate entry first");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("sessions.list (growth): listed twice");
    expect(() => readKnownViolations(JSON.stringify({ "sessions.list": [raised, raised] }))).toThrow(/listed twice/);
  });

  it("remove and re-add: a known violation that leaves and comes back higher (red team round 3, B2)", () => {
    const repo = stream(CEILINGS, known({ M: { "no-stats": ceiling } }));
    write(repo, CEILINGS, {});
    repo.commit("the violation is fixed");
    write(repo, CEILINGS, known({ M: { "no-stats": { ...ceiling, vmSteps: 900000 } } }));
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
    const ceilings = stream(CEILINGS, known({ M: { "no-stats": ceiling } }));
    const raise = { tier: "M", state: "no-stats", ...record(36159, 90000) };
    write(ceilings, CEILINGS, known({ M: { "no-stats": { ...ceiling, vmSteps: 90000 } } }, [raise]));
    ceilings.commit("raise with a record");
    write(ceilings, CEILINGS, known({ M: { "no-stats": { ...ceiling, vmSteps: 90000 } } }));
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
    const problems = ledgerProblems("ceilings", [], growth({ M: { "no-stats": { ...ceiling, vmSteps: value } } }));
    expect(problems).toEqual([expect.stringContaining("vmSteps: ")]);
    expect(problems[0]).toContain("is not a count");
  });

  it("H1: a raised record whose to is a string is refused, in either file", async () => {
    // {from: 5000, to: "5100"} read as +100 and allowed vmSteps up to 5,100,152 (P3).
    expect(await check(base, head({ vmSteps: 5100 }, [raise(5000, "5100")]))).toEqual([
      expect.stringContaining('to: "5100" is not a count'),
    ]);
    const known = growth(
      { M: { "no-stats": ceiling } },
      {
        raised: [{ tier: "M", state: "no-stats", ...raise(36159, "36200") }],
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
      const known = JSON.stringify(growth({ M: { "no-stats": { ...ceiling, vmSteps: value } } }));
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
    const quoted = growth({ M: { "no-stats": { ...ceiling, vmSteps: "36159" } } })["sessions.list"][0];
    expect(() =>
      knownCeilingProblems("sessions.list", quoted as never, "M", () => ({ statements: 4, vmSteps: 30_000_000 })),
    ).toThrow(/is not a count/);
  });

  it("H1: a malformed value pushed earlier is read as the number it spelled, so fixing it at the head passes", () => {
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: "3000" }, [raise(5000, "5100")]));
    repo.commit("quoted, by mistake");
    expect(verdict(repo).status).toBe(1);
    write(repo, BASELINE, head({ vmSteps: 3000 }, [raise(5000, 5100)]));
    repo.commit("numbers again");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
    // The quoted 3000 still set the floor.
    write(repo, BASELINE, head({ vmSteps: 5000 }, [raise(5000, 5100)]));
    repo.commit("back up");
    expect(verdict(repo).output).toContain("vmSteps raised 3000 -> 5000");
  });

  it("L6: a ceiling holds only the measures its gate compares, and the others leave with their records", () => {
    expect(ledgerProblems("ceilings", [], growth({ M: { "no-stats": { ...ceiling, bytes: 3000 } } }))).toEqual([
      expect.stringContaining("bytes is not compared by the growth gate"),
    ]);
    const repo = repository("integration");
    write(repo, CEILINGS, {
      "sessions.list": [
        { ...growth({ M: { "no-stats": { ...ceiling, rows: 20, bytes: 3000 } } })["sessions.list"][0] },
      ],
    });
    repo.commit("base, before round 5");
    repo.git("checkout", "-q", "-b", "stream");
    write(repo, CEILINGS, {
      "sessions.list": [
        {
          ...growth({ M: { "no-stats": { ...ceiling, rows: 20, bytes: 3100 } } })["sessions.list"][0],
          raised: [{ tier: "M", state: "no-stats", ...raise(3000, 3100, "bytes") }],
        },
      ],
    });
    repo.commit("a bytes raise no gate reads, recorded");
    write(repo, CEILINGS, growth({ M: { "no-stats": ceiling } }));
    repo.commit("drop what the growth gate does not compare");
    expect(verdict(repo)).toEqual({ status: 0, output: expect.stringContaining("all carry a record") });
  });

  it("M1: read-budget-known-growth.json is a ledger like the scale bench's", () => {
    const repo = stream(GROWTH, growth({ 400: { "no-stats": ceiling, analyzed: ceiling } }));
    write(repo, GROWTH, growth({ 400: { "no-stats": { ...ceiling, vmSteps: 3_615_900 }, analyzed: ceiling } }));
    repo.commit("a 100x ceiling at 400 Sessions");
    const run = verdict(repo);
    expect(run.status).toBe(1);
    expect(run.output).toContain("read-budget-known-growth.json at HEAD: sessions.list (growth) at 400 (no-stats)");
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
    const { note: _note, ...bare } = growth({ M: { "no-stats": ceiling } })["sessions.list"][0];
    for (const entry of [bare, { ...bare, note: " " }, { ...bare, note: "why", issue: undefined }])
      expect(() => readKnownViolations(JSON.stringify({ "sessions.list": [entry] }))).toThrow(/needs an issue/);
    const repo = stream(CEILINGS, {});
    write(repo, CEILINGS, { "sessions.list": [bare] });
    repo.commit("a new exemption without a word");
    expect(verdict(repo).output).toContain("needs an issue");
  });

  it("L3: a merge that took the higher side names the record that carries it, and that record passes", () => {
    // The branch lowered 5000 to 3000; main raised it to 6000 with a record; the merge took main's file; the bench
    // measures 3600. The tools compare with the file's 6000 and write nothing, so the record is written by hand.
    const repo = stream(BASELINE, base);
    write(repo, BASELINE, head({ vmSteps: 3000 }));
    repo.commit("branch: less work");
    repo.git("checkout", "-q", "integration");
    write(repo, BASELINE, head({ vmSteps: 6000 }, [raise(5000, 6000)]));
    repo.commit("hotfix: more work, recorded");
    repo.git("checkout", "-q", "stream");
    repo.git("merge", "-q", "--no-edit", "-X", "theirs", "integration");
    write(repo, BASELINE, head({ vmSteps: 3600 }, [raise(5000, 6000)]));
    repo.commit("measured after the merge");
    const run = verdict(repo);
    expect(run.output).toContain(
      'add {"measure":"vmSteps","from":3000,"to":3600,"issue":"#n","reason":"<why>"} to its raised list',
    );
    write(repo, BASELINE, head({ vmSteps: 3600 }, [raise(5000, 6000), raise(3000, 3600)]));
    repo.commit("the record the message named");
    expect(verdict(repo).status).toBe(0);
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

// A fixture change is recorded apart from product changes, under one reason prefix, so a product raise cannot hide in
// it (red team gates round 4, L5): a fixture-root record moves only bytes or appliesTo units, by a whole multiple of
// the root's change in length, as its reason says.
describe("the fixture-root records as committed", () => {
  const FIXTURE_ROOT = /^fixture-root: root (\d+) -> (\d+) characters; difference = (\d+) x (\d+)\./;
  const committed = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

  function fixtureRecordProblems(records: Array<{ measure: string; from: number; to: number; reason: string }>) {
    return records
      .filter((record) => record.reason.startsWith("fixture-root:"))
      .flatMap((record) => {
        const match = FIXTURE_ROOT.exec(record.reason);
        if (!match) return [`${JSON.stringify(record)}: the reason does not state the root lengths and the multiple`];
        const [, before, after, times, delta] = match.map(Number);
        const problems = [];
        if (!["bytes", "appliesToUnits"].includes(record.measure)) problems.push("moves another measure");
        if (Math.abs(after! - before!) !== delta) problems.push(`the step ${delta} is not ${after} - ${before}`);
        if (record.to - record.from !== times! * delta!)
          problems.push(`${record.to - record.from} is not ${times} x ${delta}`);
        return problems.map((problem) => `${JSON.stringify(record)}: ${problem}`);
      });
  }

  it("checks the rule itself", () => {
    const reason = (text: string) => `fixture-root: root 20 -> 128 characters; difference = ${text}. why`;
    expect(fixtureRecordProblems([{ measure: "bytes", from: 100, to: 316, reason: reason("2 x 108") }])).toEqual([]);
    expect(fixtureRecordProblems([{ measure: "rows", from: 100, to: 316, reason: reason("2 x 108") }])).toHaveLength(1);
    expect(fixtureRecordProblems([{ measure: "bytes", from: 100, to: 317, reason: reason("2 x 108") }])).toHaveLength(
      1,
    );
    expect(
      fixtureRecordProblems([{ measure: "bytes", from: 100, to: 316, reason: "fixture-root: longer" }]),
    ).toHaveLength(1);
  });

  it("holds for every record of the three files", () => {
    const baseline = readBaseline(fileURLToPath(new URL(`../../${BASELINE}`, import.meta.url)));
    const records = [
      ...Object.values(baseline.cases ?? {}).flatMap((entry) => entry.raised ?? []),
      ...[CEILINGS, GROWTH].flatMap((path) =>
        Object.values(readKnownViolations(committed(path))).flatMap((entries) =>
          entries.flatMap((entry) => entry.raised ?? []),
        ),
      ),
    ];
    expect(records.filter((record) => record.reason.startsWith("fixture-root:")).length).toBeGreaterThan(0);
    expect(fixtureRecordProblems(records)).toEqual([]);
  });
});
