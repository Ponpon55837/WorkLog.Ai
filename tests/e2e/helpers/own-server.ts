import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import process from "node:process";
import { betweenPolls } from "../../helpers/waits.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

/** An API server with a database of its own, for a test that must not share records with the others. */
export interface OwnServer {
  url: string;
  database: string;
  stop: () => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port")),
      );
    });
  });
}

async function waitForHealth(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The isolated API server exited with ${child.exitCode}.`);
    try {
      if ((await fetch(`${url}/api/health`)).ok) return;
    } catch {
      // Not listening yet; keep polling until the deadline.
    }
    await betweenPolls(100);
  }
  throw new Error("Timed out waiting for the isolated API server.");
}

export async function startOwnServer(
  name: string,
  options: { preload?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<OwnServer> {
  const root = makeTemporaryDirectory(`work-intelligence-e2e-${name}-server-`);
  const home = join(root, "home");
  mkdirSync(home);
  const port = await freePort();
  const database = join(root, "work-intelligence.sqlite");
  const preload = options.preload ? ["--import", options.preload] : [];
  const server = spawn(process.execPath, [...preload, "tests/e2e/server.mjs"], {
    stdio: "ignore",
    env: {
      ...process.env,
      WORK_INTELLIGENCE_PORT: String(port),
      WORK_INTELLIGENCE_DB: database,
      WORK_INTELLIGENCE_BACKUP: "off",
      WORK_INTELLIGENCE_BACKUP_DIR: join(root, "backups"),
      WORK_INTELLIGENCE_ALLOWED_ORIGINS: "",
      WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      ...options.env,
    },
  });
  const url = `http://127.0.0.1:${port}`;
  await waitForHealth(url, server);
  return {
    url,
    database,
    stop: async () => {
      if (server.exitCode === null) {
        const exited = new Promise((resolve) => server.once("exit", resolve));
        server.kill();
        await exited;
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}
