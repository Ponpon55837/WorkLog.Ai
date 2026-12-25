import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyAgentSetupPlan, createAgentSetupPlan, keptUnits } from "@work-intelligence/agent-setup";
import { folderBlockingWrites } from "../../packages/agent-setup/src/files.js";
import { createFixture, removeFixtures } from "./fixture.js";

const locked: string[] = [];

/** Permission bits say nothing on Windows, where an ACL entry that denies creating does. */
function lock(folder: string): void {
  if (process.platform === "win32") {
    execFileSync("icacls", [folder, "/deny", `${userInfo().username}:(WD,AD)`], { stdio: "ignore" });
  } else chmodSync(folder, 0o555);
  locked.push(folder);
}

afterEach(() => {
  for (const folder of locked.splice(0)) {
    if (process.platform === "win32") {
      execFileSync("icacls", [folder, "/remove:d", userInfo().username], { stdio: "ignore" });
    } else chmodSync(folder, 0o755);
  }
  removeFixtures();
});

// Root writes into any folder, so there is nothing to see.
describe.skipIf(process.getuid?.() === 0)("a folder that cannot be written", () => {
  it.each([
    [".claude", ["claudeSkill", "claude-code"]],
    [".codex", ["codexLegacySkill", "codex"]],
    [".agents", ["codexSkill"]],
  ])("holds back only the units inside %s", (name, units) => {
    const fixture = createFixture();
    const folder = join(fixture.options.homeDirectory, name);
    mkdirSync(folder, { recursive: true });
    lock(folder);

    const plan = createAgentSetupPlan(fixture.options);

    expect(plan.conflicts).toEqual([]);
    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(units);
    expect(keptUnits(plan)[0]!.conflicts.join()).toContain("無法寫入");
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(existsSync(fixture.paths.manifest)).toBe(true);
  });

  it("is one that cannot be entered, though it can be written to", () => {
    const fixture = createFixture();
    const folder = join(fixture.temporaryRoot, "closed");
    mkdirSync(folder);
    if (process.platform === "win32") lock(folder);
    else {
      chmodSync(folder, 0o666);
      locked.push(folder);
    }

    expect(folderBlockingWrites(folder)).toBe(folder);
  });

  it("holds back a removal too", () => {
    const fixture = createFixture();
    expect(applyAgentSetupPlan(createAgentSetupPlan(fixture.options)).applied).toBe(true);
    const folder = join(fixture.options.homeDirectory, ".agents", "skills", "work-intelligence");
    lock(folder);

    const removal = createAgentSetupPlan(fixture.options, "uninstall");

    expect(keptUnits(removal).map((unit) => unit.id)).toEqual(["codexSkill"]);
    expect(applyAgentSetupPlan(removal).applied).toBe(true);
    rmSync(fixture.paths.codexConfig, { force: true });
  });
});

describe("something in the way of a folder", () => {
  it("holds back only the units behind a link that leads nowhere", () => {
    const fixture = createFixture();
    const folder = join(fixture.options.homeDirectory, ".codex");
    rmSync(folder, { recursive: true });
    // A junction needs no privilege on Windows, where a folder symlink does.
    symlinkSync(join(fixture.temporaryRoot, "nowhere"), folder, "junction");

    const plan = createAgentSetupPlan(fixture.options);

    expect(keptUnits(plan).map((unit) => unit.id)).toEqual(["codexLegacySkill", "codex"]);
    for (const unit of keptUnits(plan))
      expect(unit.conflicts.join()).toContain(`資料夾 ${join("~", ".codex")} 無法寫入`);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(existsSync(fixture.paths.claudeSettings)).toBe(true);
  });

  it("is not a folder to write in when it is a file, even an executable one", () => {
    const fixture = createFixture();
    const file = join(fixture.temporaryRoot, "tool");
    writeFileSync(file, "", { mode: 0o755 });

    expect(folderBlockingWrites(join(file, "inside"))).toBe(file);
  });
});
