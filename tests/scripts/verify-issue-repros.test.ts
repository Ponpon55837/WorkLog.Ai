// `verify-issue-repros.mjs --phase-end <n>` and `equivalence/run.mjs --phase-end=<n>`: a phase cannot end while a
// reproduction of it (or of an earlier one), or a pending entry of the equivalence ledger, is still open. The commands are
// the closing step of a phase (docs/testing.md), run by hand, so nothing else executes them. The refusal comes before
// anything is built, so it is judged here on a manifest and a ledger the test writes itself: with none open the real
// command goes on to build the base version, which is no smoke test, and the repository's own manifest may have none.
import { cpSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { phaseEnded } from "../../packages/storage/bench/lib/work-gates.mjs";
import { spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function symlinkTo(target: string) {
  const link = join(temporaryRoot(), "link");
  symlinkSync(target, link, "junction");
  return link;
}

function temporaryRoot() {
  const root = makeTemporaryDirectory("wi-phase-end-");
  directories.push(root);
  return root;
}

describe("verify-issue-repros --phase-end", () => {
  const entry = (issue: number, phase: number, status?: string) => ({
    issue,
    phase,
    kind: "test",
    file: `tests/redesign/fixed/issue-${issue}.test.ts`,
    name: `#${issue}: a reproduction`,
    ...(status === undefined ? {} : { status }),
  });

  // The script finds the repository from its own path: a copy of it, and the modules it imports, in a root of its own.
  function run(manifest: unknown[], phaseEnd: number) {
    const root = temporaryRoot();
    mkdirSync(join(root, "scripts"));
    mkdirSync(join(root, "packages/storage/bench/equivalence"), { recursive: true });
    mkdirSync(join(root, "tests/redesign"), { recursive: true });
    copyFileSync(join(repository, "scripts/verify-issue-repros.mjs"), join(root, "scripts/verify-issue-repros.mjs"));
    copyFileSync(
      join(repository, "packages/storage/bench/equivalence/prepare-base.mjs"),
      join(root, "packages/storage/bench/equivalence/prepare-base.mjs"),
    );
    copyFileSync(join(repository, "scripts/main-module.mjs"), join(root, "scripts/main-module.mjs"));
    writeFileSync(join(root, "tests/redesign/issue-repros.json"), JSON.stringify(manifest));
    return spawnBounded(process.execPath, [
      join(root, "scripts/verify-issue-repros.mjs"),
      "--phase-end",
      String(phaseEnd),
    ]);
  }

  const manifest = [entry(101, 1, "open"), entry(102, 2, "open"), entry(103, 1), entry(104, 3, "open")];

  it("lists each open reproduction up to the phase, says how many, and exits 1", commands(2), () => {
    const first = run(manifest, 1);
    expect(first.status).toBe(1);
    expect(first.stdout).toBe("#101: still open\n");
    expect(first.stderr).toBe("Phase 1 cannot end: 1 reproductions are still open.\n");
    const second = run(manifest, 2);
    expect(second.status).toBe(1);
    expect(second.stdout).toBe("#101: still open\n#102: still open\n");
    expect(second.stderr).toBe("Phase 2 cannot end: 2 reproductions are still open.\n");
  });
});

describe("equivalence/run.mjs --phase-end", () => {
  const pending = (phase: number, isPending: boolean) => ({
    allowed: ["old_dropped"],
    issue: "#659",
    why: "a fixture entry",
    exact: { W: {}, S: {}, M: {} },
    phase,
    pending: isPending,
  });

  // The harness reads its ledger from its own directory: a copy of the bench directory (and the module that tells it
  // it was started), with a ledger the test writes. `behindSymlink` starts it by a path through a symlinked directory.
  function run(ledger: Record<string, unknown>, phaseEnd: number, behindSymlink = false) {
    const root = temporaryRoot();
    const bench = join(root, "packages/storage/bench");
    cpSync(join(repository, "packages/storage/bench"), bench, { recursive: true });
    mkdirSync(join(root, "scripts"));
    copyFileSync(join(repository, "scripts/main-module.mjs"), join(root, "scripts/main-module.mjs"));
    writeFileSync(join(bench, "equivalence/expected-differences.json"), JSON.stringify(ledger));
    const start = behindSymlink ? join(symlinkTo(root), "packages/storage/bench") : bench;
    return spawnBounded(process.execPath, [join(start, "equivalence/run.mjs"), `--phase-end=${phaseEnd}`]);
  }

  const ledger = { alpha: pending(1, true), beta: pending(2, true), gamma: pending(1, false) };

  it("lists each pending entry up to the phase, says how many, and exits 1", commands(2), () => {
    const first = run(ledger, 1);
    expect(first.status).toBe(1);
    expect(first.stdout).toBe("  alpha: ledger entry is still pending\n");
    expect(first.stderr).toBe("Phase 1 cannot end: 1 ledger entries are still pending.\n");
    const second = run(ledger, 2);
    expect(second.status).toBe(1);
    expect(second.stdout).toBe("  alpha: ledger entry is still pending\n  beta: ledger entry is still pending\n");
    expect(second.stderr).toBe("Phase 2 cannot end: 2 ledger entries are still pending.\n");
  });

  // RT4-H1: the macOS temp directory is behind a symlink; the command ran nothing there and exited 0.
  it("says the same when it is started through a symlinked directory", () => {
    const linked = run(ledger, 1, true);
    expect(linked.status).toBe(1);
    expect(linked.stdout).toBe("  alpha: ledger entry is still pending\n");
    expect(linked.stderr).toBe("Phase 1 cannot end: 1 ledger entries are still pending.\n");
  });
});

// The two commands above are run by hand, so a phase could end (CURRENT_PHASE) with nobody having run them.
describe("the phase in progress", () => {
  interface Reproduction {
    file: string;
    phase: number;
    status?: string;
  }
  const outlived = (reproductions: Reproduction[], current?: number) =>
    reproductions
      .filter(({ phase, status }) => status === "open" && phaseEnded(phase, current) !== undefined)
      .map(({ file }) => file);
  const read = (path: string) => JSON.parse(readFileSync(join(repository, path), "utf8")) as unknown;

  it("leaves no reproduction of an ended phase open", () => {
    const reproductions = read("tests/redesign/issue-repros.json") as Reproduction[];
    expect(outlived(reproductions)).toEqual([]);
    expect(
      outlived(
        [
          { file: "a", phase: 3, status: "open" },
          { file: "b", phase: 3 },
        ],
        4,
      ),
    ).toEqual(["a"]);
  });

  it("leaves no pending difference of an ended phase", () => {
    const ledger = read("packages/storage/bench/equivalence/expected-differences.json") as Record<
      string,
      { phase?: number; pending?: boolean }
    >;
    const pending = Object.entries(ledger).filter(([, { phase, pending: left }]) => left && phaseEnded(phase!));
    expect(pending.map(([name]) => name)).toEqual([]);
  });
});
