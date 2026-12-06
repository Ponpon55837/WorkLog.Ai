import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { commandForLauncherHook } from "../../packages/agent-setup/src/commands.js";
import { renderWindowsShim } from "../../packages/desktop-core/src/runtime/shims.js";
import { windowsCommandShell, windowsPowerShell } from "../../packages/shared/src/windows-system-tool.js";

// The launcher hook command is one line of text that Claude Code or Codex hands to a shell. Each shell here runs the
// whole command, as written to the Agent config, against the real shim and a fake runtime whose launcher.mjs only
// records its argv. Windows CI must run this; the folder holds what the launcher check still accepts.
const ACTION = "claude-finalize-reminder";
const AWKWARD_NAME = "wi (x) @y 'r \u2019s \u4e2d\u6587";
const root = process.platform === "win32" ? realpathSync.native(mkdtempSync(join(tmpdir(), "wi-launcher-"))) : "";
const shimPath = join(root, AWKWARD_NAME, "bin", "work-intelligence-launcher.cmd");
const command = commandForLauncherHook(shimPath, ACTION, "win32");
const gitBash = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");

beforeAll(() => {
  if (!root) return;
  const runtime = join(root, AWKWARD_NAME, "runtimes", "r1");
  mkdirSync(join(root, AWKWARD_NAME, "bin"), { recursive: true });
  mkdirSync(runtime, { recursive: true });
  writeFileSync(shimPath, renderWindowsShim());
  writeFileSync(join(root, AWKWARD_NAME, "current"), "r1");
  writeFileSync(join(runtime, "runtime-launch.txt"), "node.exe");
  copyFileSync(process.execPath, join(runtime, "node.exe"));
  writeFileSync(
    join(runtime, "launcher.mjs"),
    'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.WI_LAUNCHER_OUTPUT, JSON.stringify(process.argv.slice(2)));\n',
  );
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function run(name: string, executable: string, args: string[], options: SpawnSyncOptions = {}) {
  const output = join(root, `${name}.json`);
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
    env: { ...process.env, WI_LAUNCHER_OUTPUT: output },
    ...options,
  });
  const detail = `exit ${result.status}\nstdout: ${String(result.stdout)}\nstderr: ${String(result.stderr)}`;
  return {
    status: result.status,
    stderr: String(result.stderr),
    argv: existsSync(output) ? readFileSync(output, "utf8") : "",
    detail,
  };
}

describe.runIf(process.platform === "win32" && process.env.CI)("launcher hook command in Windows shells", () => {
  it.each([
    [
      "cmd /d /s /c",
      () => run("cmd-s", windowsCommandShell(), ["/d", "/s", "/c", `"${command}"`], { windowsVerbatimArguments: true }),
    ],
    ["cmd /c", () => run("cmd-c", windowsCommandShell(), ["/c", command], { windowsVerbatimArguments: true })],
    ["Git Bash -c", () => run("bash", gitBash, ["-c", command])],
    [
      "powershell -Command with &",
      () => run("ps-call", windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", `& ${command}`]),
    ],
  ])("%s runs the launcher with the action", { timeout: 120_000 }, (_shell, attempt) => {
    const result = attempt();
    expect(result.argv, result.detail).toBe(JSON.stringify([ACTION]));
    expect(result.status, result.detail).toBe(0);
  });

  // Pre-existing, not changed by #693: a PowerShell statement that starts with a quoted string is an expression, so a
  // word after it is a parse error and the hook never runs, whatever the path holds. Tracked as a separate issue.
  it("powershell -Command without & does not run the launcher", { timeout: 120_000 }, () => {
    const result = run("ps", windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", command]);
    expect(result.argv, result.detail).toBe("");
    expect(result.stderr, result.detail).toContain("Unexpected token");
  });
});
