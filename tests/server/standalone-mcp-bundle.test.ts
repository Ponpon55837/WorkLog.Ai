import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { AGENT_RESOURCES, bundleGroups, bundleOptions } from "../../scripts/bundle.mjs";
import { PROCESS_TIMEOUT_MS } from "../helpers/process-limit.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// esbuild keeps a process running for the next build.
afterAll(() => stop());

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
/** MCP_ENTRIES of scripts/build-standalone.mjs. */
const MCP_ENTRIES = ["index", "finalize-reminder", "codex-finalize-reminder"];
const SKILL_FILES = AGENT_RESOURCES.filter((path) => path.startsWith(".agents/skills/"));
/**
 * A hook is a new process for every message, so what it loads is what it costs: the gate and the database read. What
 * only a folder under no registered root needs (followed-checkout and what it reaches) is loaded then.
 */
const NOT_FOR_A_HOOK =
  /node_modules\/|packages\/schema\/|packages\/core\/src\/index\.ts|packages\/project-policy\/|packages\/storage\/src\/(?:store|[^/]*-service|followed-checkout|checkout-location|observation-stamp|project-repository|database-schema)\.ts/;
const HOOK_CEILING_BYTES = 65_000;
/** Every Agent session starts its own MCP server, and compiling the bundle is most of that start. */
const MCP_CEILING_BYTES = 4_450_000;
/**
 * Only the App and the CLI carry projects to and from a file, lay a report out, delete, or show reminders and threads: a
 * server that loads this opened the whole store.
 */
const NOT_FOR_THE_MCP_SERVER =
  /packages\/storage\/src\/(?:project-data-(?:export-preview|item-sets|decision-sets|diagram-sets|completeness|oversize|import-links)|knowledge-page-(?:import|export|transfer)|page-request-import|import-keys|plan-digest|report-(?:presentation-(?:service|export)|works-(?:service|export))|(?:(?:session|knowledge-page)-deletion|project-(?:location|git-source))-service|attention-(?:service|sources|groups)|session-threads|pre-write-backup)\.ts/;
/** Sentences no MCP answer says. */
const TEXT_NOT_FOR_THE_MCP_SERVER = /REASON_EN|COMMAND_STOP|\bREPORT_WORKS_TEXT\b/;

interface Loaded {
  modules: string[];
  builtins: string[];
  bytes: number;
  code: string;
}

/** What a process has loaded once the entry's shell has imported its main: every static import from there. */
async function loadedAtStart(entry: string): Promise<Loaded> {
  // Built with the entries it ships beside: what they use of a shared module lands in this entry's chunks too.
  const group = bundleGroups(MCP_ENTRIES).find((entries) => entries.includes(entry))!;
  const { metafile, outputFiles } = await build({
    ...bundleOptions,
    absWorkingDir: repositoryRoot,
    entryPoints: group.map((name) => `apps/mcp/src/${name}.ts`),
    outdir: join(repositoryRoot, "virtual"),
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const outputs = metafile.outputs;
  const shell = Object.keys(outputs).find((path) => outputs[path]?.entryPoint === `apps/mcp/src/${entry}.ts`)!;
  const loaded = new Set<string>();
  const waiting = [shell];
  while (waiting.length > 0) {
    const path = waiting.pop()!;
    if (loaded.has(path)) continue;
    loaded.add(path);
    for (const next of outputs[path]!.imports) {
      if (!next.external && (next.kind === "import-statement" || path === shell)) waiting.push(next.path);
    }
  }
  const chunks = [...loaded].map((path) => outputs[path]!);
  return {
    modules: chunks.flatMap((chunk) => Object.keys(chunk.inputs)),
    builtins: chunks.flatMap((chunk) => chunk.imports.filter((next) => next.external).map((next) => next.path)),
    bytes: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
    code: outputFiles
      .filter(({ path }) => loaded.has(relative(repositoryRoot, path).replaceAll("\\", "/")))
      .map(({ text }) => text)
      .join("\n"),
  };
}

/** One request per line on stdin, as an Agent sends them; the answers by id. */
function askServer(entry: string, home: string, requests: object[]) {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("WORK_INTELLIGENCE_")),
  );
  const run = spawnSync(process.execPath, [entry], {
    input: `${requests.map((request, id) => JSON.stringify({ jsonrpc: "2.0", id, ...request })).join("\n")}\n`,
    env: { ...env, HOME: home, USERPROFILE: home, WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence") },
    cwd: home,
    encoding: "utf8",
    timeout: PROCESS_TIMEOUT_MS,
  });
  const answers = new Map<number, Record<string, unknown> | undefined>();
  for (const line of run.stdout.split("\n").filter(Boolean)) {
    const { id, result } = JSON.parse(line) as { id: number; result?: Record<string, unknown> };
    answers.set(id, result);
  }
  return { answers, stderr: run.stderr };
}

describe("the bundled MCP server", () => {
  it("runs with no checkout, serves every guide as written and keeps its database in the user's directory", async () => {
    const home = makeTemporaryDirectory("wi-bundled-mcp-", process.env.WORK_INTELLIGENCE_TEST_TMP?.trim() || tmpdir());
    try {
      const libexec = join(home, "libexec");
      const [server] = bundleGroups(MCP_ENTRIES);
      await build({
        ...bundleOptions,
        entryPoints: server!.map((name) => join(repositoryRoot, `apps/mcp/src/${name}.ts`)),
        outdir: join(libexec, "apps/mcp/dist"),
      });
      const { version, engines } = JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as {
        version: string;
        engines: { node: string };
      };
      writeFileSync(join(libexec, "package.json"), JSON.stringify({ type: "module", version, engines }));
      for (const file of AGENT_RESOURCES) {
        mkdirSync(dirname(join(libexec, file)), { recursive: true });
        cpSync(join(repositoryRoot, file), join(libexec, file));
      }
      const { answers, stderr } = askServer(join(libexec, "apps/mcp/dist/index.js"), home, [
        {
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "bundle-test", version: "1" },
          },
        },
        ...SKILL_FILES.map((path) => ({
          method: "resources/read",
          params: { uri: `work-intelligence://agent/${path.replace(".agents/skills/", "")}` },
        })),
        // The server opens its database at the first tool call that needs it.
        {
          method: "tools/call",
          params: {
            name: "work_read",
            arguments: { operation: "work_get_project_status", arguments: { projectRoot: home } },
          },
        },
      ]);
      expect(answers.get(0)?.serverInfo).toEqual({ name: "work-intelligence", version });
      expect(SKILL_FILES.length).toBeGreaterThan(3);
      for (const [index, path] of SKILL_FILES.entries()) {
        const [content] = (answers.get(index + 1)?.contents ?? []) as Array<{ text: string }>;
        expect(content?.text, path).toBe(readFileSync(join(repositoryRoot, path), "utf8"));
      }
      const database = join(home, ".work-intelligence", "data", "work-intelligence.sqlite");
      expect(stderr).toContain(database);
      expect(existsSync(database)).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("what a started entry has loaded", () => {
  it.each(["finalize-reminder", "codex-finalize-reminder"])(
    "%s loads only what reading the registered roots takes",
    async (entry) => {
      const { modules, builtins, bytes } = await loadedAtStart(entry);
      expect(modules).toContain("packages/storage/src/database-open.ts");
      expect(modules.filter((module) => NOT_FOR_A_HOOK.test(module) && !module.endsWith("/git-facts.ts"))).toEqual([]);
      expect(builtins).not.toContain("node:child_process");
      expect(bytes).toBeLessThan(HOOK_CEILING_BYTES);
    },
    60_000,
  );

  it("the MCP server stays under its ceiling, without the code only the App and the CLI use", async () => {
    const { modules, bytes, code } = await loadedAtStart("index");
    expect(modules).toContain("apps/mcp/src/server.ts");
    expect(/REASON_ZH/.test(code)).toBe(true);
    expect(TEXT_NOT_FOR_THE_MCP_SERVER.exec(code)?.[0]).toBeUndefined();
    expect(modules.filter((module) => NOT_FOR_THE_MCP_SERVER.test(module))).toEqual([]);
    expect(bytes).toBeLessThan(MCP_CEILING_BYTES);
  }, 60_000);
});
