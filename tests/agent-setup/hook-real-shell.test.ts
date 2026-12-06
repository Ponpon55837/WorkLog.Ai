import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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

// Hands the whole Windows hook command, as written to the Agent config, to the real shells an Agent may use. The shim is
// the App's own; the runtime is this Node.js with a launcher.mjs that only records its argv. The second folder holds
// characters the launcher check still accepts.
const ACTION = "claude-finalize-reminder";
const SPACED = "Work Intelligence 測試";
const AWKWARD = "wi (x) @y 'r \u2019s \u4e2d\u6587";
const GIT_BASH = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");

type Shell = "cmd /d /s /c" | "cmd /c" | "Git Bash -c" | "powershell -Command &" | "powershell -Command";

function shellCommand(shell: Shell, command: string): [string, string[], SpawnSyncOptions] {
  const verbatim = { windowsVerbatimArguments: true };
  const powerShell = [windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command"]] as const;
  if (shell === "cmd /d /s /c") return [windowsCommandShell(), ["/d", "/s", "/c", `"${command}"`], verbatim];
  if (shell === "cmd /c") return [windowsCommandShell(), ["/c", command], verbatim];
  if (shell === "Git Bash -c") return [GIT_BASH, ["-c", command], {}];
  if (shell === "powershell -Command &") return [powerShell[0], [...powerShell[1], `& ${command}`], {}];
  return [powerShell[0], [...powerShell[1], command], {}];
}

describe.runIf(process.platform === "win32")("the Windows hook command in real shells", () => {
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "wi-hook-shell-"));
    for (const folder of [SPACED, AWKWARD]) {
      const runtime = join(root, folder, "runtimes", "r1");
      mkdirSync(join(root, folder, "bin"), { recursive: true });
      mkdirSync(runtime, { recursive: true });
      writeFileSync(join(root, folder, "bin", "work-intelligence-launcher.cmd"), renderWindowsShim());
      writeFileSync(join(root, folder, "current"), "r1");
      writeFileSync(join(runtime, "runtime-launch.txt"), "node.exe");
      try {
        linkSync(process.execPath, join(runtime, "node.exe"));
      } catch {
        copyFileSync(process.execPath, join(runtime, "node.exe"));
      }
      writeFileSync(
        join(runtime, "launcher.mjs"),
        'import { writeFileSync } from "node:fs";\nwriteFileSync(process.env.WI_LAUNCHER_OUTPUT, JSON.stringify(process.argv.slice(2)));\n',
      );
    }
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function run(folder: string, shell: Shell) {
    const command = commandForLauncherHook(
      join(root, folder, "bin", "work-intelligence-launcher.cmd"),
      ACTION,
      "win32",
    );
    const output = join(root, `${Math.random().toString(36).slice(2)}.json`);
    const [executable, args, options] = shellCommand(shell, command);
    const result = spawnSync(executable, args, {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, WI_LAUNCHER_OUTPUT: output },
      ...options,
    });
    return {
      status: result.status,
      stderr: result.stderr,
      argv: existsSync(output) ? readFileSync(output, "utf8") : "",
      detail: `exit ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    };
  }

  it.each([
    [SPACED, "cmd /d /s /c"],
    [SPACED, "cmd /c"],
    [SPACED, "Git Bash -c"],
    [SPACED, "powershell -Command &"],
    [AWKWARD, "cmd /d /s /c"],
    [AWKWARD, "powershell -Command &"],
  ] as const)("runs the launcher from %j under %s", { timeout: 120_000 }, (folder, shell) => {
    if (shell === "Git Bash -c" && !existsSync(GIT_BASH) && !process.env.CI) return;
    const result = run(folder, shell);
    expect(result.argv, result.detail).toBe(JSON.stringify([ACTION]));
    expect(result.status, result.detail).toBe(0);
  });

  // Pre-existing, measured on Windows CI for #693 and not fixed there: cmd.exe without /s strips the outer quotes when the
  // quoted text holds `(`, `)` or `@`, so the path splits at its first space; Git Bash starts a .cmd file through
  // `cmd /c`, so it splits the same way. PowerShell reads a statement that starts with a quoted string as an expression,
  // so a word after it is a parse error whatever the path holds (M-13); only `& ` in front runs it.
  it.each([
    [AWKWARD, "cmd /c", "is not recognized"],
    [AWKWARD, "Git Bash -c", "is not recognized"],
    [SPACED, "powershell -Command", "Unexpected token"],
    [AWKWARD, "powershell -Command", "Unexpected token"],
  ] as const)("does not run the launcher from %j under %s", { timeout: 120_000 }, (folder, shell, error) => {
    if (shell === "Git Bash -c" && !existsSync(GIT_BASH) && !process.env.CI) return;
    const result = run(folder, shell);
    expect(result.argv, result.detail).toBe("");
    expect(result.stderr, result.detail).toContain(error);
  });
});
