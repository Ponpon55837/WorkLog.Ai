import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { letPass } from "../helpers/waits.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dashboardScript = join(repositoryRoot, "scripts/dashboard.mjs");
const cleanups: Array<() => unknown> = [];

function temporaryDirectory(): string {
  const root = process.env.WORK_INTELLIGENCE_TEST_TMP?.trim() || tmpdir();
  const directory = mkdtempSync(join(root, "work-intelligence-dashboard-"));
  // Windows keeps a folder locked briefly after a process that used it exits.
  cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  return directory;
}

function run(script: string, args: string[], environment: NodeJS.ProcessEnv) {
  const inherited = { ...process.env };
  const isolatedNames = new Set([
    "HOME",
    "USERPROFILE",
    "WORK_INTELLIGENCE_HOME",
    "WORK_INTELLIGENCE_CONFIG_DIR",
    "WORK_INTELLIGENCE_DB",
    "WORK_INTELLIGENCE_PORT",
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
  ]);
  for (const name of Object.keys(inherited)) {
    if (isolatedNames.has(name.toUpperCase())) delete inherited[name];
  }
  const home = environment.HOME ?? environment.USERPROFILE ?? temporaryDirectory();
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolveRun) => {
    execFile(
      process.execPath,
      [script, ...args],
      {
        env: {
          ...inherited,
          HOME: home,
          USERPROFILE: home,
          WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
          CODEX_HOME: join(home, ".codex"),
          CLAUDE_CONFIG_DIR: join(home, ".claude"),
          ...environment,
        },
        timeout: 30_000,
      },
      (error, stdout, stderr) => resolveRun({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; port: number }> {
  const server = createServer(handler);
  await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  cleanups.push(() => server.close());
  return { server, port: (server.address() as AddressInfo).port };
}

async function freePort(): Promise<number> {
  const { server, port } = await listen(() => undefined);
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

// The checkout server runs in the checkout, which Windows cannot delete while it is alive, so tests stop it first.
function stopServerOn(port: number): void {
  cleanups.push(async () => {
    await fetch(`http://127.0.0.1:${port}/shutdown`).catch(() => undefined);
    await letPass(200, "the stopped server has released its port");
  });
}

function builtCheckout(root: string): string {
  mkdirSync(join(root, "scripts"), { recursive: true });
  cpSync(dashboardScript, join(root, "scripts/dashboard.mjs"));
  writeFileSync(
    join(root, "scripts/start.mjs"),
    [
      'import { createServer } from "node:http";',
      "const server = createServer((request, response) => {",
      '  response.setHeader("content-type", "application/json");',
      '  response.end(JSON.stringify({ ok: true, database: "ok" }));',
      '  if (request.url === "/shutdown") setImmediate(() => process.exit(0));',
      "});",
      'server.listen(Number(process.env.WORK_INTELLIGENCE_PORT), "127.0.0.1");',
      "setTimeout(() => process.exit(0), 5000);",
    ].join("\n"),
  );
  for (const file of ["apps/server/dist/index.js", "apps/web/dist/index.html"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("pnpm dashboard", () => {
  it("prints the URL of a server that is already running and starts nothing", async () => {
    const { port } = await listen((request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(request.url === "/api/health" ? { ok: true, database: "ok" } : {}));
    });
    const home = temporaryDirectory();
    const result = await run(dashboardScript, [], { HOME: home, WORK_INTELLIGENCE_PORT: String(port) });
    expect(result).toMatchObject({ code: 0, stdout: `Dashboard: http://127.0.0.1:${port}\n` });
  });

  it("starts the checkout's server in the background and waits until it answers", async () => {
    const home = temporaryDirectory();
    const checkout = builtCheckout(join(home, "checkout"));
    const port = await freePort();
    stopServerOn(port);
    const result = await run(join(checkout, "scripts/dashboard.mjs"), [], {
      HOME: home,
      WORK_INTELLIGENCE_PORT: String(port),
    });
    expect(result).toMatchObject({
      code: 0,
      stdout: `Started the Work Intelligence server: http://127.0.0.1:${port}\n`,
    });
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { ok: boolean };
    expect(health.ok).toBe(true);
  }, 30_000);

  it("refuses a port another program holds and an unbuilt checkout", async () => {
    const home = temporaryDirectory();
    const { port } = await listen((request, response) => {
      response.statusCode = 404;
      response.end("not here");
    });
    const occupied = await run(dashboardScript, [], { HOME: home, WORK_INTELLIGENCE_PORT: String(port) });
    expect(occupied.code).toBe(1);
    expect(occupied.stderr).toContain(`Port ${port} is in use`);

    const unbuilt = join(home, "unbuilt");
    mkdirSync(join(unbuilt, "scripts"), { recursive: true });
    cpSync(dashboardScript, join(unbuilt, "scripts/dashboard.mjs"));
    const notBuilt = await run(join(unbuilt, "scripts/dashboard.mjs"), [], {
      HOME: home,
      WORK_INTELLIGENCE_PORT: String(await freePort()),
    });
    expect(notBuilt.code).toBe(1);
    expect(notBuilt.stderr).toContain("pnpm build");
  });

  it("says the Node.js refusal instead of timing out when this Node.js is outside engines.node", async () => {
    const home = temporaryDirectory();
    const checkout = join(home, "old-node");
    mkdirSync(join(checkout, "scripts"), { recursive: true });
    mkdirSync(join(checkout, "plugins/work-intelligence/scripts"), { recursive: true });
    mkdirSync(join(checkout, "apps/server/dist"), { recursive: true });
    mkdirSync(join(checkout, "apps/web/dist"), { recursive: true });
    cpSync(dashboardScript, join(checkout, "scripts/dashboard.mjs"));
    for (const module of ["node-range.mjs", "display-language.mjs", "desktop-integration.mjs"])
      cpSync(
        join(repositoryRoot, "plugins/work-intelligence/scripts", module),
        join(checkout, "plugins/work-intelligence/scripts", module),
      );
    writeFileSync(join(checkout, "package.json"), JSON.stringify({ type: "module", engines: { node: ">=999.0.0" } }));
    writeFileSync(join(checkout, "apps/server/dist/index.js"), "");
    writeFileSync(join(checkout, "apps/web/dist/index.html"), "");
    // This run has its own HOME: record the language the assertion below reads, as the shared test setup does.
    mkdirSync(join(home, ".work-intelligence"));
    writeFileSync(join(home, ".work-intelligence/display-language.json"), '{"language":"zh-TW"}\n');
    const started = Date.now();
    const refused = await run(join(checkout, "scripts/dashboard.mjs"), [], {
      HOME: home,
      WORK_INTELLIGENCE_PORT: String(await freePort()),
    });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("需要 Node.js >=999.0.0");
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("is reachable through the plugin launcher, which skips the unbuilt marketplace clone", async () => {
    const home = temporaryDirectory();
    // Codex runs the plugin inside its own clone of the repository; scripts/dashboard.mjs exists there but unbuilt.
    const clone = join(home, ".codex/.tmp/marketplaces/worklog-ai");
    for (const file of ["pnpm-workspace.yaml", "apps/mcp/package.json", "packages/shared/package.json"]) {
      mkdirSync(dirname(join(clone, file)), { recursive: true });
      writeFileSync(join(clone, file), "{}");
    }
    mkdirSync(join(clone, "scripts"), { recursive: true });
    cpSync(dashboardScript, join(clone, "scripts/dashboard.mjs"));
    cpSync(join(repositoryRoot, "plugins/work-intelligence"), join(clone, "plugins/work-intelligence"), {
      recursive: true,
    });
    const checkout = builtCheckout(join(home, "checkout"));
    for (const file of ["pnpm-workspace.yaml", "apps/mcp/package.json", "packages/shared/package.json"]) {
      mkdirSync(dirname(join(checkout, file)), { recursive: true });
      writeFileSync(join(checkout, file), "{}");
    }
    mkdirSync(join(home, ".work-intelligence"));
    writeFileSync(join(home, ".work-intelligence/plugin-link.json"), JSON.stringify({ repositoryRoot: checkout }));
    const port = await freePort();
    stopServerOn(port);
    const result = await run(join(clone, "plugins/work-intelligence/scripts/launch.mjs"), ["dashboard"], {
      HOME: home,
      WORK_INTELLIGENCE_PORT: String(port),
    });
    expect(result).toMatchObject({
      code: 0,
      stdout: `Started the Work Intelligence server: http://127.0.0.1:${port}\n`,
    });
  }, 30_000);
});
