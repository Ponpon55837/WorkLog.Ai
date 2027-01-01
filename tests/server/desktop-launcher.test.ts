import { execFile, spawnSync } from "node:child_process";
import nodeConsole from "node:console";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publishIntegrationRecord } from "../../packages/desktop-core/src/integration/index.js";
import {
  resolveDesktopApp,
  resolveDesktopLauncher,
  runDesktopLauncher,
} from "../../scripts/entry/desktop-integration.mjs";
import { betweenPolls, letPass } from "../helpers/waits.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scriptsDirectory = join(repositoryRoot, "scripts/entry");
const dashboardScript = join(repositoryRoot, "scripts/dashboard.mjs");
const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const root = process.env.WORK_INTELLIGENCE_TEST_TMP?.trim() || tmpdir();
  // The launcher answers with real paths; on macOS the temporary folder is reached through a link.
  const directory = realpathSync.native(mkdtempSync(join(root, "work-intelligence-launcher-")));
  temporaryDirectories.push(directory);
  return directory;
}

/** The test runner's environment (Windows needs SystemRoot and friends) without any Work Intelligence location. */
function inheritedEnvironment(): NodeJS.ProcessEnv {
  const inherited = { ...process.env };
  const isolatedNames = new Set([
    "HOME",
    "USERPROFILE",
    "WORK_INTELLIGENCE_HOME",
    "WORK_INTELLIGENCE_CONFIG_DIR",
    "WORK_INTELLIGENCE_DB",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
  ]);
  for (const name of Object.keys(inherited)) {
    if (isolatedNames.has(name.toUpperCase())) delete inherited[name];
  }
  return inherited;
}

function run(script: string, args: string[], environment: NodeJS.ProcessEnv, input = "") {
  const home = environment.HOME ?? environment.USERPROFILE ?? tmpdir();
  return spawnSync(process.execPath, [script, ...args], {
    input,
    encoding: "utf8",
    env: {
      ...inheritedEnvironment(),
      HOME: home,
      USERPROFILE: home,
      WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      ...environment,
    },
  });
}

function spawnAsync(script: string, environment: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  const home = environment.HOME ?? tmpdir();
  return new Promise((resolveRun) => {
    execFile(
      process.execPath,
      [script],
      {
        env: {
          ...inheritedEnvironment(),
          HOME: home,
          USERPROFILE: home,
          WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
          ...environment,
        },
        timeout: 30_000,
      },
      (_error, stdout, stderr) => resolveRun({ stdout, stderr }),
    );
  });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const LAUNCHER_SHIM = (exitCode: number, delay = "") =>
  `#!/bin/sh\n${delay}printf 'launcher:%s:' "$1"\ncat\necho shim-diagnostic >&2\nexit ${exitCode}\n`;
const APP_STUB = '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$(dirname "$0")/app-arguments.txt"\n';

interface FakeDesktop {
  readonly runtimeRoot: string;
  readonly launcherPath: string;
  readonly appExecutable: string;
  readonly recordFile: string;
  readonly appArguments: string;
}

async function fakeDesktop(home: string, options: { exitCode?: number; shim?: string; record?: boolean } = {}) {
  const runtimeRoot = join(home, "Work Intelligence", "runtime");
  const launcherPath = join(runtimeRoot, "bin", "work-intelligence-launcher");
  const appExecutable = join(home, "Work Intelligence", "app", "work-intelligence-app");
  const runtime = join(runtimeRoot, "runtimes", "r1");
  mkdirSync(join(runtimeRoot, "bin"), { recursive: true });
  mkdirSync(runtime, { recursive: true });
  mkdirSync(dirname(appExecutable), { recursive: true });
  writeFileSync(launcherPath, options.shim ?? LAUNCHER_SHIM(options.exitCode ?? 4), { mode: 0o755 });
  writeFileSync(appExecutable, APP_STUB, { mode: 0o755 });
  chmodSync(launcherPath, 0o755);
  writeFileSync(join(runtimeRoot, "current"), "r1\n");
  writeFileSync(join(runtime, "runtime-launch.txt"), "node\n");
  writeFileSync(join(runtime, "node"), "");
  writeFileSync(join(runtime, "launcher.mjs"), "");
  // The launcher trusts only entries nobody else can write, whatever umask the test runner has.
  for (const directory of [runtimeRoot, join(runtimeRoot, "bin")]) chmodSync(directory, 0o755);
  const recordFile = join(home, ".work-intelligence", "desktop-integration.json");
  if (options.record !== false) {
    await publishIntegrationRecord(recordFile, { runtimeRoot, appExecutable, appVersion: "1.0.0" });
    chmodSync(dirname(recordFile), 0o755);
  }
  return {
    runtimeRoot,
    launcherPath,
    appExecutable,
    recordFile,
    appArguments: join(dirname(appExecutable), "app-arguments.txt"),
  };
}

function rewriteRecord(desktop: FakeDesktop, change: (record: Record<string, unknown>) => Record<string, unknown>) {
  const record = JSON.parse(readFileSync(desktop.recordFile, "utf8")) as Record<string, unknown>;
  writeFileSync(desktop.recordFile, JSON.stringify(change(record)));
}

async function waitForFile(path: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const content = existsSync(path) ? readFileSync(path, "utf8") : "";
    if (content) return content;
    await betweenPolls(50);
  }
  throw new Error(`${path} did not appear`);
}

/** The bin/ of the standalone package as the build lays it out, with a stub where the bundled server would be. */
function standaloneBin(home: string): string {
  const root = join(home, "package");
  mkdirSync(join(root, "bin"), { recursive: true });
  mkdirSync(join(root, "libexec/apps/server/dist"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module", engines: { node: ">=24" } }));
  writeFileSync(
    join(root, "libexec/apps/server/dist/standalone-cli.js"),
    'export const runStandaloneCli = async (args) => { process.stdout.write(`bundled:${args.join(" ")}`); return 0; };',
  );
  cpSync(join(repositoryRoot, "scripts/standalone/work-intelligence.mjs"), join(root, "bin/work-intelligence.mjs"));
  for (const name of ["desktop-integration.mjs", "display-language.mjs", "node-range.mjs"]) {
    cpSync(join(scriptsDirectory, name), join(root, "bin", name));
  }
  return join(root, "bin/work-intelligence.mjs");
}

function lookup(home: string) {
  return { environment: { WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence") }, home };
}

describe.skipIf(process.platform === "win32")("the standalone package with the desktop App", () => {
  it("runs the App's fixed launcher for mcp with stdio and exit code passed through", async () => {
    const home = temporaryDirectory();
    await fakeDesktop(home);
    const result = run(standaloneBin(home), ["mcp"], { HOME: home }, "ping");
    expect(result.stdout).toBe("launcher:mcp:ping");
    expect(result.status).toBe(4);
  });

  it("runs its own server for every other command", async () => {
    const home = temporaryDirectory();
    await fakeDesktop(home);
    expect(run(standaloneBin(home), ["check"], { HOME: home }).stdout).toBe("bundled:check");
  });

  it("accepts group-writable folders, as a umask-002 system creates them (ADR-15 refuses world-writable only)", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    for (const directory of [desktop.runtimeRoot, join(desktop.runtimeRoot, "bin"), dirname(desktop.recordFile)]) {
      chmodSync(directory, 0o775);
    }
    expect(run(standaloneBin(home), ["mcp"], { HOME: home }, "ping").stdout).toBe("launcher:mcp:ping");
  });

  it("says why it did not use a launcher whose runtime is not ready, and runs its own server", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    rmSync(join(desktop.runtimeRoot, "current"));
    const result = run(standaloneBin(home), ["mcp"], { HOME: home }, "x");
    expect(result.stdout).toBe("bundled:mcp");
    expect(result.stderr).toContain("launcher is not used");
    expect(result.stderr).toContain("current");
  });

  it("passes a user-configured WORK_INTELLIGENCE_DB through the launcher to the server", async () => {
    const home = temporaryDirectory();
    await fakeDesktop(home, { shim: `#!/bin/sh\nprintf '%s' "$WORK_INTELLIGENCE_DB"\n` });
    const database = join(home, "chosen.sqlite");
    expect(run(standaloneBin(home), ["mcp"], { HOME: home, WORK_INTELLIGENCE_DB: database }).stdout).toBe(database);
  });
});

describe.skipIf(process.platform === "win32")("the desktop record", () => {
  const unusable: Array<[string, (desktop: FakeDesktop) => void | Promise<void>]> = [
    ["no record", (desktop) => rmSync(desktop.recordFile)],
    ["a record that is not JSON", (desktop) => writeFileSync(desktop.recordFile, "{")],
    ["a record with an extra field", (desktop) => rewriteRecord(desktop, (record) => ({ ...record, extra: 1 }))],
    ["a record of another version", (desktop) => rewriteRecord(desktop, (record) => ({ ...record, version: 2 }))],
    [
      "a relative launcher path",
      (desktop) => rewriteRecord(desktop, (record) => ({ ...record, launcherPath: "bin/work-intelligence-launcher" })),
    ],
    [
      "a launcher outside runtimeRoot/bin",
      (desktop) => {
        const stray = join(dirname(desktop.runtimeRoot), "stray-launcher");
        writeFileSync(stray, LAUNCHER_SHIM(0), { mode: 0o755 });
        rewriteRecord(desktop, (record) => ({ ...record, launcherPath: stray }));
      },
    ],
    [
      "a launcher path with .. segments",
      (desktop) =>
        rewriteRecord(desktop, (record) => ({
          ...record,
          launcherPath: `${desktop.runtimeRoot}/bin/../bin/work-intelligence-launcher`,
        })),
    ],
    ["a stale record whose shim was removed", (desktop) => rmSync(desktop.launcherPath)],
    [
      "a shim that is a symlink",
      (desktop) => {
        const real = join(dirname(desktop.runtimeRoot), "real-launcher");
        writeFileSync(real, LAUNCHER_SHIM(0), { mode: 0o755 });
        rmSync(desktop.launcherPath);
        symlinkSync(real, desktop.launcherPath);
      },
    ],
    [
      "a bin directory that is a symlink",
      (desktop) => {
        const elsewhere = join(dirname(desktop.runtimeRoot), "elsewhere");
        cpSync(join(desktop.runtimeRoot, "bin"), elsewhere, { recursive: true });
        rmSync(join(desktop.runtimeRoot, "bin"), { recursive: true });
        symlinkSync(elsewhere, join(desktop.runtimeRoot, "bin"), "dir");
      },
    ],
    ["a record file everyone can write", (desktop) => chmodSync(desktop.recordFile, 0o666)],
    ["a config directory everyone can write", (desktop) => chmodSync(dirname(desktop.recordFile), 0o777)],
    ["a runtime root everyone can write", (desktop) => chmodSync(desktop.runtimeRoot, 0o777)],
    ["a bin directory everyone can write", (desktop) => chmodSync(join(desktop.runtimeRoot, "bin"), 0o777)],
    ["a shim everyone can write", (desktop) => chmodSync(desktop.launcherPath, 0o777)],
    [
      "a runtime root that is a symlink",
      (desktop) => {
        const elsewhere = join(dirname(desktop.runtimeRoot), "elsewhere-root");
        cpSync(desktop.runtimeRoot, elsewhere, { recursive: true });
        rmSync(desktop.runtimeRoot, { recursive: true });
        symlinkSync(elsewhere, desktop.runtimeRoot, "dir");
      },
    ],
    ["a missing runtime pointer (current)", (desktop) => rmSync(join(desktop.runtimeRoot, "current"))],
    [
      "a runtime pointer that is a symlink",
      (desktop) => {
        const real = join(dirname(desktop.runtimeRoot), "real-current");
        writeFileSync(real, "r1\n");
        rmSync(join(desktop.runtimeRoot, "current"));
        symlinkSync(real, join(desktop.runtimeRoot, "current"));
      },
    ],
    [
      "a runtime without its launch file",
      (desktop) => rmSync(join(desktop.runtimeRoot, "runtimes/r1/runtime-launch.txt")),
    ],
    [
      "a shim that is a directory",
      (desktop) => {
        rmSync(desktop.launcherPath);
        mkdirSync(desktop.launcherPath);
      },
    ],
  ];

  it("is usable as written by the App", async () => {
    const home = temporaryDirectory();
    await fakeDesktop(home);
    expect(resolveDesktopLauncher(lookup(home))).toBeDefined();
  });

  it.each(unusable)("is refused when it is unusable: %s", async (_name, spoil) => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    await spoil(desktop);
    expect(resolveDesktopLauncher(lookup(home))).toBeUndefined();
  });

  it("is refused when the record, runtime or shim belongs to another user", async () => {
    const home = temporaryDirectory();
    await fakeDesktop(home);
    const uid = process.getuid?.() ?? 0;
    expect(resolveDesktopLauncher({ ...lookup(home), uid })).toBeDefined();
    expect(resolveDesktopLauncher({ ...lookup(home), uid: uid + 1 })).toBeUndefined();
  });

  it("gives no App to a WORK_INTELLIGENCE_HOME checkout, a removed App or a symlinked executable", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    const options = lookup(home);
    expect(resolveDesktopApp(options)).toBe(desktop.appExecutable);
    expect(
      resolveDesktopApp({ ...options, environment: { ...options.environment, WORK_INTELLIGENCE_HOME: home } }),
    ).toBeUndefined();
    const real = join(home, "real-app");
    writeFileSync(real, APP_STUB, { mode: 0o755 });
    rmSync(desktop.appExecutable);
    expect(resolveDesktopApp(options)).toBeUndefined();
    symlinkSync(real, desktop.appExecutable);
    expect(resolveDesktopApp(options)).toBeUndefined();
  });
});

describe("runDesktopLauncher with an injected spawn", () => {
  function fakes() {
    const host = Object.assign(new EventEmitter(), { exitCode: undefined as number | undefined });
    const child = Object.assign(new EventEmitter(), {
      pid: 777,
      exitCode: null as number | null,
      signalCode: null as string | null,
      killed: false,
      kill() {
        this.killed = true;
        return true;
      },
    });
    return { host: host as unknown as NodeJS.Process, child };
  }
  const launcherPlan = { command: "launcher", args: ["x"], windowsVerbatimArguments: false };

  it("ends with exit 1 and one stderr line when spawn throws", () => {
    const spawnProcess = () => {
      throw new Error("EAGAIN");
    };
    const stderr = vi.spyOn(nodeConsole, "error").mockImplementation(() => undefined);
    const mcp = fakes();
    runDesktopLauncher(launcherPlan, { spawnProcess, host: mcp.host });
    expect(mcp.host.exitCode).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("EAGAIN"));
    stderr.mockRestore();
  });

  async function signalOnWindows(options: { exited?: boolean; taskkill?: "ok" | "fails" | "missing" }) {
    const { host, child } = fakes();
    if (options.exited) child.exitCode = 0;
    const killers: Array<{ file: string; args: readonly string[] }> = [];
    const spawnProcess = (file: string, args: readonly string[]) => {
      if (file === launcherPlan.command) return child;
      killers.push({ file, args });
      const killer = new EventEmitter();
      queueMicrotask(() => {
        if (options.taskkill === "missing") killer.emit("error", new Error("ENOENT"));
        else killer.emit("exit", options.taskkill === "fails" ? 128 : 0);
      });
      return killer;
    };
    runDesktopLauncher(launcherPlan, {
      platform: "win32",
      environment: { SystemRoot: "C:\\Windows" },
      spawnProcess,
      host,
    });
    host.emit("SIGTERM");
    await letPass(50, "the signal has been handled, which the launcher does not report");
    return { child, killers };
  }

  it("stops the whole launcher tree on a signal, with System32 taskkill /T /F on Windows", async () => {
    const { child, killers } = await signalOnWindows({ taskkill: "ok" });
    expect(killers).toEqual([{ file: "C:\\Windows\\System32\\taskkill.exe", args: ["/PID", "777", "/T", "/F"] }]);
    expect(child.killed).toBe(false);
  });

  it.each(["fails", "missing"] as const)("falls back to killing the child when taskkill %s", async (taskkill) => {
    expect((await signalOnWindows({ taskkill })).child.killed).toBe(true);
  });

  it("kills nothing once the child has exited (its pid may be reused)", async () => {
    const { child, killers } = await signalOnWindows({ exited: true, taskkill: "ok" });
    expect(killers).toEqual([]);
    expect(child.killed).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("pnpm dashboard with the App recorded", () => {
  async function listen(handler: Parameters<typeof createServer>[1]) {
    const server = createServer(handler);
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return { port, close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())) };
  }

  it("prints the URL of a server that already answers and does not start the App", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    const answering = await listen((request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(request.url === "/api/health" ? { ok: true, database: "ok" } : {}));
    });
    try {
      const result = await spawnAsync(dashboardScript, {
        HOME: home,
        WORK_INTELLIGENCE_PORT: String(answering.port),
      });
      expect(result.stdout).toBe(`Dashboard: http://127.0.0.1:${answering.port}\n`);
      await letPass(300, "a desktop App started by mistake would have written its arguments");
      expect(existsSync(desktop.appArguments)).toBe(false);
    } finally {
      await answering.close();
    }
  });

  it("hands over to the App when the port is busy with something that is not Work Intelligence", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    const busy = await listen((_request, response) => response.end("not us"));
    try {
      const result = await spawnAsync(dashboardScript, { HOME: home, WORK_INTELLIGENCE_PORT: String(busy.port) });
      expect(result.stdout).toContain("The App opens the Dashboard");
      expect(await waitForFile(desktop.appArguments)).toBe("--open-dashboard\n");
    } finally {
      await busy.close();
    }
  });

  it("hands the dashboard to the App with --open-dashboard and starts no server", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    const result = run(dashboardScript, ["--open"], { HOME: home, WORK_INTELLIGENCE_PORT: "65532" });
    expect(result).toMatchObject({ status: 0, stderr: "" });
    expect(result.stdout).toContain("desktop App");
    expect(await waitForFile(desktop.appArguments)).toBe("--open-dashboard\n");
  });

  it("starts the App without the Electron host variables an Agent app may carry", async () => {
    const home = temporaryDirectory();
    const desktop = await fakeDesktop(home);
    writeFileSync(
      desktop.appExecutable,
      '#!/bin/sh\nprintf \'%s|%s\' "${ELECTRON_RUN_AS_NODE-unset}" "${ELECTRON_NO_ASAR-unset}" > "$(dirname "$0")/app-arguments.txt"\n',
      { mode: 0o755 },
    );
    run(dashboardScript, [], {
      HOME: home,
      WORK_INTELLIGENCE_PORT: "65532",
      ELECTRON_RUN_AS_NODE: "1",
      ELECTRON_NO_ASAR: "1",
    });
    expect(await waitForFile(desktop.appArguments)).toBe("unset|unset");
  });
});
