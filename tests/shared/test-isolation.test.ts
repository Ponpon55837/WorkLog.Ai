import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  fingerprint,
  FORBIDDEN_PORT,
  isolatedEnvironment,
  openFilesUnder,
  sensitivePaths,
  SENTINEL_PORT,
} from "../helpers/isolated-environment.js";
import { isolatedEnvironmentSetup } from "../helpers/isolated-environment-setup.js";
import { processesLeft } from "../helpers/processes-left.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const repositoryRoot = resolve(import.meta.dirname, "../..");

function sourceFiles(directory: string, extensions: readonly string[]): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sourceFiles(path, extensions);
    }
    return extensions.some((extension) => entry.name.endsWith(extension)) ? [path] : [];
  });
}

function relativePath(path: string): string {
  return relative(repositoryRoot, path).split(sep).join("/");
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path !== "" && !path.startsWith("..") && !isAbsolute(path);
}

/** By the names on disk, of a path that need not exist: Windows and a linked home spell one folder in two ways. */
function realPath(path: string): string {
  return existsSync(path) ? realpathSync.native(path) : join(realPath(dirname(path)), basename(path));
}

describe.runIf(process.platform === "linux")("the files a test leaves open", () => {
  it("names a held file, removed or not, and neither a closed one nor a removed .spill", () => {
    const folder = makeTemporaryDirectory("wi-open-files-");
    const [kept, removed, spill] = ["kept.db", "removed.db", "removed.spill"].map((name) => join(folder, name));
    const held = [kept!, removed!, spill!].map((path) => openSync(path, "w"));
    rmSync(removed!);
    rmSync(spill!);
    expect(openFilesUnder(folder).sort()).toEqual([kept, `${removed} (deleted)`]);
    held.forEach((descriptor) => closeSync(descriptor));
    expect(openFilesUnder(folder)).toEqual([]);
    rmSync(folder, { recursive: true });
  });
});

describe.runIf(process.platform === "linux")("the processes a test leaves running", () => {
  const waits = "process.stdout.write('ready'); setInterval(() => {}, 1_000)";

  it("names a child, and neither one that ended nor one that was told to stop", async () => {
    const folder = makeTemporaryDirectory("wi-processes-");
    const child = spawn(process.execPath, ["-e", waits], { stdio: ["ignore", "pipe", "inherit"] });
    await once(child.stdout, "data");
    expect(await processesLeft(folder, 0)).toEqual([expect.stringMatching(new RegExp(`^${child.pid} .*setInterval`))]);
    child.kill("SIGKILL");
    expect(await processesLeft(folder)).toEqual([]);
  });

  it("names the child of a child that is gone, by the folder in its environment", async () => {
    const folder = makeTemporaryDirectory("wi-processes-");
    const script = `const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", ${JSON.stringify(waits)}], { detached: true, stdio: "ignore" });
      process.stdout.write(String(child.pid)); child.unref();`;
    const started = spawnSync(process.execPath, ["-e", script], {
      encoding: "utf8",
      env: { ...process.env, WI_SYNTHETIC_FOLDER: folder },
    });
    expect(await processesLeft(folder, 0)).toEqual([expect.stringMatching(new RegExp(`^${started.stdout} `))]);
    process.kill(Number(started.stdout), "SIGKILL");
    expect(await processesLeft(folder)).toEqual([]);
  });
});

describe("the temporary directory of a test", () => {
  it.runIf(process.platform === "linux")("is behind a link, so a path that was not resolved differs", () => {
    expect(realpathSync.native(os.tmpdir())).not.toBe(os.tmpdir());
    const folder = makeTemporaryDirectory("wi-linked-");
    expect(folder).toBe(realpathSync.native(folder));
    expect(isInside(isolatedEnvironment.root, folder)).toBe(true);
  });
});

describe("test isolation guard (runtime)", () => {
  it("points the home directory at a fresh temp directory instead of the real home", () => {
    expect(os.homedir()).toBe(isolatedEnvironment.home);
    expect(os.homedir()).not.toBe(isolatedEnvironment.realHome);
    expect(isInside(isolatedEnvironment.root, os.homedir())).toBe(true);
  });

  it("keeps the temp root apart from every real location, also where the temp directory is in the real home", () => {
    const root = realPath(isolatedEnvironment.root);
    for (const path of sensitivePaths().map(realPath)) {
      expect(root === path || isInside(path, root) || isInside(root, path), path).toBe(false);
    }
  });

  it("redirects every Agent, config and platform location the code reads into the temp root", () => {
    const names = [
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "XDG_CONFIG_HOME",
      "XDG_DATA_HOME",
      "XDG_STATE_HOME",
      "CODEX_HOME",
      "CLAUDE_CONFIG_DIR",
      "WORK_INTELLIGENCE_CONFIG_DIR",
    ];
    for (const name of names) {
      const value = process.env[name] ?? "";
      expect(value, name).not.toBe("");
      expect(value === isolatedEnvironment.home || isInside(isolatedEnvironment.home, value), name).toBe(true);
    }
  });

  it("puts the database in the temp root, drops checkout overrides from the developer shell and pins the port", () => {
    // Unset, a checkout resolves the database to its own data/ folder.
    expect(process.env.WORK_INTELLIGENCE_DB).toBe(isolatedEnvironment.databasePath);
    expect(isInside(isolatedEnvironment.root, isolatedEnvironment.databasePath)).toBe(true);
    expect(process.env.WORK_INTELLIGENCE_HOME).toBeUndefined();
    expect(process.env.WORK_INTELLIGENCE_BACKUP_DIR).toBeUndefined();
    expect(process.env.WORK_INTELLIGENCE_PORT).toBe(SENTINEL_PORT);
    expect(Number(SENTINEL_PORT)).not.toBe(FORBIDDEN_PORT);
  });

  it("notices a file written into an existing subfolder of the checkout's data/ (recursive fingerprint)", () => {
    const data = makeTemporaryDirectory("checkout-data-", isolatedEnvironment.root);
    mkdirSync(join(data, "backups"));
    const before = fingerprint(data, true);
    writeFileSync(join(data, "backups", "snapshot.sqlite"), "synthetic");
    expect(fingerprint(data, true)).not.toBe(before);
  });

  it("lets child processes inherit the isolated home", () => {
    const result = spawnSync(process.execPath, ["-e", "process.stdout.write(require('node:os').homedir())"], {
      encoding: "utf8",
      env: process.env,
    });
    expect(result.stdout).toBe(isolatedEnvironment.home);
  });

  it("refuses to listen on or connect to port 3210 in this process", () => {
    expect(() => new net.Server().listen(FORBIDDEN_PORT, "127.0.0.1")).toThrow(/port 3210/);
    expect(() => net.connect({ port: FORBIDDEN_PORT, host: "127.0.0.1" })).toThrow(/port 3210/);
    expect(() => net.connect(FORBIDDEN_PORT)).toThrow(/port 3210/);
  });

  it("still allows ephemeral ports", async () => {
    const server = net.createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    expect(address && typeof address === "object" ? address.port : 0).not.toBe(FORBIDDEN_PORT);
    await new Promise<void>((done) => server.close(() => done()));
  });
});

describe("test isolation guard (static)", () => {
  // 3210 may appear as plain data (the default value in settings, printed URLs, listen-error text): those lines
  // only assert or format the constant. What is forbidden is using it where a socket is opened or a port is injected.
  const socketUse = /\b(listen|connect|createConnection|fetch|request)\s*\(|WORK_INTELLIGENCE_PORT|--port/;

  it("never uses the literal port 3210 (or DEFAULT_SERVER_PORT) to open a socket or configure a server", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(join(repositoryRoot, "tests"), [".ts", ".mjs", ".js"])) {
      const path = relativePath(file);
      if (path === "tests/shared/test-isolation.test.ts" || path === "tests/helpers/isolated-environment.ts") {
        continue;
      }
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (/^\s*(\/\/|\*|\/\*)/.test(line) || !socketUse.test(line)) {
            return;
          }
          if (/\b3210\b/.test(line) || /\bDEFAULT_SERVER_PORT\b/.test(line)) {
            offenders.push(`${path}:${index + 1}: ${line.trim()}`);
          }
        });
    }
    expect(offenders).toEqual([]);
  });

  it("registers the isolation setup in every vitest config and keeps a fallback for config-less test scripts", async () => {
    const configs = [
      ...["packages", "apps"].flatMap((group) =>
        readdirSync(join(repositoryRoot, group)).flatMap((name) => {
          const directory = join(repositoryRoot, group, name);
          return existsSync(directory) && readdirSync(directory).some((file) => file.startsWith("vitest"))
            ? readdirSync(directory)
                .filter((file) => file.startsWith("vitest") && file.endsWith(".ts"))
                .map((file) => join(directory, file))
            : [];
        }),
      ),
      join(repositoryRoot, "vitest.config.ts"),
    ];
    expect(configs.length).toBeGreaterThanOrEqual(12);
    // The resolved setup files, not the source text: a coverage config takes them from the plain one.
    const missing: string[] = [];
    for (const file of configs) {
      const loaded = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
        default: { test: { setupFiles?: string[] } };
      };
      if (!loaded.default.test.setupFiles?.includes(isolatedEnvironmentSetup)) missing.push(relativePath(file));
    }
    expect(missing).toEqual([]);

    for (const group of ["packages", "apps"]) {
      for (const name of readdirSync(join(repositoryRoot, group))) {
        const manifest = join(repositoryRoot, group, name, "package.json");
        if (!existsSync(manifest)) {
          continue;
        }
        const script = (JSON.parse(readFileSync(manifest, "utf8")) as { scripts?: Record<string, string> }).scripts
          ?.test;
        if (script?.includes("vitest")) {
          const usesConfig = script.includes("--config");
          expect(usesConfig || existsSync(join(repositoryRoot, "vitest.config.ts")), `${group}/${name}`).toBe(true);
        }
      }
    }
  });

  it("keeps the Playwright run on a temp home, a temp database and a non-default port", () => {
    const config = readFileSync(join(repositoryRoot, "playwright.config.ts"), "utf8");
    expect(config).not.toMatch(/\b3210\b/);
    expect(config).toContain("os.tmpdir()");
    for (const name of [
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "XDG_CONFIG_HOME",
      "CODEX_HOME",
      "CLAUDE_CONFIG_DIR",
      "WORK_INTELLIGENCE_CONFIG_DIR",
      "WORK_INTELLIGENCE_DB",
      "WORK_INTELLIGENCE_PORT",
    ]) {
      expect(config, name).toMatch(new RegExp(`\\b${name}:`));
    }
    expect(readFileSync(join(repositoryRoot, "scripts/run-e2e.mjs"), "utf8")).not.toMatch(/\b3210\b/);
  });
});
