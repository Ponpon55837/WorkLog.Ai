import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";
import { UNSUPPORTED_NODE_EXIT_CODE } from "../../plugins/work-intelligence/scripts/node-range.mjs";
import { betweenPolls, letPass } from "../helpers/waits.js";

const RUNNER = join(__dirname, "..", "..", "scripts", "service-runner.mjs");
// Every character here is legal in a file name on all three platforms and split or rewritten by cmd.exe or PowerShell.
const AWKWARD_NAME = "wi & (x) @y 100% ^z !q 'r ’s";
// Stands in for scripts/start.mjs: records where and with what database it was started.
const FAKE_START = [
  'import { writeFileSync } from "node:fs";',
  'import process from "node:process";',
  "writeFileSync(",
  "  process.env.WI_RUNNER_TEST_OUTPUT,",
  "  JSON.stringify({ cwd: process.cwd(), database: process.env.WORK_INTELLIGENCE_DB, backups: process.env.WORK_INTELLIGENCE_BACKUP_DIR }),",
  ");",
  'process.stdout.write("fake start ran\\n");',
  "",
].join("\n");

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("service runner", () => {
  it("starts scripts/start.mjs with Node directly, from a repository path cmd.exe and PowerShell would split", () => {
    // The real path, so the child's cwd compares equal on macOS (/private/var) and Windows (8.3 short names).
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-service-runner-")));
    directories.push(root);
    const repositoryRoot = join(root, AWKWARD_NAME);
    mkdirSync(join(repositoryRoot, "scripts"), { recursive: true });
    writeFileSync(join(repositoryRoot, "scripts", "start.mjs"), FAKE_START);
    const outputPath = join(root, "output.json");
    const databasePath = join(repositoryRoot, "data", "work-intelligence.sqlite");
    const backupDirectory = join(repositoryRoot, "data", "backups");
    const logPath = join(root, `logs ${AWKWARD_NAME}`, "server.log");
    // The legacy fourth argument, the pnpm path, no longer has to exist: configs written by 1.7.31 still pass it.
    const missingPackageManager = join(root, "missing", process.platform === "win32" ? "pnpm.cmd" : "pnpm");

    const result = spawnSync(
      process.execPath,
      [RUNNER, repositoryRoot, databasePath, backupDirectory, missingPackageManager, logPath],
      { encoding: "utf8", timeout: 30_000, env: { ...process.env, WI_RUNNER_TEST_OUTPUT: outputPath } },
    );

    const log = readFileSync(logPath, "utf8");
    expect(result.status, `${result.stderr}\n${log}`).toBe(0);
    expect(JSON.parse(readFileSync(outputPath, "utf8"))).toEqual({
      cwd: repositoryRoot,
      database: databasePath,
      backups: backupDirectory,
    });
    expect(log).toContain("fake start ran");
    expect(log).toContain("The server stopped (code=0");
  });

  // Signals cannot be caught on Windows, where the scheduler ends the runner's process tree instead.
  it.skipIf(process.platform === "win32")(
    "after the server refuses this Node.js, says so once and waits for the service manager instead of exiting",
    async () => {
      const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-service-runner-")));
      directories.push(root);
      mkdirSync(join(root, "scripts"), { recursive: true });
      writeFileSync(join(root, "scripts", "start.mjs"), `process.exit(${UNSUPPORTED_NODE_EXIT_CODE});\n`);
      const logPath = join(root, "logs", "server.log");
      const runner = spawn(
        process.execPath,
        [RUNNER, root, join(root, "db.sqlite"), join(root, "backups"), "pnpm", logPath],
        {
          stdio: "ignore",
        },
      );
      const exited = new Promise<number | null>((resolve) => runner.once("exit", (code) => resolve(code)));
      const deadline = Date.now() + 20_000;
      const readLog = (): string => {
        try {
          return readFileSync(logPath, "utf8");
        } catch {
          return "";
        }
      };
      while (!readLog().includes("Not restarting") && Date.now() < deadline) {
        await betweenPolls(50);
      }
      // Still running after the refusal: a service manager sees no exit to restart on.
      await letPass(300, "a runner that ends after its refusal would have ended");
      expect(runner.exitCode, readLog()).toBeNull();
      runner.kill("SIGTERM");
      expect(await exited).toBe(0);
      const log = readLog();
      expect(log).toContain(`The server stopped (code=${UNSUPPORTED_NODE_EXIT_CODE}`);
      expect(log.match(/Not restarting/g)).toHaveLength(1);
    },
    30_000,
  );

  it("refuses a configuration with a missing argument", () => {
    const result = spawnSync(process.execPath, [RUNNER, "only-one"], { encoding: "utf8", timeout: 30_000 });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("invalid configuration");
  });
});
