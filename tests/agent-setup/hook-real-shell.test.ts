import { spawnSync, type SpawnSyncOptionsWithBufferEncoding } from "node:child_process";
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getClaudeHookSpecs, getCodexHookSpecs } from "../../packages/agent-setup/src/hook-specs.js";
import { renderWindowsShim } from "../../packages/desktop-core/src/runtime/shims.js";
import { windowsCommandShell, windowsPowerShell } from "../../packages/shared/src/windows-system-tool.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Starts the hook the App writes the way each Agent starts it on Windows. The shim is the App's own; the runtime is this
// Node.js with a launcher.mjs that records argv and stdin, answers on stdout and exits with the asked code.
//
// Claude Code, from the published npm package (read 2026-12-24): 2.1.84 is the first version that runs a hook with
// `"shell": "powershell"` (`package/cli.js`; 2.1.83 refuses it, 2.1.80 does not know the field). It takes `pwsh`, else
// `powershell`, from PATH, spawns it with `-NoProfile -NonInteractive -Command <command>` without a shell, and writes the
// input plus a newline to stdin.
//
// Codex, from `codex-rs/hooks/src/engine/command_runner.rs` (main, 2026-12-06): `%COMSPEC% /C "<command>"`, no `/S`.
//
// Claude Code 2.1.80 and earlier do not know `shell` and hand the same string to a POSIX shell (Git Bash on Windows).
// There it must pass silently without starting anything: any failure of a hook lets the Agent go on.
const SPACED = "Work Intelligence 測試";
const AWKWARD = "wi (x) @y 'r \u2019s \u4e2d\u6587";
const INPUT = Buffer.from(`${JSON.stringify({ prompt: "收尾：請保存工作記錄 (x) @y" })}\n`, "utf8");
const ANSWER = Buffer.from(`${JSON.stringify({ decision: "block", reason: "尚未保存工作記錄 ’" })}\n`, "utf8");
const PWSH = (process.env.PATH ?? "")
  .split(delimiter)
  .map((folder) => join(folder, "pwsh.exe"))
  .find((path) => existsSync(path));

type Host = "codex: cmd /c" | "claude: Windows PowerShell" | "claude: pwsh";

const FAKE_LAUNCHER = `import { writeFileSync } from "node:fs";
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
writeFileSync(
  process.env.WI_LAUNCHER_OUTPUT,
  JSON.stringify({ argv: process.argv.slice(2), stdin: Buffer.concat(chunks).toString("base64") }),
);
process.stdout.write(Buffer.from(process.env.WI_ANSWER, "base64"));
process.exitCode = Number(process.env.WI_EXIT_CODE);
`;

describe.runIf(process.platform === "win32")("the Windows hook command as each Agent starts it", () => {
  let root: string;

  beforeAll(() => {
    root = makeTemporaryDirectory("wi-hook-shell-");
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
      writeFileSync(join(runtime, "launcher.mjs"), FAKE_LAUNCHER);
    }
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function writtenHook(folder: string, host: Host): { command: string; shell?: string } {
    const options = {
      homeDirectory: root,
      repositoryRoot: root,
      target: {
        kind: "launcher" as const,
        shimPath: join(root, folder, "bin", "work-intelligence-launcher.cmd"),
        skillSourcePath: join(root, "SKILL.md"),
      },
    };
    const specs = host.startsWith("claude")
      ? getClaudeHookSpecs(options, "win32")
      : getCodexHookSpecs(options, "win32");
    const stop = specs.find((spec) => spec.path.at(-1) === "Stop")!;
    return (stop.expected as { hooks: { command: string; shell?: string }[] }).hooks[0]!;
  }

  function start(
    host: Host,
    hook: { command: string; shell?: string },
  ): [string, string[], Partial<SpawnSyncOptionsWithBufferEncoding>] {
    if (host === "codex: cmd /c") {
      return [windowsCommandShell(), ["/c", `"${hook.command}"`], { windowsVerbatimArguments: true }];
    }
    expect(hook.shell).toBe("powershell");
    const executable = host === "claude: pwsh" ? PWSH! : windowsPowerShell();
    return [executable, ["-NoProfile", "-NonInteractive", "-Command", hook.command], {}];
  }

  function run(folder: string, host: Host, exitCode: number) {
    const output = join(root, `${Math.random().toString(36).slice(2)}.json`);
    const [executable, args, options] = start(host, writtenHook(folder, host));
    const started = performance.now();
    const result = spawnSync(executable, args, {
      input: INPUT,
      timeout: 60_000,
      env: {
        ...process.env,
        WI_LAUNCHER_OUTPUT: output,
        WI_ANSWER: ANSWER.toString("base64"),
        WI_EXIT_CODE: String(exitCode),
      },
      ...options,
    });
    process.stdout.write(`hook ${host} from ${folder}: ${Math.round(performance.now() - started)} ms\n`);
    const recorded = existsSync(output)
      ? (JSON.parse(readFileSync(output, "utf8")) as { argv: string[]; stdin: string })
      : undefined;
    return {
      status: result.status,
      stdout: result.stdout,
      argv: recorded?.argv,
      stdin: Buffer.from(recorded?.stdin ?? "", "base64"),
      stderr: result.stderr,
      detail: `exit ${result.status}\nstdout: ${result.stdout?.toString("base64")}\nstdin: ${recorded?.stdin}\nstderr: ${result.stderr}`,
    };
  }

  const cells = [SPACED, AWKWARD].flatMap((folder) => [0, 1, 2].map((exitCode) => [folder, exitCode] as const));

  function check(folder: string, host: Host, exitCode: number): void {
    const result = run(folder, host, exitCode);
    const action = host.startsWith("claude") ? "claude-finalize-reminder" : "codex-finalize-reminder";
    expect(result.argv, result.detail).toEqual([action]);
    expect(result.stdin.toString("hex"), result.detail).toBe(INPUT.toString("hex"));
    expect(result.stdout.toString("hex"), result.detail).toBe(ANSWER.toString("hex"));
    expect(result.status, result.detail).toBe(exitCode);
    expect(result.stderr.toString("utf8"), result.detail).toBe("");
  }

  it.each(cells)("runs from %j and passes exit code %i under cmd.exe (Codex)", { timeout: 120_000 }, (folder, code) => {
    check(folder, "codex: cmd /c", code);
  });

  it.each(cells)(
    "runs from %j and passes exit code %i under Windows PowerShell (Claude Code)",
    { timeout: 120_000 },
    (folder, code) => check(folder, "claude: Windows PowerShell", code),
  );

  // CI runners have pwsh; skipping there would silently drop half of the claim.
  it.skipIf(!PWSH && !process.env.CI).each(cells)(
    "runs from %j and passes exit code %i under pwsh (Claude Code)",
    { timeout: 120_000 },
    (folder, code) => {
      expect(PWSH, "pwsh.exe is not on PATH").toBeDefined();
      check(folder, "claude: pwsh", code);
    },
  );

  it("fails, rather than passing silently, when the launcher file is gone", { timeout: 120_000 }, () => {
    const hook = writtenHook("removed (x)", "claude: Windows PowerShell");
    const [executable, args] = start("claude: Windows PowerShell", hook);
    expect(spawnSync(executable, args, { input: INPUT, timeout: 60_000 }).status).toBe(1);
  });
});

// On Windows `bash` on PATH can be WSL's, so Git Bash is found beside git.exe.
function posixShells(): [string, string, string[]][] {
  const onPath = (name: string) =>
    (process.env.PATH ?? "")
      .split(delimiter)
      .map((folder) => join(folder, name))
      .find((path) => existsSync(path));
  if (process.platform === "win32") {
    const git = onPath("git.exe");
    const bash = git && join(git, "..", "..", "bin", "bash.exe");
    return bash && existsSync(bash) ? [["Git Bash", bash, []]] : [];
  }
  const found = (["sh", "bash", "dash"] as const).flatMap((name): [string, string, string[]][] => {
    const path = onPath(name);
    return path ? [[name, path, []]] : [];
  });
  const bash = onPath("bash");
  return bash ? [...found, ["bash --posix", bash, ["--posix"]]] : found;
}

describe("the Windows Claude Code hook under a POSIX shell", () => {
  const shells = posixShells();
  let root: string;

  beforeAll(() => {
    root = makeTemporaryDirectory("wi-hook-posix-");
  });

  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("has a shell to try", () => {
    expect(shells.map(([name]) => name)).not.toEqual([]);
  });

  it.each(shells)("passes silently and starts nothing under %s", (_name, shell, flags) => {
    // A start-up file that fails last, for a bare `exit`, and drops the space from IFS, for an expansion of two words.
    const startup = join(root, "startup.sh");
    writeFileSync(startup, "IFS=$'\\n\\t'\n(exit 2)\n");
    for (const folder of [SPACED, AWKWARD]) {
      const marker = join(root, "started");
      const shimPath = join(root, folder, "launcher");
      mkdirSync(join(root, folder), { recursive: true });
      writeFileSync(shimPath, `#!/bin/sh\necho ran > '${marker.replaceAll("'", "'\\''")}'\n`, { mode: 0o755 });
      const options = {
        homeDirectory: root,
        repositoryRoot: root,
        target: { kind: "launcher" as const, shimPath, skillSourcePath: join(root, "SKILL.md") },
      };
      for (const spec of getClaudeHookSpecs(options, "win32")) {
        const { command } = (spec.expected as { hooks: { command: string }[] }).hooks[0]!;

        const result = spawnSync(shell, [...flags, "-c", command], {
          input: INPUT,
          timeout: 60_000,
          // Below SHLVL 1 a bash whose input is a socket reads ~/.bashrc in place of BASH_ENV.
          env: { ...process.env, SHLVL: "1", BASH_ENV: startup },
        });

        const detail = `${result.status}\n${result.stderr}\n${command}`;
        expect(result.status, detail).toBe(0);
        expect(result.stdout.toString("utf8"), detail).toBe("");
        expect(result.stderr.toString("utf8"), detail).toBe("");
        expect(existsSync(marker), detail).toBe(false);
      }
    }
  });
});
