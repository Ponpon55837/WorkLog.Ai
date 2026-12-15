// `verify-issue-repros.mjs --phase-end <n>`: a phase cannot end while a reproduction of it (or of an earlier one) is
// still open. The command is the closing step of a phase (docs/testing.md), run by hand, so nothing else executes it.
// The refusal comes before anything is built, so it is judged here on the manifest of the repository.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../../scripts/verify-issue-repros.mjs", import.meta.url));
const manifest = JSON.parse(readFileSync(new URL("../redesign/issue-repros.json", import.meta.url), "utf8")) as Array<{
  issue: number;
  phase: number;
  status?: string;
}>;

describe("verify-issue-repros --phase-end", () => {
  it("lists each open reproduction up to the phase, says how many, and exits 1", (context) => {
    const open = manifest.filter((entry) => entry.status === "open");
    // With none open the command goes on to build the base version, which is no smoke test.
    if (open.length === 0) context.skip();
    const last = Math.max(...open.map((entry) => entry.phase));
    const run = spawnSync(process.execPath, [script, "--phase-end", String(last)], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(run.stdout.trim().split("\n")).toEqual(open.map((entry) => `#${entry.issue}: still open`));
    expect(run.stderr).toBe(`Phase ${last} cannot end: ${open.length} reproductions are still open.\n`);
  });
});
