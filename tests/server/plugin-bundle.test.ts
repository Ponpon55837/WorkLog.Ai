import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleGroups } from "../../scripts/build-plugin.mjs";
// @ts-expect-error the bundler options live in a plain .mjs script with no declaration file
import { bundleOptions } from "../../scripts/build-plugin.mjs";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { hookSandbox } from "../helpers/hook-sandbox.js";
import { PROCESS_TIMEOUT_MS } from "../helpers/process-limit.js";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const version = (JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as { version: string }).version;
const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bundle-test", version: "1" } },
});
const SKILL = JSON.stringify({
  jsonrpc: "2.0",
  id: 2,
  method: "resources/read",
  params: { uri: "work-intelligence://agent/work-intelligence/SKILL.md" },
});
const SKILL_GUIDES = readdirSync(join(repositoryRoot, ".agents/skills/work-intelligence/references"))
  .filter((name) => name.endsWith(".md"))
  .sort()
  .map((name) => `references/${name}`);
const REPORT_WRITING_FILES = ["SKILL.md", "references/en.md", "references/zh-TW.md"];
/**
 * A hook is a new process for every message, so what it loads is what it costs: the gate and the database read. What
 * only a folder under no registered root needs (followed-checkout and what it reaches) is loaded then.
 */
const NOT_FOR_A_HOOK =
  /node_modules\/|packages\/schema\/|packages\/core\/src\/index\.ts|packages\/project-policy\/|packages\/storage\/src\/(?:store|[^/]*-service|followed-checkout|checkout-location|observation-stamp|project-repository|database-schema)\.ts/;
const HOOK_CEILING_BYTES = 65_000;
/** Every Agent session starts its own MCP server, and compiling the bundle is most of that start. */
const MCP_CEILING_BYTES = 4_450_000;
let output: string;

function testTemporaryRoot(): string {
  return process.env.WORK_INTELLIGENCE_TEST_TMP?.trim() || tmpdir();
}

/** The test runner's environment (Windows needs SystemRoot and friends) without any Work Intelligence location. */
function environmentFor(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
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
  return {
    ...inherited,
    HOME: home,
    USERPROFILE: home,
    WORK_INTELLIGENCE_CONFIG_DIR: join(home, ".work-intelligence"),
    CODEX_HOME: join(home, ".codex"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    ...extra,
  };
}

function talkToPlugin(pluginRoot: string, home: string, extra: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [join(pluginRoot, "scripts/launch.mjs"), "mcp"], {
    input: `${[
      INITIALIZE,
      SKILL,
      ...[
        ...REPORT_WRITING_FILES.map((path) => `worklog-report-writing/${path}`),
        ...SKILL_GUIDES.map((path) => `work-intelligence/${path}`),
      ].map((path, index) =>
        JSON.stringify({
          jsonrpc: "2.0",
          id: index + 3,
          method: "resources/read",
          params: { uri: `work-intelligence://agent/${path}` },
        }),
      ),
      // The server opens its database at the first tool call that needs it.
      JSON.stringify({
        jsonrpc: "2.0",
        id: 100,
        method: "tools/call",
        params: {
          name: "work_read",
          arguments: { operation: "work_get_project_status", arguments: { projectRoot: home } },
        },
      }),
    ].join("\n")}\n`,
    encoding: "utf8",
    env: environmentFor(home, extra),
    cwd: home,
    timeout: PROCESS_TIMEOUT_MS,
  });
  const responses = new Map<number, { result?: Record<string, unknown> }>();
  for (const line of result.stdout.split("\n").filter(Boolean)) {
    const message = JSON.parse(line) as { id?: number; result?: Record<string, unknown> };
    if (typeof message.id === "number") responses.set(message.id, message);
  }
  return { responses, stderr: result.stderr };
}

/** Reads one deflated entry of a zip written by `writeZip` (local header, then the compressed data). */
function zipEntry(zip: Buffer, name: string): Buffer {
  const nameAt = zip.indexOf(Buffer.from(name));
  const headerAt = nameAt - 30;
  expect(zip.readUInt32LE(headerAt)).toBe(0x04034b50);
  const compressedSize = zip.readUInt32LE(headerAt + 18);
  const dataAt = nameAt + zip.readUInt16LE(headerAt + 26) + zip.readUInt16LE(headerAt + 28);
  return inflateRawSync(zip.subarray(dataAt, dataAt + compressedSize));
}

/** The source modules a process has loaded once the entry's shell has imported its main: every static import from there. */
async function loadedAtStart(entry: string): Promise<{ modules: string[]; builtins: string[]; bytes: number }> {
  const options = bundleOptions as Record<string, unknown>;
  // Built with the entries it ships beside: what they use of a shared module lands in this entry's chunks too.
  const groups = bundleGroups(["index", "finalize-reminder", "codex-finalize-reminder"]);
  const group = groups.find((entries) => entries.includes(entry))!;
  const { metafile } = await build({
    ...options,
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
  };
}

/** A followed linked worktree of a tracked project, with an edit in it: the one place a hook loads more to answer. */
async function followedWorktree(base: string) {
  const project = join(base, "project");
  const worktree = join(base, "worktree");
  mkdirSync(project);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", project, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args]);
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "start");
  git("worktree", "add", "-q", worktree);
  const database = join(base, "hooks.sqlite");
  const store = new WorkIntelligenceStore(database);
  const added = store.addProject("Followed", project);
  store.updateProject(added.id, { status: "tracked" });
  await store.setProjectFollowWorktrees(added.id, true);
  store.close();
  const transcript = join(base, "transcript.jsonl");
  const edit = { type: "tool_use", name: "Edit", input: { file_path: join(worktree, "a.ts") } };
  writeFileSync(transcript, `${JSON.stringify({ type: "assistant", message: { content: [edit] } })}\n`);
  const event = { session_id: "s", cwd: worktree, transcript_path: transcript, hook_event_name: "Stop" };
  return { database, input: JSON.stringify(event) };
}

function copyPlugin(home: string): string {
  const target = join(home, "plugin-cache/work-intelligence");
  cpSync(join(output, "work-intelligence"), target, { recursive: true });
  return target;
}

beforeAll(() => {
  output = mkdtempSync(join(tmpdir(), "work-intelligence-plugin-build-"));
  const build = spawnSync(process.execPath, [join(repositoryRoot, "scripts/build-plugin.mjs"), output], {
    encoding: "utf8",
  });
  if (build.status !== 0) throw new Error(`build-plugin failed: ${build.stderr}`);
}, 120_000);

afterAll(() => {
  rmSync(output, { recursive: true, force: true });
});

describe("pnpm build:plugin", () => {
  it("writes the plugin, its zip and a Claude Desktop extension", () => {
    expect(existsSync(join(output, "work-intelligence/server/apps/mcp/dist/index.js"))).toBe(true);
    expect(existsSync(join(output, "work-intelligence/server/apps/mcp/dist/finalize-reminder.js"))).toBe(true);
    expect(existsSync(join(output, "work-intelligence/server/apps/mcp/dist/codex-finalize-reminder.js"))).toBe(true);
    expect(
      readFileSync(join(output, "work-intelligence/server/.agents/skills/work-intelligence/SKILL.md"), "utf8"),
    ).toBe(readFileSync(join(repositoryRoot, ".agents/skills/work-intelligence/SKILL.md"), "utf8"));
    for (const guide of SKILL_GUIDES) {
      const canonical = readFileSync(join(repositoryRoot, ".agents/skills/work-intelligence", guide), "utf8");
      expect(readFileSync(join(output, "work-intelligence/skills/work-intelligence", guide), "utf8")).toBe(canonical);
      expect(
        readFileSync(join(output, "work-intelligence/server/.agents/skills/work-intelligence", guide), "utf8"),
      ).toBe(canonical);
    }
    const extension = readFileSync(join(output, `work-intelligence-${version}.mcpb`));
    for (const name of [
      "manifest.json",
      "scripts/launch.mjs",
      "scripts/desktop-integration.mjs",
      "server/apps/mcp/dist/index.js",
      "server/docs/work-record-and-report-format.md",
      ...SKILL_GUIDES.map((guide) => `server/.agents/skills/work-intelligence/${guide}`),
    ]) {
      expect(extension.includes(Buffer.from(name))).toBe(true);
    }
    expect(existsSync(join(output, `work-intelligence-plugin-${version}.zip`))).toBe(true);
    expect(existsSync(join(output, "work-intelligence/scripts/desktop-integration.mjs"))).toBe(true);
  });

  // The bundle builds each reminder from its own entry file, and the two share the same finalize-reminder module: an entry
  // that ran its main from inside that module would run in both (RT5-L4). One Stop event is meant for both reminders; each
  // answers it differently and keeps its markers in a directory of its own, so these say which of them ran.
  it.each([
    [
      "finalize-reminder.js runs the Claude reminder and not the Codex one",
      "finalize-reminder.js",
      { claude: ["<key>"], codex: ["<key>.dirty"] },
    ],
    [
      "codex-finalize-reminder.js runs the Codex reminder and not the Claude one",
      "codex-finalize-reminder.js",
      { claude: [], codex: ["<key>.dirty", "<key>.reminded"] },
    ],
  ] as const)("%s", (_, file, markers) => {
    const sandbox = hookSandbox();
    try {
      const run = sandbox.run(join(output, "work-intelligence/server/apps/mcp/dist", file));
      expect(run.status, run.stderr).toBe(0);
      // One answer, not two: a second main would print a second line.
      const answer = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(answer).toMatchObject({ decision: "block" });
      expect("hookSpecificOutput" in answer).toBe(file === "finalize-reminder.js");
      expect(sandbox.markers()).toEqual(markers);
    } finally {
      sandbox.dispose();
    }
  });

  it("requires the same Node.js in the extension's manifest as the repository's engines.node", () => {
    const engines = (
      JSON.parse(readFileSync(join(repositoryRoot, "package.json"), "utf8")) as { engines: { node: string } }
    ).engines.node;
    const extension = readFileSync(join(output, `work-intelligence-${version}.mcpb`));
    const manifest = JSON.parse(zipEntry(extension, "manifest.json").toString("utf8")) as {
      compatibility: { runtimes: { node: string } };
    };
    expect(manifest.compatibility.runtimes.node).toBe(engines);
  });

  it("bundles a server that runs with no checkout and keeps its database in the user's directory", () => {
    const home = mkdtempSync(join(testTemporaryRoot(), "work-intelligence-plugin-home-"));
    try {
      const { responses, stderr } = talkToPlugin(copyPlugin(home), home);
      expect(responses.get(1)?.result?.serverInfo).toEqual({ name: "work-intelligence", version });
      const skill = (responses.get(2)?.result?.contents as Array<{ text: string }> | undefined)?.[0]?.text;
      expect(skill).toContain("name: work-intelligence");
      const served = [
        ...REPORT_WRITING_FILES.map((path) => join(".agents/skills/worklog-report-writing", path)),
        ...SKILL_GUIDES.map((path) => join(".agents/skills/work-intelligence", path)),
      ];
      expect(SKILL_GUIDES.length).toBeGreaterThan(0);
      for (const [index, path] of served.entries()) {
        const text = (responses.get(index + 3)?.result?.contents as Array<{ text: string }> | undefined)?.[0]?.text;
        expect(text).toBe(readFileSync(join(repositoryRoot, path), "utf8"));
      }
      expect(stderr).toContain(join(home, ".work-intelligence", "data", "work-intelligence.sqlite"));
      expect(existsSync(join(home, ".work-intelligence", "data", "work-intelligence.sqlite"))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  it("starts the extension's bundled server, or the desktop App's launcher when one is recorded", () => {
    const home = mkdtempSync(join(testTemporaryRoot(), "work-intelligence-mcpb-home-"));
    try {
      const extension = join(home, "extension");
      cpSync(join(output, "work-intelligence/server"), join(extension, "server"), { recursive: true });
      mkdirSync(join(extension, "scripts"));
      cpSync(join(repositoryRoot, "scripts/mcpb-launch.mjs"), join(extension, "scripts/launch.mjs"));
      cpSync(
        join(repositoryRoot, "plugins/work-intelligence/scripts/desktop-integration.mjs"),
        join(extension, "scripts/desktop-integration.mjs"),
      );
      const start = () =>
        spawnSync(process.execPath, [join(extension, "scripts/launch.mjs")], {
          input: `${INITIALIZE}\n`,
          encoding: "utf8",
          env: environmentFor(home),
          cwd: home,
          timeout: PROCESS_TIMEOUT_MS,
        });
      expect(JSON.parse(start().stdout.split("\n")[0] as string).result.serverInfo).toEqual({
        name: "work-intelligence",
        version,
      });
      if (process.platform === "win32") return;
      const runtimeRoot = join(home, "runtime");
      const shim = join(runtimeRoot, "bin/work-intelligence-launcher");
      mkdirSync(dirname(shim), { recursive: true });
      writeFileSync(shim, "#!/bin/sh\nprintf 'launcher:%s' \"$1\"\n", { mode: 0o755 });
      mkdirSync(join(home, ".work-intelligence"), { recursive: true });
      writeFileSync(
        join(home, ".work-intelligence/desktop-integration.json"),
        JSON.stringify({
          version: 1,
          launcherPath: shim,
          runtimeRoot,
          appExecutable: shim,
          appVersion: "1.0.0",
          writtenAt: "2026-01-01T00:00:00.000Z",
        }),
      );
      // Whatever umask the runner has, nobody but the owner may write what the launcher trusts.
      for (const trusted of [runtimeRoot, dirname(shim), join(home, ".work-intelligence")]) chmodSync(trusted, 0o755);
      chmodSync(join(home, ".work-intelligence/desktop-integration.json"), 0o644);
      expect(start().stdout).toContain('"serverInfo"');
      const runtime = join(runtimeRoot, "runtimes/r1");
      mkdirSync(runtime, { recursive: true });
      for (const file of ["node", "launcher.mjs"]) writeFileSync(join(runtime, file), "");
      writeFileSync(join(runtime, "runtime-launch.txt"), "node\n");
      writeFileSync(join(runtimeRoot, "current"), "r1\n");
      expect(start().stdout).toBe("launcher:mcp");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);

  it("opens the linked checkout's database when that checkout is not built", () => {
    const home = mkdtempSync(join(testTemporaryRoot(), "work-intelligence-plugin-home-"));
    try {
      const checkout = join(home, "checkout");
      mkdirSync(join(checkout, "apps/mcp"), { recursive: true });
      mkdirSync(join(checkout, "packages/shared"), { recursive: true });
      writeFileSync(join(checkout, "pnpm-workspace.yaml"), "");
      writeFileSync(join(checkout, "apps/mcp/package.json"), "{}");
      writeFileSync(join(checkout, "packages/shared/package.json"), "{}");
      const { responses, stderr } = talkToPlugin(copyPlugin(home), home, { WORK_INTELLIGENCE_HOME: checkout });
      expect(responses.get(1)?.result?.serverInfo).toMatchObject({ name: "work-intelligence" });
      expect(stderr).toContain(join(checkout, "data", "work-intelligence.sqlite"));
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

  it("the hooks answer in a followed worktree, loading what that takes from the built files", async () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-followed-")));
    try {
      const { database, input } = await followedWorktree(base);
      const temporary = join(base, "tmp");
      mkdirSync(temporary);
      const env = environmentFor(base, {
        WORK_INTELLIGENCE_DB: database,
        TMPDIR: temporary,
        TMP: temporary,
        TEMP: temporary,
      });
      const script = join(output, "work-intelligence/server/apps/mcp/dist/finalize-reminder.js");
      const run = spawnSync(process.execPath, [script], { input, env, encoding: "utf8", timeout: PROCESS_TIMEOUT_MS });
      expect(JSON.parse(run.stdout || "null")).toMatchObject({ decision: "block" });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);

  it.each(["finalize-reminder.js", "codex-finalize-reminder.js"])(
    "%s asks the system its language only when it has something to say",
    (file) => {
      const sandbox = hookSandbox();
      try {
        const env = sandbox.environment();
        rmSync(join(env.WORK_INTELLIGENCE_CONFIG_DIR!, "display-language.json"));
        const probe = join(env.HOME!, "count-intl.mjs");
        writeFileSync(
          probe,
          `const Real = Intl.DateTimeFormat;
Intl.DateTimeFormat = function (...args) { process.stderr.write("asked\\n"); return Reflect.construct(Real, args); };\n`,
        );
        env.NODE_OPTIONS = `--import=${pathToFileURL(probe).href}`;
        const script = join(output, "work-intelligence/server/apps/mcp/dist", file);
        const spoken = sandbox.run(script, { env });
        expect(spoken.stdout).toContain('"block"');
        expect(spoken.stderr).toContain("asked");
        // The same Stop again: the reminder was given, so this one says nothing.
        const silent = sandbox.run(script, { env });
        expect([silent.status, silent.stdout, silent.stderr]).toEqual([0, "", ""]);
      } finally {
        sandbox.dispose();
      }
    },
    60_000,
  );

  it("the MCP server stays under its ceiling", async () => {
    const { modules, bytes } = await loadedAtStart("index");
    expect(modules).toContain("apps/mcp/src/server.ts");
    expect(bytes).toBeLessThan(MCP_CEILING_BYTES);
  }, 60_000);
});
