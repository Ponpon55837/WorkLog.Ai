// RT4-H1: an entry point that decides "I was started from the command line" by comparing two spellings of a path is
// false behind a symlink (os.tmpdir() is /var/folders on macOS, and /var is a link), and then does nothing and exits 0.
// Each command here is started by a path that goes through a symlinked directory, and must still run. A command that
// ran nothing prints nothing and exits 0, so each assertion is about what only a run can produce. The commands that are
// built to dist are thin entry files that call their main unconditionally (RT5-L3): there is no "was I started?" test to
// get wrong, and this is the process-level proof that they run behind a link.
import { rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";
import { hookSandbox, type HookSandbox } from "../helpers/hook-sandbox.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const directories: string[] = [];
const sandboxes: HookSandbox[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  for (const sandbox of sandboxes.splice(0)) sandbox.dispose();
});

/** A directory that is a symlink to `target` ("junction" is what a Windows runner may create without privileges). */
function linkTo(target: string): string {
  const parent = makeTemporaryDirectory("wi-entry-link-");
  directories.push(parent);
  const link = join(parent, "link");
  symlinkSync(target, link, "junction");
  return link;
}

describe("a command started through a symlinked directory", () => {
  const through = (link: string, file: string, ...args: string[]) =>
    spawnBounded(process.execPath, [join(link, file), ...args], { cwd: tmpdir() });

  it("runs an unbundled script (import.meta.main)", () => {
    const run = through(linkTo(repository), "scripts/check-sqlite-version.mjs");
    expect(run.stdout).toMatch(/^Node\.js \S+ bundles SQLite /);
  });

  it("runs the entries of apps/server that are built to dist", commands(2), () => {
    const link = linkTo(repository);
    const service = through(link, "apps/server/dist/service-cli.js");
    expect(service.status).toBe(2);
    expect(service.stderr).toContain("pnpm service:status");
    expect(through(link, "apps/server/dist/cli.js").stdout).toContain("pnpm db:maintain");
  });

  it("runs the entry of apps/mcp that is built to dist", () => {
    const run = through(linkTo(repository), "apps/mcp/dist/eval-recall.js");
    expect(run.status).toBe(1);
    expect(run.stderr + run.stdout).toContain("pnpm eval:recall");
  });

  it("runs the diagnosis of apps/server (doctor)", () => {
    const sandbox = hookSandbox();
    sandboxes.push(sandbox);
    const run = spawnBounded(process.execPath, [join(linkTo(repository), "apps/server/dist/doctor.js")], {
      cwd: tmpdir(),
      env: sandbox.environment(),
    });
    expect(run.stdout).toMatch(/^Work Intelligence 唯讀診斷\n/);
  });
});

// The two hook reminders, started as the agents start them. The sandbox gives one Stop event to both: each answers it
// differently and keeps its markers in a directory of its own, so each assertion is about which of them ran and that the
// other did not.
describe("the finalize reminders started through a symlinked directory", () => {
  const stopped = () => {
    const sandbox = hookSandbox();
    sandboxes.push(sandbox);
    return sandbox;
  };

  it("runs the Claude reminder and not the Codex one", () => {
    const sandbox = stopped();
    const run = sandbox.run(join(linkTo(repository), "apps/mcp/dist/finalize-reminder.js"));
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ decision: "block", hookSpecificOutput: { hookEventName: "Stop" } });
    expect(sandbox.markers()).toEqual({ claude: ["<key>"], codex: ["<key>.dirty"] });
  });

  it("runs the Codex reminder and not the Claude one", () => {
    const sandbox = stopped();
    const run = sandbox.run(join(linkTo(repository), "apps/mcp/dist/codex-finalize-reminder.js"));
    expect(run.status).toBe(0);
    const answer = JSON.parse(run.stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({ decision: "block" });
    expect(answer).not.toHaveProperty("hookSpecificOutput");
    expect(sandbox.markers()).toEqual({ claude: [], codex: ["<key>.dirty", "<key>.reminded"] });
  });
});
