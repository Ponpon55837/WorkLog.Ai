import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupTransaction,
  commandForLauncherHook,
  createAgentSetupPlan,
  inspectAgentHooks,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts } from "./conflicts.js";
import { classifyHookCommand } from "../../packages/agent-setup/src/hook-command.js";
import { getClaudeHookSpecs } from "../../packages/agent-setup/src/hook-specs.js";

/** Windows user folders whose names PowerShell reads as something else inside a double-quoted string. */
const HEAD = "${PPID+true}\n${PPID+exit}\n& ";
const TAIL = "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }";
const ACTION = "claude-finalize-reminder";
/** Names setup accepts. */
const NAMES = ["plain name", "O'Brien", "O\u2019Brien \u2018x\u201a\u201b", "x (y) @z, 中文"];
/** Names setup refuses (cmd.exe runs the Codex hook), which a double-quoted PowerShell string rewrites. */
const REFUSED = ["a$b", "$env", "back`tick", "say \u201chi\u201d"];

const shim = (name: string) => `C:\\Users\\${name}\\bin\\work-intelligence-launcher.cmd`;

/** PowerShell's single-quoted string, read the way PowerShell does: any of its five quote marks, doubled, is one. */
function literal(command: string): string {
  const body = command.slice(HEAD.length, -TAIL.length);
  expect(body.endsWith(`' ${ACTION}`)).toBe(true);
  return body.slice(1, -(ACTION.length + 2)).replace(/['\u2018\u2019\u201a\u201b]{2}/g, (pair) => pair[1]!);
}

function options(fixture: SetupFixture, name: string): AgentSetupPlanOptions {
  const target = { kind: "launcher" as const, shimPath: shim(name), skillSourcePath: fixture.paths.skillSource };
  return { ...fixture.options, platform: "win32", target };
}

function apply(input: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install") {
  const plan = createAgentSetupPlan(input, mode);
  expect(allConflicts(plan)).toEqual([]);
  applyAgentSetupTransaction(plan, { journalPath: input.homeDirectory + "/journal.json" });
  return plan;
}

function stopCommand(fixture: SetupFixture): string {
  const { hooks } = readJson(fixture.paths.claudeSettings) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
  return hooks.Stop[0]!.hooks[0]!.command;
}

function state(fixture: SetupFixture, name: string) {
  return inspectAgentHooks({ ...options(fixture, name), shimPath: shim(name) })["claude-code"].state;
}

/** Puts back the command the App wrote before, in the settings and in the record of what it wrote. */
function writeOld(fixture: SetupFixture, name: string): void {
  const downgrade = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(downgrade);
    if (!value || typeof value !== "object") return value;
    const entry = value as Record<string, unknown>;
    if (entry.shell === "powershell") return { ...entry, command: `${HEAD}"${shim(name)}" ${ACTION}${TAIL}` };
    return Object.fromEntries(Object.entries(entry).map(([key, item]) => [key, downgrade(item)]));
  };
  for (const path of [fixture.paths.claudeSettings, fixture.paths.manifest]) {
    writeJson(path, downgrade(readJson(path)));
  }
}

afterEach(removeFixtures);

describe("the Windows Claude Code hook of a shim path with special characters", () => {
  it.each(NAMES)("names exactly that path, stays put and can be removed: %s", (name) => {
    const fixture = createFixture();
    apply(options(fixture, name));

    expect(literal(stopCommand(fixture))).toBe(shim(name));
    expect(state(fixture, name)).toBe("installed");
    expect(apply(options(fixture, name)).mutations).toEqual([]);
    apply(options(fixture, name), "uninstall");
    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).not.toContain("finalize-reminder");
  });

  it.each(NAMES)("knows the double-quoted command it wrote before, updates it and removes it: %s", (name) => {
    const fixture = createFixture();
    apply(options(fixture, name));
    writeOld(fixture, name);
    expect(state(fixture, name)).toBe("installed");

    apply(options(fixture, name));
    expect(literal(stopCommand(fixture))).toBe(shim(name));

    writeOld(fixture, name);
    apply(options(fixture, name), "uninstall");
    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).not.toContain("finalize-reminder");
  });

  it.each(REFUSED)("writes a path setup refuses as written too, and removes an old install of it: %s", (name) => {
    const hook = commandForLauncherHook(shim(name), ACTION, "claude-code", "win32");
    expect(literal(hook.command)).toBe(shim(name));
    expect(classifyHookCommand(hook.command, { platform: "win32" })).toMatchObject({ scriptPath: shim(name) });

    const fixture = createFixture();
    apply(options(fixture, "plain name"));
    writeOld(fixture, name);
    apply(options(fixture, name), "uninstall");
    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).not.toContain("finalize-reminder");
  });

  it.each(NAMES)("says which program an installed hook runs: %s", (name) => {
    const stop = getClaudeHookSpecs(options(createFixture(), name), "win32").find(
      (spec) => spec.path.at(-1) === "Stop",
    )!;

    const [hook] = (stop.expected as { hooks: unknown[] }).hooks;

    expect(stop.place!(hook)).toEqual({ here: true, location: shim(name) });
  });

  it.each(NAMES)("sees the reminder of an install at that path when the App has moved: %s", (name) => {
    const fixture = createFixture();
    apply(options(fixture, name));

    apply(options(fixture, "moved"));

    expect(literal(stopCommand(fixture))).toBe(shim("moved"));
    expect((readJson(fixture.paths.claudeSettings).hooks as Record<string, unknown[]>).Stop).toHaveLength(1);
  });
});
