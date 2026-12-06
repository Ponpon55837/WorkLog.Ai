import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";
import { applyAgentSetupPlan, createAgentSetupPlan, type AgentSetupPlanOptions } from "@work-intelligence/agent-setup";
import { checkoutHookScriptConflict } from "../../packages/agent-setup/src/plan.js";
import { createFixture, readJson, removeFixtures, type SetupFixture } from "./fixture.js";

const HOST: NodeJS.Platform = process.platform === "win32" ? "win32" : "linux";

/** A built checkout at `<fixture>/<name>`, so the path really holds the characters under test. */
function checkoutNamed(fixture: SetupFixture, name: string): AgentSetupPlanOptions {
  const repositoryRoot = join(fixture.temporaryRoot, name);
  const skillSource = join(repositoryRoot, ".agents", "skills", "work-intelligence", "SKILL.md");
  mkdirSync(dirname(skillSource), { recursive: true });
  writeFileSync(skillSource, "# Work Intelligence\n\nFixture skill.\n");
  mkdirSync(join(repositoryRoot, "apps", "mcp", "dist"), { recursive: true });
  for (const filename of ["index.js", "launcher.js", "finalize-reminder.js", "codex-finalize-reminder.js"]) {
    writeFileSync(join(repositoryRoot, "apps", "mcp", "dist", filename), `// fixture ${filename}\n`);
  }
  return { ...fixture.options, repositoryRoot, platform: HOST };
}

function claudeHookCommands(fixture: SetupFixture): string[] {
  const hooks = readJson(fixture.paths.claudeSettings).hooks as Record<string, { hooks: { command: string }[] }[]>;
  return Object.values(hooks).flatMap((entries) => entries.flatMap((entry) => entry.hooks.map((hook) => hook.command)));
}

afterEach(removeFixtures);

describe("checkout hook script paths on Windows", () => {
  it.each([
    ["C:\\dev\\%OS%\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-unsafe-characters"],
    ["C:\\dev\\100%\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-unsafe-characters"],
    ["C:\\dev\\$work\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-unsafe-characters"],
    ["C:\\dev\\a`b\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-unsafe-characters"],
    ["C:\\dev\\a\tb\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-unsafe-characters"],
    ["\\\\server\\share\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-not-drive-path"],
    ["\\\\?\\C:\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js", "hook-script-not-drive-path"],
    ["/home/someone/WorkLog.Ai/apps/mcp/dist/finalize-reminder.js", "hook-script-not-drive-path"],
  ])("refuses %j", (scriptPath, code) => {
    expect(checkoutHookScriptConflict(scriptPath, "win32")).toContain(code);
  });

  it.each([
    "C:\\Users\\Tom & Ann\\src\\WorkLog.Ai\\apps\\mcp\\dist\\finalize-reminder.js",
    "D:\\Program Files (x86)\\R&D ^x !y @z\\John's \u2019s 中文\\apps\\mcp\\dist\\finalize-reminder.js",
  ])("accepts %j, which a double-quoted node command keeps literal", (scriptPath) => {
    expect(checkoutHookScriptConflict(scriptPath, "win32")).toBeUndefined();
  });

  it("does not check POSIX paths, which the command single-quotes", () => {
    expect(checkoutHookScriptConflict("/home/$x/%OS%/`id`/finalize-reminder.js", "linux")).toBeUndefined();
    expect(checkoutHookScriptConflict("/home/$x/%OS%/`id`/finalize-reminder.js", "darwin")).toBeUndefined();
  });
});

describe("installing from a checkout", () => {
  it.each(["work %OS% x", "work $x", "work `x`"])(
    "on Windows lists a checkout under %j as a conflict and writes nothing",
    (name) => {
      const fixture = createFixture();
      const options = checkoutNamed(fixture, name);
      const plan = createAgentSetupPlan({ ...options, platform: "win32" });
      // Off Windows the temporary path is not a drive path either, which is refused first.
      expect(plan.conflicts.join(" ")).toContain(
        HOST === "win32" ? "hook-script-unsafe-characters" : "hook-script-not-drive-path",
      );
      expect(applyAgentSetupPlan(plan).applied).toBe(false);
      expect(existsSync(fixture.paths.claudeSettings)).toBe(false);
    },
  );

  it("installs a checkout whose path has spaces, &, parentheses and apostrophes on this platform", () => {
    const fixture = createFixture();
    const plan = createAgentSetupPlan(checkoutNamed(fixture, "Tom & Ann (2) R&D John's \u2019s"));
    expect(plan.conflicts).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(
      claudeHookCommands(fixture).every((command) => command.startsWith(HOST === "win32" ? 'node "' : "node '")),
    ).toBe(true);
  });

  it.runIf(HOST !== "win32")("keeps $ and % literal on POSIX by single-quoting the script path", () => {
    const fixture = createFixture();
    const plan = createAgentSetupPlan(checkoutNamed(fixture, "work $x %OS%"));
    expect(plan.conflicts).toEqual([]);
    expect(applyAgentSetupPlan(plan).applied).toBe(true);
    expect(claudeHookCommands(fixture)).toContain(
      `node '${join(fixture.temporaryRoot, "work $x %OS%", "apps", "mcp", "dist", "finalize-reminder.js")}'`,
    );
  });
});
