import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { describe, expect, it } from "vitest";

const path = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/*
 * A few of the random histories and a thin share of the fault matrix, on the built package (`pnpm build`). The full runs
 * are by hand: `node tests/backup-identity/histories.mjs packages/storage/dist <first seed> <count>`,
 * `node tests/backup-identity/matrix.mjs packages/storage/dist` and `node tests/backup-identity/run-mutants.mjs`.
 */
describe("pre-upgrade backups through random histories (#676, #667, #665)", () => {
  it("keeps the rules after every step", () => {
    const run = spawnSync(
      process.execPath,
      [path("../backup-identity/histories.mjs"), path("../../packages/storage/dist"), "9000", "5"],
      { encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split("\n").at(-1)!), run.stdout).toMatchObject({ histories: 5, failures: 0 });
  }, 180_000);

  it("removes and changes no backup in an upgrade that ends at any step before its commit", () => {
    const run = spawnSync(
      process.execPath,
      [path("../backup-identity/matrix.mjs"), path("../../packages/storage/dist"), "0/499"],
      { encoding: "utf8" },
    );
    expect(run.status, run.stdout + run.stderr).toBe(0);
    expect(JSON.parse(run.stdout.trim().split("\n").at(-1)!), run.stdout).toMatchObject({ bad: 0 });
  }, 180_000);
});
