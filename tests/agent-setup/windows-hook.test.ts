import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyAgentSetupTransaction,
  CODEX_POST_TOOL_USE_MATCHER,
  commandForAgentHook,
  createAgentSetupPlan,
  findCheckoutRegistrations,
  inspectAgentHooks,
  inspectAgentRegistrations,
  type AgentSetupPlanOptions,
} from "@work-intelligence/agent-setup";
import { createFixture, readJson, removeFixtures, writeJson, type SetupFixture } from "./fixture.js";
import { allConflicts, unitConflicts } from "./conflicts.js";

const WINDOWS_SHIM = String.raw`C:\Users\John Smith (Contoso)\AppData\Local\WI 中文\bin\work-intelligence-launcher.cmd`;
const POSIX_SHIM = "/opt/WI (x) @y 中文/bin/work-intelligence-launcher";
const TAIL = "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }";
const HEAD = "${PPID+true}\n${PPID+exit}\n& ";
const CLAUDE_EVENTS = ["Stop", "PreCompact", "PreToolUse", "SessionStart"];

const powerShellHook = {
  type: "command",
  shell: "powershell",
  command: `${HEAD}"${WINDOWS_SHIM}" claude-finalize-reminder${TAIL}`,
};
const oldHook = { type: "command", command: `"${WINDOWS_SHIM}" claude-finalize-reminder` };

type Json = Record<string, unknown>;

function launcher(
  fixture: SetupFixture,
  platform: NodeJS.Platform = "win32",
  extra: Partial<AgentSetupPlanOptions> = {},
): AgentSetupPlanOptions {
  return {
    ...fixture.options,
    platform,
    target: {
      kind: "launcher",
      shimPath: platform === "win32" ? WINDOWS_SHIM : POSIX_SHIM,
      skillSourcePath: fixture.paths.skillSource,
    },
    ...extra,
  };
}

function apply(fixture: SetupFixture, options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install") {
  const plan = createAgentSetupPlan(options, mode);
  if (allConflicts(plan).length === 0) {
    applyAgentSetupTransaction(plan, { journalPath: fixture.paths.journal });
  }
  return plan;
}

function hooksOf(path: string, event: string): Json[] {
  const items = (readJson(path).hooks as Record<string, { hooks: Json[] }[]>)[event] ?? [];
  return items.flatMap((item) => item.hooks);
}

function claudeState(options: AgentSetupPlanOptions) {
  return inspectAgentHooks({ ...options, shimPath: WINDOWS_SHIM })["claude-code"];
}

// Turns every PowerShell hook in a file into the string the App wrote before this change.
function downgrade(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(downgrade);
  if (!value || typeof value !== "object") return value;
  if ((value as Json).shell === "powershell") return { ...oldHook };
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, downgrade(item)]));
}

function installOld(fixture: SetupFixture): void {
  apply(fixture, launcher(fixture));
  for (const path of [fixture.paths.claudeSettings, fixture.paths.manifest]) {
    writeJson(path, downgrade(readJson(path)));
  }
}

afterEach(removeFixtures);

describe("the Windows Claude Code launcher hook", () => {
  it("is written for PowerShell, and the Codex hook stays byte for byte what it was", () => {
    const fixture = createFixture();
    apply(fixture, launcher(fixture));

    for (const event of CLAUDE_EVENTS) {
      expect(hooksOf(fixture.paths.claudeSettings, event), event).toEqual([powerShellHook]);
    }
    for (const event of ["Stop", "PostToolUse", "UserPromptSubmit", "PreToolUse", "SessionStart"]) {
      expect(hooksOf(fixture.paths.codexHooks, event), event).toEqual([
        { type: "command", command: `"${WINDOWS_SHIM}" codex-finalize-reminder` },
      ]);
    }
    expect(claudeState(launcher(fixture))).toMatchObject({ state: "installed", source: "app" });
    expect(inspectAgentHooks({ ...launcher(fixture), shimPath: WINDOWS_SHIM }).codex.state).toBe("installed");
    expect(inspectAgentRegistrations(launcher(fixture)).registrations.filter((entry) => entry.kind === "hook")).toEqual(
      expect.arrayContaining([expect.objectContaining({ agent: "claude-code", source: "desktop-managed" })]),
    );
    expect(findCheckoutRegistrations(launcher(fixture))).toEqual([]);
  });

  it("keeps an entry that already has the new form", () => {
    const fixture = createFixture();
    apply(fixture, launcher(fixture));
    const written = readFileSync(fixture.paths.claudeSettings);

    const again = apply(fixture, launcher(fixture));

    expect(allConflicts(again)).toEqual([]);
    expect(again.mutations).toEqual([]);
    expect(readFileSync(fixture.paths.claudeSettings).equals(written)).toBe(true);
    // The command holds a newline; it must come back from the file as it was written, and removal must know it.
    expect(hooksOf(fixture.paths.claudeSettings, "Stop")).toEqual([powerShellHook]);
    expect(allConflicts(apply(fixture, launcher(fixture), "uninstall"))).toEqual([]);
    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).not.toContain("finalize-reminder");
  });

  it("is not done while the old form the App wrote is in the file, and applying replaces it in place", () => {
    const fixture = createFixture();
    installOld(fixture);
    expect(claudeState(launcher(fixture))).toMatchObject({ state: "stale" });
    expect(claudeState(launcher(fixture)).events.find((event) => event.event === "Stop")?.reason).toBe(
      "shell-outdated",
    );

    const plan = apply(fixture, launcher(fixture));

    expect(allConflicts(plan)).toEqual([]);
    for (const event of CLAUDE_EVENTS) {
      expect(hooksOf(fixture.paths.claudeSettings, event), event).toEqual([powerShellHook]);
    }
    expect(claudeState(launcher(fixture)).state).toBe("installed");
    expect(apply(fixture, launcher(fixture)).mutations).toEqual([]);
  });

  it("keeps an entry the user changed after the App wrote it, and reports the conflict", () => {
    const fixture = createFixture();
    installOld(fixture);
    const settings = readJson(fixture.paths.claudeSettings) as { hooks: { Stop: { hooks: Json[] }[] } };
    settings.hooks.Stop[0]!.hooks[0]!.timeout = 30;
    writeJson(fixture.paths.claudeSettings, settings);

    const plan = createAgentSetupPlan(launcher(fixture));

    expect(unitConflicts(plan).join("\n")).toContain("Claude Stop hook 已在安裝後修改");
    expect(claudeState(launcher(fixture)).state).toBe("stale");
  });

  it("leaves an old-form entry without an install record alone, and does not call it this Work Intelligence", () => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [oldHook] }] } });

    const plan = createAgentSetupPlan(launcher(fixture));

    expect(unitConflicts(plan).join("\n")).toContain("Claude Stop hook 有已自訂的相似設定");
    expect(plan.actions.join("\n")).not.toContain("保留既有 Claude Stop hook");
    expect(claudeState(launcher(fixture)).state).toBe("stale");
  });

  it.each([
    ["without the call operator", { ...powerShellHook, command: oldHook.command }],
    ["without the shell field", { type: "command", command: powerShellHook.command }],
  ])("is not done %s", (_label, hook) => {
    const fixture = createFixture();
    writeJson(fixture.paths.claudeSettings, { hooks: { Stop: [{ hooks: [hook] }] } });

    expect(claudeState(launcher(fixture)).state).toBe("stale");
  });

  it("does not count the PowerShell form for Codex, which runs the string under cmd.exe", () => {
    const fixture = createFixture();
    const hook = { type: "command", command: `${HEAD}"${WINDOWS_SHIM}" codex-finalize-reminder${TAIL}` };
    writeJson(fixture.paths.codexHooks, {
      hooks: { Stop: [{ hooks: [hook] }], PostToolUse: [{ matcher: "Bash|apply_patch|mcp__.*", hooks: [hook] }] },
    });

    expect(inspectAgentHooks({ ...launcher(fixture), shimPath: WINDOWS_SHIM }).codex.state).not.toBe("installed");
  });

  it("is written when a checkout hook is adopted, keeping the user's other keys, and can be removed again", () => {
    const fixture = createFixture();
    const root = String.raw`C:\repo`;
    const command = commandForAgentHook(String.raw`C:\repo\apps\mcp\dist\finalize-reminder.js`, "win32");
    writeJson(fixture.paths.claudeSettings, {
      hooks: { Stop: [{ hooks: [{ type: "command", command, timeout: 30 }] }] },
    });
    const options = launcher(fixture, "win32", { adopt: { repositoryRoots: [root] } });

    apply(fixture, options);

    expect(hooksOf(fixture.paths.claudeSettings, "Stop")).toEqual([{ ...powerShellHook, timeout: 30 }]);
    expect(claudeState(launcher(fixture)).state).toBe("installed");
    apply(fixture, launcher(fixture), "uninstall");
    expect(JSON.stringify(readJson(fixture.paths.claudeSettings))).not.toContain("finalize-reminder");
  });

  // The issue keeps the adopted-entry rule: Apply does not rewrite an entry that was the user's own.
  it("leaves an adopted old-form entry as it is, still shown as needing an update", () => {
    const fixture = createFixture();
    installOld(fixture);
    const manifest = readJson(fixture.paths.manifest) as { components: Json[] };
    for (const component of manifest.components) {
      if (String(component.id).startsWith("claude") && String(component.id).endsWith("Hook")) component.adopted = true;
    }
    writeJson(fixture.paths.manifest, manifest);
    const before = readFileSync(fixture.paths.claudeSettings);

    const plan = apply(fixture, launcher(fixture));

    expect(allConflicts(plan)).toEqual([]);
    expect(readFileSync(fixture.paths.claudeSettings).equals(before)).toBe(true);
    expect(claudeState(launcher(fixture)).state).toBe("stale");
  });

  it("goes back to the original settings after installing the old form, upgrading, applying and removing", () => {
    const fixture = createFixture();
    const original = {
      permissions: { allow: ["Read"] },
      hooks: Object.fromEntries(
        CLAUDE_EVENTS.map((event) => [
          event,
          [{ matcher: "mine", hooks: [{ type: "command", command: "echo mine" }] }],
        ]),
      ),
    };
    writeJson(fixture.paths.claudeSettings, original);
    const bytes = readFileSync(fixture.paths.claudeSettings);
    installOld(fixture);

    apply(fixture, launcher(fixture));
    expect(hooksOf(fixture.paths.claudeSettings, "Stop")).toContainEqual(powerShellHook);
    const removal = apply(fixture, launcher(fixture), "uninstall");

    expect(allConflicts(removal)).toEqual([]);
    expect(readFileSync(fixture.paths.claudeSettings).toString()).toBe(bytes.toString());
  });
});

describe("hook commands outside Windows and from a checkout", () => {
  it.each(["linux", "darwin"] as const)("writes the same launcher hook bytes on %s", (platform) => {
    const fixture = createFixture();
    apply(fixture, launcher(fixture, platform));
    const hook = (action: string) => ({
      type: "command",
      command: `'/opt/WI (x) @y 中文/bin/work-intelligence-launcher' ${action}`,
    });
    const claude = hook("claude-finalize-reminder");

    expect(readFileSync(fixture.paths.claudeSettings, "utf8")).toBe(
      JSON.stringify(
        {
          hooks: {
            Stop: [{ hooks: [claude] }],
            PreCompact: [{ hooks: [claude] }],
            PreToolUse: [{ matcher: "^mcp__.*(work_finalize_session|work_write_idempotent)$", hooks: [claude] }],
            SessionStart: [{ matcher: "compact", hooks: [claude] }],
          },
        },
        null,
        2,
      ) + "\n",
    );
    expect(readFileSync(fixture.paths.codexHooks, "utf8")).toContain(
      JSON.stringify(hook("codex-finalize-reminder").command),
    );
    expect(readFileSync(fixture.paths.codexHooks, "utf8")).not.toContain("powershell");
  });

  it.each(["win32", "linux", "darwin"] as const)("writes the same checkout hook on %s", (platform) => {
    const fixture = createFixture();
    const options = { ...fixture.options, platform };
    // A checkout path on the test host is no drive path, so Windows refuses to apply it; the planned bytes still count.
    const plan = createAgentSetupPlan(options);
    const planned = plan.mutations.find((mutation) => mutation.path === fixture.paths.claudeSettings);
    const hooks = (JSON.parse(planned!.after!.toString("utf8")) as { hooks: { Stop: { hooks: Json[] }[] } }).hooks;

    expect(hooks.Stop[0]!.hooks[0]).toEqual({
      type: "command",
      command: commandForAgentHook(
        resolve(fixture.options.repositoryRoot, "apps/mcp/dist", "finalize-reminder.js"),
        platform,
      ),
    });
  });
});

// Ways a hand-written entry can spell the shim path that are the same file but not the same characters.
const HAND_WRITTEN = {
  "forward slashes": '"C:/WI/bin/work-intelligence-launcher.cmd"',
  "doubled backslashes": String.raw`"C:\\WI\\bin\\work-intelligence-launcher.cmd"`,
  "bash escapes": String.raw`C:\\WI\\bin\\work-intelligence-launcher.cmd`,
};

describe("a hand-written old-form hook on the same shim", () => {
  it.each(Object.entries(HAND_WRITTEN))("is not joined by a second hook when spelled with %s", (_name, spelled) => {
    const fixture = createFixture();
    const hook = { type: "command", command: `${spelled} claude-finalize-reminder` };
    writeJson(fixture.paths.claudeSettings, {
      hooks: { Stop: [{ hooks: [hook] }], PreCompact: [{ hooks: [hook] }] },
    });
    const before = readFileSync(fixture.paths.claudeSettings);
    const shimPath = String.raw`C:\WI\bin\work-intelligence-launcher.cmd`;
    const options = launcher(fixture, "win32", {
      target: { kind: "launcher", shimPath, skillSourcePath: fixture.paths.skillSource },
    });

    const plan = apply(fixture, options);

    expect(unitConflicts(plan).join("\n")).toContain("Claude Stop hook 有已自訂的相似設定");
    expect(unitConflicts(plan).join("\n")).toContain("Claude PreCompact hook 有已自訂的相似設定");
    expect(readFileSync(fixture.paths.claudeSettings).equals(before)).toBe(true);
    expect(inspectAgentHooks({ ...options, shimPath })["claude-code"].state).toBe("stale");
  });
});

describe("a hand-written PowerShell hook on the same shim", () => {
  it("is not joined by a second hook, although it is not the App's form", () => {
    const fixture = createFixture();
    const shimPath = String.raw`C:\WI\bin\work-intelligence-launcher.cmd`;
    const command = `& "C:/WI/bin/work-intelligence-launcher.cmd" claude-finalize-reminder`;
    writeJson(fixture.paths.claudeSettings, {
      hooks: { Stop: [{ hooks: [{ type: "command", shell: "powershell", command }] }] },
    });

    const plan = createAgentSetupPlan(
      launcher(fixture, "win32", {
        target: { kind: "launcher", shimPath, skillSourcePath: fixture.paths.skillSource },
      }),
    );

    expect(unitConflicts(plan).join("\n")).toContain("Claude Stop hook 有已自訂的相似設定");
  });
});

describe("a launcher command that is only part of the App's PowerShell form", () => {
  it.each([
    ["linux", "claude-code", `'${POSIX_SHIM}' claude-finalize-reminder${TAIL}`],
    ["win32", "codex", `"${WINDOWS_SHIM}" codex-finalize-reminder${TAIL}`],
    ["linux", "claude-code", `"&" '${POSIX_SHIM}' claude-finalize-reminder`],
    ["linux", "claude-code", `${HEAD}'${POSIX_SHIM}' claude-finalize-reminder`],
    ["linux", "claude-code", `& '${POSIX_SHIM}' claude-finalize-reminder${TAIL}`],
  ] as const)("is not installed on %s for %s: %s", (platform, agent, command) => {
    const fixture = createFixture();
    const file = agent === "codex" ? fixture.paths.codexHooks : fixture.paths.claudeSettings;
    const hooks = [{ type: "command", command }];
    // Codex counts as installed only with both of its required events.
    writeJson(file, { hooks: { Stop: [{ hooks }], PostToolUse: [{ matcher: CODEX_POST_TOOL_USE_MATCHER, hooks }] } });
    const shimPath = platform === "win32" ? WINDOWS_SHIM : POSIX_SHIM;

    expect(inspectAgentHooks({ ...launcher(fixture, platform), shimPath })[agent].state).toBe("missing");
  });
});
