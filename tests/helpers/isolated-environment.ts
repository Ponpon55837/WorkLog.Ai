/** Vitest setup shared by every suite: repoints HOME, config dirs, the database and ports into a temp root so no test touches real user data, the checkout's
 * data/ folder or port 3210. Strict snapshot comparison runs only in CI or with WORK_INTELLIGENCE_ISOLATION_STRICT=1; locally a real Agent session may
 * rewrite those paths (an MCP server on this checkout writes data/). */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { processesLeft } from "./processes-left.js";
import { makeTemporaryDirectory, removeTemporaryDirectories } from "./temporary-directory.js";
import { temporaryDirectoryEnvironment } from "./temporary-environment.js";

export const FORBIDDEN_PORT = 3210;
/** A port nothing is expected to listen on; stands in for WORK_INTELLIGENCE_PORT when a test sets none. */
export const SENTINEL_PORT = "65533";

export interface IsolatedEnvironment {
  readonly realHome: string;
  readonly root: string;
  readonly home: string;
  /** WORK_INTELLIGENCE_DB for every test: without it a checkout resolves the database to its own data/ folder. */
  readonly databasePath: string;
}

// From the passwd entry, which HOME/USERPROFILE do not influence.
const REAL_HOME = os.userInfo().homedir;
const REAL_APPDATA = process.env.APPDATA;
// import.meta.dirname, not a URL from import.meta.url, which the web suite's browser-like environment rewrites.
const CHECKOUT_DATA = join(import.meta.dirname, "..", "..", "data");

const root = makeTemporaryDirectory("wi-test-isolation-");
const home = join(root, "home");
const databasePath = join(root, "data", "work-intelligence.sqlite");

export const isolatedEnvironment: IsolatedEnvironment = { realHome: REAL_HOME, root, home, databasePath };

/**
 * The real places the isolation stands in for; `afterAll` below fails CI when one of them changed.
 * @internal test-only
 */
export function sensitivePaths(): string[] {
  const paths = [
    join(REAL_HOME, ".work-intelligence"),
    join(REAL_HOME, ".codex"),
    join(REAL_HOME, ".claude"),
    join(REAL_HOME, ".claude.json"),
    join(REAL_HOME, "Library", "Application Support", "Claude"),
    join(REAL_HOME, ".config", "Claude"),
    CHECKOUT_DATA,
  ];
  if (REAL_APPDATA) {
    paths.push(join(REAL_APPDATA, "Claude"));
  }
  return paths;
}

/**
 * Names, sizes and mtimes. One level for the home paths (~/.claude is large); `recursive` for the checkout's data/, where a
 * test writing into an existing backups/ or transfer folder would not change the top level.
 * @internal test-only
 */
export function fingerprint(path: string, recursive = false): string {
  if (!existsSync(path)) {
    return "absent";
  }
  const stat = statSync(path);
  if (!stat.isDirectory()) {
    return `file:${stat.size}:${stat.mtimeMs}`;
  }
  const entries = readdirSync(path, { withFileTypes: true })
    .map((entry) => {
      if (entry.isDirectory()) {
        return recursive ? `${entry.name}/{${fingerprint(join(path, entry.name), true)}}` : `${entry.name}/`;
      }
      try {
        const child = statSync(join(path, entry.name));
        return `${entry.name}:${child.size}:${child.mtimeMs}`;
      } catch {
        return entry.name;
      }
    })
    .sort();
  return `dir:${stat.mtimeMs}:${entries.join("|")}`;
}

/**
 * The files under `directory` that this process still holds, removed ones too: Windows refuses that removal, so this
 * is what fails there. A removed `.spill` is left out, which the product holds that way on purpose. Linux only.
 * @internal test-only
 */
export function openFilesUnder(directory: string): string[] {
  const open: string[] = [];
  for (const descriptor of readdirSync("/proc/self/fd")) {
    try {
      const target = readlinkSync(`/proc/self/fd/${descriptor}`);
      if (target.startsWith(`${directory}/`) && !target.endsWith(".spill (deleted)")) open.push(target);
    } catch {
      // Closed since it was listed.
    }
  }
  return open;
}

function snapshotRealHome(): Map<string, string> {
  return new Map(sensitivePaths().map((path) => [path, fingerprint(path, path === CHECKOUT_DATA)]));
}

function isolatedValues(): Record<string, string> {
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
    WORK_INTELLIGENCE_DB: databasePath,
    WORK_INTELLIGENCE_PORT: SENTINEL_PORT,
  };
}

function requestedPort(args: unknown[]): number | undefined {
  const first = args[0];
  if (Array.isArray(first)) {
    return requestedPort(first);
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    return Number(first);
  }
  if (typeof first === "object" && first !== null && "port" in first) {
    const port = Number((first as { port: unknown }).port);
    return Number.isNaN(port) ? undefined : port;
  }
  return undefined;
}

const PATCHED = Symbol.for("work-intelligence.test-isolation.port-guard");

function guardForbiddenPort(): void {
  const targets: Array<{ prototype: Record<string, unknown>; method: "connect" | "listen" }> = [
    { prototype: net.Socket.prototype as unknown as Record<string, unknown>, method: "connect" },
    { prototype: net.Server.prototype as unknown as Record<string, unknown>, method: "listen" },
  ];
  for (const { prototype, method } of targets) {
    const original = prototype[method] as ((...args: unknown[]) => unknown) & Record<symbol, unknown>;
    if (original[PATCHED]) {
      continue;
    }
    const guarded = function (this: unknown, ...args: unknown[]): unknown {
      if (requestedPort(args) === FORBIDDEN_PORT) {
        throw new Error(
          `Test isolation: tests must not ${method} on port ${FORBIDDEN_PORT}; use port 0 or inject one.`,
        );
      }
      return original.apply(this, args);
    } as ((...args: unknown[]) => unknown) & Record<symbol, unknown>;
    guarded[PATCHED] = true;
    prototype[method] = guarded;
  }
}

function isStrict(): boolean {
  const flag = process.env.WORK_INTELLIGENCE_ISOLATION_STRICT;
  return flag === undefined ? Boolean(process.env.CI) : flag !== "0";
}

/**
 * Puts the temporary directory of the test behind a link, as macOS has it, so a path a test did not resolve fails here
 * too. Linux only: macOS needs no second one, and a link and a longer path would be untried on Windows.
 */
function linkTemporaryDirectory(): void {
  if (process.platform !== "linux") return;
  const linked = join(root, "linked");
  mkdirSync(join(root, "temporary"));
  symlinkSync(join(root, "temporary"), linked);
  Object.assign(process.env, temporaryDirectoryEnvironment(linked));
}

function applyIsolation(): void {
  for (const directory of [
    home,
    join(home, "AppData", "Roaming"),
    join(home, "AppData", "Local"),
    join(home, ".config"),
    join(home, ".local", "share"),
    join(home, ".local", "state"),
    join(home, ".codex"),
    join(home, ".claude"),
    join(home, ".work-intelligence"),
  ]) {
    mkdirSync(directory, { recursive: true });
  }
  Object.assign(process.env, isolatedValues());
  // The assertions read 繁體中文 text; without this the language of the machine running the tests would decide it.
  writeFileSync(join(home, ".work-intelligence", "display-language.json"), '{"language":"zh-TW"}\n', { mode: 0o600 });
  // The backup folder then follows the database into the temp root; WORK_INTELLIGENCE_HOME would link another checkout.
  for (const name of ["WORK_INTELLIGENCE_HOME", "WORK_INTELLIGENCE_BACKUP_DIR"]) {
    delete process.env[name];
  }
  guardForbiddenPort();
  linkTemporaryDirectory();
}

const before = snapshotRealHome();
const temporaryDirectory = realpathSync.native(os.tmpdir());
applyIsolation();

// Registered first, so it runs after the file's own cleanup and after the isolation check below.
afterAll(() => {
  const open = process.platform === "linux" ? openFilesUnder(temporaryDirectory) : [];
  if (open.length > 0) {
    throw new Error(
      `Still open when the tests of this file ended (close it before its folder goes):\n${open.join("\n")}`,
    );
  }
});

afterAll(() => {
  const violations: string[] = [];
  if (os.homedir() === REAL_HOME) {
    violations.push(
      `os.homedir() resolves to the real home (${REAL_HOME}); a test removed or replaced HOME/USERPROFILE without restoring it.`,
    );
  }
  for (const [path, previous] of before) {
    if (fingerprint(path, path === CHECKOUT_DATA) !== previous) {
      violations.push(`${path} changed while the tests ran.`);
    }
  }
  removeTemporaryDirectories();
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  if (violations.length === 0) {
    return;
  }
  const message = `Test isolation violated:\n${violations.join("\n")}`;
  if (isStrict()) {
    throw new Error(message);
  }
  // Locally a real Agent session may legitimately touch these paths; only report homedir problems as errors.
  if (violations.some((violation) => violation.startsWith("os.homedir()"))) {
    throw new Error(message);
  }
  // Home paths stay silent: a local Agent rewrites them all the time, so every test file would warn.
  if (violations.some((violation) => violation.startsWith(CHECKOUT_DATA))) {
    console.warn(
      `Test isolation: ${CHECKOUT_DATA} changed while the tests ran. Unless a Work Intelligence server or MCP on this checkout was running, a test wrote there.`,
    );
  }
});

// Registered last, so it runs before the folders go: a process that still runs holds files in them, and may write there again.
afterAll(async () => {
  const left = process.platform === "linux" ? await processesLeft(root) : [];
  if (left.length > 0) {
    throw new Error(`Still running when the tests of this file ended (stop it and wait for it):\n${left.join("\n")}`);
  }
});
