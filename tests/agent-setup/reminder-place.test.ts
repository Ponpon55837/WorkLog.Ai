import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupPlan,
  applyAgentSetupTransaction,
  createAgentSetupPlan,
  undoAgentSetupOperation,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts } from "./conflicts.js";
import { appRemoval } from "./real-entries.js";

type Json = Record<string, unknown>;

const SHIMS = {
  linux: { old: "/opt/a/bin/work-intelligence-launcher", now: "/opt/b/bin/work-intelligence-launcher" },
  win32: {
    old: String.raw`C:\apps\a\bin\work-intelligence-launcher.cmd`,
    now: String.raw`C:\apps\b\bin\work-intelligence-launcher.cmd`,
  },
} as const;

const ACTION = "claude-finalize-reminder";

function app(fixture: SetupFixture, platform: "linux" | "win32" = "linux"): AgentSetupPlanOptions {
  return {
    ...fixture.options,
    platform,
    agents: ["claude-code"],
    target: { kind: "launcher", shimPath: SHIMS[platform].now, skillSourcePath: fixture.paths.skillSource },
  };
}

function apply(options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install") {
  const plan = createAgentSetupPlan(options, mode);
  applyAgentSetupPlan(plan);
  return plan;
}

function groupsOf(fixture: SetupFixture, event: string): Json[] {
  return ((readJson(fixture.paths.claudeSettings).hooks as Record<string, Json[]> | undefined) ?? {})[event] ?? [];
}

const command = (value: string): Json => ({ type: "command", command: value });

afterEach(removeFixtures);

describe("a reminder that runs from another place", () => {
  const { old } = SHIMS.linux;
  it.each([
    ["stderr thrown away", command(`'${old}' ${ACTION} 2>/dev/null`)],
    ["a failure ignored", command(`'${old}' ${ACTION} || true`)],
    ["a command in front", command(`true && "${old}" ${ACTION}`)],
    ["no quotes", command(`${old} ${ACTION}`)],
    ["the call operator", command(`& "${old}" ${ACTION}`)],
    ["the arguments apart", { type: "command", command: old, args: [ACTION] }],
    ["a checkout's script", command("node /srv/old/apps/mcp/dist/finalize-reminder.js || true")],
    ["a checkout's script on Windows", command(String.raw`node "C:\old\apps\mcp\dist\finalize-reminder.js"`)],
  ])("is not joined by a second one with %s", (_label, hook) => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [hook] }] } });
    const before = readFileSync(fixture.paths.claudeSettings);

    const plan = apply(app(fixture));

    expect(allConflicts(plan)).toHaveLength(1);
    expect(readFileSync(fixture.paths.claudeSettings).equals(before)).toBe(true);
  });

  it.each([
    ["another Agent's reminder", `'${old}' codex-finalize-reminder`],
    ["a longer action name", `'${old}' ${ACTION}-mine`],
    ["a script of the user", "node /srv/apps/mcp/finalize-reminder.js"],
    ["a program whose name ends like the launcher's", `/opt/a/bin/acme-work-intelligence-launcher ${ACTION}`],
  ])("does not take %s for one", (_label, value) => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [command(value)] }] } });

    expect(allConflicts(apply(app(fixture)))).toEqual([]);
    expect(groupsOf(fixture, "Stop")).toHaveLength(2);
  });

  it.each(["linux", "win32"] as const)(
    "stops another apply but not the removal of what setup wrote on %s",
    (platform) => {
      const fixture = createFixture();
      apply(app(fixture, platform));
      const theirs = { matcher: "Bash", hooks: [command(`"${SHIMS[platform].old}" ${ACTION}`)] };
      const settings = readJson(fixture.paths.claudeSettings) as { hooks: Record<string, Json[]> };
      settings.hooks.PreToolUse = [theirs];
      writeJson(fixture.paths.claudeSettings, settings);

      expect(allConflicts(apply(app(fixture, platform)))).toHaveLength(1);
      expect(allConflicts(apply({ ...appRemoval(fixture), platform }, "uninstall"))).toEqual([]);

      expect(readJson(fixture.paths.claudeSettings).hooks).toMatchObject({ PreToolUse: [theirs], Stop: [] });
      expect(readJson(fixture.paths.claudeJson).mcpServers).not.toHaveProperty("work-intelligence");
    },
  );

  it.each([
    ["in quotes", SHIMS.linux.now, `'${SHIMS.linux.now}'`],
    [
      "with its space escaped",
      "/opt/My Apps/bin/work-intelligence-launcher",
      String.raw`/opt/My\ Apps/bin/work-intelligence-launcher`,
    ],
  ])("still blocks a removal when it is wrapped at this place, %s", (_label, shimPath, written) => {
    const fixture = createFixture();
    apply({ ...app(fixture), target: { kind: "launcher", shimPath, skillSourcePath: fixture.paths.skillSource } });
    const theirs = { matcher: "Bash", hooks: [command(`${written} ${ACTION} || true`)] };
    const settings = readJson(fixture.paths.claudeSettings) as { hooks: Record<string, Json[]> };
    settings.hooks.PreToolUse = [theirs];
    writeJson(fixture.paths.claudeSettings, settings);

    expect(allConflicts(apply(appRemoval(fixture), "uninstall"))).toHaveLength(1);
  });

  it("is not joined by a second one after a taken-over hook was wrapped and the App moved", () => {
    const fixture = createFixture();
    const script = resolve(fixture.options.repositoryRoot, "apps/mcp/dist/finalize-reminder.js");
    const hand = { type: "command", command: `node "${script}"`, timeout: 30 };
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [hand] }] } });
    const shimPath = SHIMS.linux.old;
    const first = app(fixture);
    apply({
      ...first,
      target: { kind: "launcher", shimPath, skillSourcePath: fixture.paths.skillSource },
      adopt: { repositoryRoots: [fixture.options.repositoryRoot] },
    });
    const wrapped = { ...command(`'${shimPath}' ${ACTION} || true`), timeout: 60 };
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [wrapped] }] } });

    expect(allConflicts(apply(app(fixture)))).toHaveLength(1);
    expect(groupsOf(fixture, "Stop")).toEqual([{ hooks: [wrapped] }]);
  });
});

describe("what blocks a removal, from each real entry point", () => {
  const cases = [
    ["a bare reminder elsewhere", `'${SHIMS.linux.old}' ${ACTION}`, false],
    ["a wrapped reminder at the recorded place", `'${SHIMS.linux.now}' ${ACTION} || true`, true],
  ] as const;

  function replacePreToolUse(fixture: SetupFixture, value: string): Json {
    const theirs = { matcher: "Bash", hooks: [command(value)] };
    const settings = readJson(fixture.paths.claudeSettings) as { hooks: Record<string, Json[]> };
    settings.hooks.PreToolUse = [theirs];
    writeJson(fixture.paths.claudeSettings, settings);
    return theirs;
  }

  const entries = {
    "the App": appRemoval,
    "the command line": (fixture: SetupFixture) => fixture.options,
  };

  it.each(
    cases.flatMap((row) => Object.keys(entries).map((entry) => [...row, entry as keyof typeof entries] as const)),
  )("judges %s (%s) from %s", (_label, value, blocked, entry) => {
    const fixture = createFixture();
    apply(app(fixture));
    const theirs = replacePreToolUse(fixture, value);

    const plan = apply(entries[entry](fixture), "uninstall");

    expect(allConflicts(plan)).toHaveLength(blocked ? 1 : 0);
    expect(groupsOf(fixture, "PreToolUse")).toEqual([theirs]);
    expect(groupsOf(fixture, "Stop")).toHaveLength(blocked ? 1 : 0);
    const servers = readJson(fixture.paths.claudeJson).mcpServers as Json;
    expect(Object.hasOwn(servers, "work-intelligence")).toBe(blocked);
  });

  it.each(cases)("judges %s (%s) the same way on undo", (_label, value, blocked) => {
    const fixture = createFixture();
    const journalPath = fixture.paths.journal;
    const installed = applyAgentSetupTransaction(createAgentSetupPlan(app(fixture)), { journalPath });
    expect(installed.outcome).toBe("committed");
    const theirs = replacePreToolUse(fixture, value);

    const { homeDirectory } = fixture.options;
    const undone = undoAgentSetupOperation(journalPath, { homeDirectory });

    expect(undone.status === "undone").toBe(!blocked);
    const hooks = readJson(fixture.paths.claudeSettings).hooks as Record<string, Json[]>;
    expect(hooks.PreToolUse).toEqual([theirs]);
    expect(hooks.Stop ?? []).toHaveLength(blocked ? 1 : 0);
  });
});

describe("telling this product's reminder from other commands", () => {
  const stopWith = (value: string) => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [command(value)] }] } });
    return fixture;
  };
  const HEAD_GONE = `& "${SHIMS.linux.old}" ${ACTION}; if (-not $?) { exit 1 }`;

  it.each([
    ["a relative script after cd", "cd /srv/old && node apps/mcp/dist/finalize-reminder.js"],
    ["pnpm exec", "pnpm --dir /srv/old exec node apps/mcp/dist/finalize-reminder.js"],
    ["a dot segment", "node /srv/old/apps/./mcp/dist/finalize-reminder.js"],
    ["a half-quoted path", 'node "/srv/old/apps/mcp"/dist/finalize-reminder.js'],
    ["no extension", "node /srv/old/apps/mcp/dist/finalize-reminder"],
    ["the PowerShell tail without its head", HEAD_GONE],
    ["brackets around it", `( ${SHIMS.linux.old} ${ACTION})`],
    ["another shell's command", `bash -c "'${SHIMS.linux.old}' ${ACTION}"`],
    ["cmd's command", `cmd /c "${SHIMS.linux.old} ${ACTION}"`],
    ["a redirection against the action", `${SHIMS.linux.old} ${ACTION}>>log`],
    ["a pipe against the action", `${SHIMS.linux.old} ${ACTION}|tee log`],
    ["backquotes around it", `x=\`'${SHIMS.linux.old}' ${ACTION}\`; printf %s "$x"`],
    ["a call after another shell's quoting", `cmd /c ^"${SHIMS.linux.old} ${ACTION}^"`],
    ["a path with spaces", `"/opt/My Apps (x86)/bin/work-intelligence-launcher" ${ACTION}`],
  ])("adds no second one beside %s", (_label, value) => {
    const fixture = stopWith(value);

    expect(allConflicts(apply(app(fixture)))).toHaveLength(1);
    expect(groupsOf(fixture, "Stop")).toHaveLength(1);
  });

  it.each([
    ["a program with a longer name", `acme-work-intelligence-launcher-lite ${ACTION}`],
    ["a copy of a script's backup", "cp /x/apps/mcp/dist/finalize-reminder.js.bak /y"],
    ["a folder that only ends like ours", "node /srv/myapps/mcp/dist/finalize-reminder.js"],
  ])("takes %s for something else", (_label, value) => {
    const fixture = stopWith(value);

    expect(allConflicts(apply(app(fixture)))).toEqual([]);
    expect(groupsOf(fixture, "Stop")).toHaveLength(2);
  });
});
