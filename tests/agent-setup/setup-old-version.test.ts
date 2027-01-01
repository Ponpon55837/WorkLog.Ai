/**
 * A record of version 3 names a Claude MCP file an older version does not know about. The released v1.7.36 itself is
 * loaded from git to show that it does nothing with such a record. A clone without the tag skips this.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyAgentSetupPlan, createAgentSetupPlan } from "../../packages/agent-setup/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const RELEASED = "v1.7.36";
const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

function git(args: readonly string[]): Buffer {
  return execFileSync("git", ["-C", REPOSITORY, ...args], { stdio: ["ignore", "pipe", "ignore"] });
}

const hasRelease = (() => {
  try {
    git(["rev-parse", "--verify", "--quiet", `${RELEASED}^{commit}`]);
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasRelease)(`${RELEASED} and the record of a setup made with CLAUDE_CONFIG_DIR`, () => {
  // Under the package, so the released sources find the same dependencies.
  const cache = join(REPOSITORY, "packages/agent-setup/node_modules/.cache");
  let extracted: string;
  let root: string;
  let released: typeof import("../../packages/agent-setup/src/index.js");

  beforeAll(async () => {
    mkdirSync(cache, { recursive: true });
    extracted = makeTemporaryDirectory("released-", cache);
    const archive = git(["archive", RELEASED, "packages/agent-setup/src"]);
    execFileSync("tar", ["-x", "-C", extracted], { input: archive });
    released = await import(pathToFileURL(join(extracted, "packages/agent-setup/src/index.ts")).href);
    root = makeTemporaryDirectory("wi-released-");
  });

  afterAll(() => {
    rmSync(extracted, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses to install or remove, and leaves the record and the settings as they are", () => {
    const home = join(root, "home");
    const folder = join(root, "claude");
    mkdirSync(home);
    mkdirSync(folder);
    mkdirSync(join(root, "bin"));
    const skill = join(root, "SKILL.md");
    const shim = join(root, "bin", "work-intelligence-launcher");
    writeFileSync(skill, "# skill\n");
    writeFileSync(shim, "#!/bin/sh\n", { mode: 0o755 });
    const options = {
      homeDirectory: home,
      repositoryRoot: home,
      language: "zh-TW" as const,
      claudeConfigDirectory: folder,
      target: { kind: "launcher" as const, shimPath: shim, skillSourcePath: skill },
    };
    applyAgentSetupPlan(createAgentSetupPlan(options, "install"));
    const record = join(home, ".work-intelligence-agent-setup.json");
    const kept = [record, join(folder, ".claude.json"), join(folder, "settings.json")];
    const before = kept.map((path) => readFileSync(path));
    expect(JSON.parse(before[0]!.toString("utf8"))).toMatchObject({ version: 3 });

    for (const mode of ["install", "uninstall"] as const) {
      const plan = released.createAgentSetupPlan({ ...options, claudeConfigDirectory: undefined }, mode);
      expect(plan.conflicts.join("\n")).toContain("安裝紀錄格式不受支援");
      released.applyAgentSetupPlan(plan);
      expect(kept.map((path) => readFileSync(path))).toEqual(before);
      expect(existsSync(join(home, ".claude.json"))).toBe(false);
    }
  });
});
