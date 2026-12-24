import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { transformSync } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { UNSUPPORTED_NODE_EXIT_CODE } from "../../plugins/work-intelligence/scripts/node-range.mjs";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");
const NODE_RANGE = "plugins/work-intelligence/scripts/node-range.mjs";
/** What the gate imports, so every installed layout carries it too. */
const GATE_IMPORTS = ["display-language.mjs", "desktop-integration.mjs"];

/**
 * Why shells: ESM links a module's whole static import graph before it runs anything, so a Node.js gate placed first in a
 * module that statically reaches `node:sqlite` never runs on a Node.js that has none (20, 18, 22.0 to 22.12): the user
 * sees ERR_UNKNOWN_BUILTIN_MODULE instead of the refusal. Every program entry is therefore a shell whose static imports
 * are `node:*` and node-range.mjs only; it gates, then `await import()`s the real entry.
 */

/** Programs that load only after another gated entry, with the reason. Everything else found below must be a shell. */
const NOT_ENTRIES: Record<string, string> = {
  "apps/server/src/backup-worker.ts": "a worker thread started by the gated server or CLI process",
  "apps/server/src/usage-worker.ts": "a worker thread started by the gated server or CLI process",
  "apps/server/src/standalone-cli.ts": "imported by the standalone bin only after its gate (checked below)",
  "apps/server/src/desktop-child.ts": "imported by standalone-cli, which the bin gated",
};
const HOOKS = ["apps/mcp/src/finalize-reminder.ts", "apps/mcp/src/codex-finalize-reminder.ts"];
const SCRIPT_ENTRIES = ["scripts/start.mjs", "scripts/bootstrap.mjs", "scripts/standalone/work-intelligence.mjs"];

function listOf(source: string, name: string): string[] {
  const match = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(source);
  expect(match, `${name} in the build script`).not.toBeNull();
  return [...String(match?.[1]).matchAll(/"([^"]+)"/g)].map((item) => String(item[1]));
}

/** Every file a program can be started from: package.json scripts and `start`, the bundles' entry lists and the hooks. */
function discoverEntries(): string[] {
  const found = new Set<string>();
  const fromCommand = (command: string, directory: string): void => {
    for (const match of command.matchAll(/\bnode(?: --[\w-]+)* (?:\.\/)?((?:apps\/[a-z-]+\/)?dist\/[\w-]+\.js)\b/g)) {
      const path = String(match[1]);
      found.add(
        path.startsWith("apps/")
          ? path.replace("/dist/", "/src/").replace(/\.js$/, ".ts")
          : `${directory}/src/${path.slice(5).replace(/\.js$/, ".ts")}`,
      );
    }
  };
  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
  for (const command of Object.values(scripts)) fromCommand(command, "");
  for (const app of ["server", "mcp"]) {
    const appScripts = (JSON.parse(read(`apps/${app}/package.json`)) as { scripts: Record<string, string> }).scripts;
    for (const command of Object.values(appScripts)) fromCommand(command, `apps/${app}`);
  }
  const plugin = read("scripts/build-plugin.mjs");
  const standalone = read("scripts/build-standalone.mjs");
  for (const name of listOf(plugin, "ENTRY_POINTS")) found.add(`apps/mcp/src/${name}.ts`);
  for (const name of listOf(standalone, "MCP_ENTRIES")) found.add(`apps/mcp/src/${name}.ts`);
  for (const name of listOf(standalone, "SERVER_ENTRIES")) found.add(`apps/server/src/${name}.ts`);
  for (const hook of HOOKS) found.add(hook);
  return [...found].filter((file) => !(file in NOT_ENTRIES)).sort();
}

/** The specifiers of the static imports and `export ... from` re-exports (a dynamic `import(` is not one). */
function staticImports(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const imports = [...code.matchAll(/^\s*import\b(?!\s*\()[^'"();]*?(?:\bfrom\s*)?["']([^"']+)["']/gm)];
  const reexports = [...code.matchAll(/^\s*export\s+(?:\*|\{[^}]*\})[^'"();]*?\bfrom\s*["']([^"']+)["']/gm)];
  return [...imports, ...reexports].map((item) => String(item[1]));
}

/** Whether a script reaches only `node:*` modules through its static imports (a relative .mjs counts when it does too). */
function reachesOnlyBuiltIns(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  return staticImports(read(file)).flatMap((specifier) => {
    if (specifier.startsWith("node:")) return [];
    if (specifier.startsWith(".") && specifier.endsWith(".mjs")) {
      // The standalone bin's siblings are copied from the plugin scripts by the build.
      const sibling = join(dirname(file), specifier).replaceAll("\\", "/");
      return reachesOnlyBuiltIns(
        existsSync(new URL(sibling, ROOT))
          ? sibling
          : `plugins/work-intelligence/scripts/${specifier.replace(/^\.\//, "")}`,
        seen,
      );
    }
    return [`${file} imports ${specifier}`];
  });
}

const ENTRIES = discoverEntries();

describe("the program entries", () => {
  it("are found from package.json, the bundle entry lists and the hooks (not a hand-kept list)", () => {
    expect(ENTRIES).toEqual(
      expect.arrayContaining([
        "apps/server/src/index.ts",
        "apps/server/src/cli.ts",
        "apps/server/src/service-cli.ts",
        "apps/mcp/src/index.ts",
        "apps/mcp/src/launcher.ts",
        "apps/mcp/src/eval-recall.ts",
        ...HOOKS,
      ]),
    );
    for (const file of Object.keys(NOT_ENTRIES)) expect(existsSync(new URL(file, ROOT)), file).toBe(true);
  });

  it.each(ENTRIES)("%s statically imports only node:* and node-range.mjs", (file) => {
    const specifiers = staticImports(read(file));
    for (const specifier of specifiers) {
      expect(
        specifier.startsWith("node:") || specifier.endsWith(`/${NODE_RANGE}`),
        `${file} imports ${specifier}`,
      ).toBe(true);
    }
  });

  it.each(ENTRIES.filter((file) => file !== "apps/mcp/src/launcher.ts"))(
    "%s gates, and only then loads the real entry",
    (file) => {
      const source = read(file);
      const gate = HOOKS.includes(file) ? "gateHookEntry(import.meta.url)" : "gateEntry(import.meta.url)";
      expect(source.indexOf(gate), `${file} calls ${gate}`).toBeGreaterThan(-1);
      expect(source.indexOf(gate)).toBeLessThan(source.indexOf("await import("));
      for (const target of source.matchAll(/await import\("(\.\/[^"]+)"\)/g)) {
        expect(
          existsSync(new URL(`${dirname(file)}/${String(target[1]).replace(/\.js$/, ".ts")}`, ROOT)),
          `${file} -> ${target[1]}`,
        ).toBe(true);
      }
    },
  );

  it("the launcher gates before it spawns anything", () => {
    const source = read("apps/mcp/src/launcher.ts");
    expect(source).toContain("exitUnlessSupportedNode(readEnginesNode(");
    expect(source.indexOf("exitUnlessSupportedNode(readEnginesNode(")).toBeLessThan(
      source.indexOf("new McpSupervisor("),
    );
  });

  it.each(SCRIPT_ENTRIES)("%s reaches only built-ins and gates before it starts anything", (file) => {
    const source = read(file);
    expect(reachesOnlyBuiltIns(file)).toEqual([]);
    // `pnpm bootstrap` starts bootstrap-core.mjs, which holds its gate.
    const gated = file === "scripts/bootstrap.mjs" ? read("scripts/bootstrap-core.mjs") : source;
    expect(gated).toMatch(/gateScriptEntry\(import\.meta\.url\)|unsupportedNodeMessage\(dependencies\.requiredNode/);
  });

  it("the standalone bin refuses when it cannot read its range, for every command including start", () => {
    const source = read("scripts/standalone/work-intelligence.mjs");
    expect(source).toContain("gateScriptEntry(import.meta.url)");
    expect(source.indexOf("gateScriptEntry(import.meta.url)")).toBeLessThan(source.indexOf("standalone-cli.js"));
  });
});

describe("a shell on a Node.js without node:sqlite", () => {
  const directory = mkdtempSync(join(tmpdir(), "wi-shell-"));
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  /** The shell as the build ships it, in the layout it reads its package.json from, with every dynamic import target replaced by a program that needs node:sqlite. */
  function install(file: string, engines: string | undefined): string {
    const root = join(directory, `${file.replaceAll("/", "_")}-${engines ?? "none"}`.replace(/[^\w.-]/g, "_"));
    const name = file.split("/").pop()?.replace(/\.ts$/, ".js") ?? "";
    const source = read(file);
    mkdirSync(join(root, "apps/app/dist"), { recursive: true });
    mkdirSync(join(root, "plugins/work-intelligence/scripts"), { recursive: true });
    cpSync(new URL(NODE_RANGE, ROOT), join(root, NODE_RANGE));
    for (const module of GATE_IMPORTS)
      cpSync(
        new URL(`plugins/work-intelligence/scripts/${module}`, ROOT),
        join(root, `plugins/work-intelligence/scripts/${module}`),
      );
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ type: "module", ...(engines === undefined ? {} : { engines: { node: engines } }) }),
    );
    const shell = transformSync(source, { loader: "ts", format: "esm", target: "node24" }).code;
    writeFileSync(join(root, "apps/app/dist", name), shell);
    for (const target of source.matchAll(/await import\("(\.\/[^"]+)"\)/g)) {
      writeFileSync(
        join(root, "apps/app/dist", String(target[1])),
        'import "node:sqlite";\nprocess.stderr.write("REAL ENTRY RAN\\n");\nexport const main = async () => {};\nexport const startApi = () => {};\nexport const runDatabaseCli = async () => 0;\nexport const runDatabaseProcess = async () => {};\nexport const runServiceProcess = async () => {};\nexport const runEvalRecallProcess = async () => {};\nexport const runFinalizeReminderProcess = async () => {};\nexport const runCodexFinalizeReminderProcess = async () => {};\n',
      );
    }
    return join(root, "apps/app/dist", name);
  }

  function run(path: string, flags: string[], input: string) {
    const result = spawnSync(process.execPath, [...flags, path], { input, encoding: "utf8", timeout: 20_000 });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  const PLAIN = ENTRIES.filter((file) => !HOOKS.includes(file) && file !== "apps/mcp/src/launcher.ts");

  it.each(PLAIN)("%s prints the refusal and ends with the refusal code, not a module-link error", (file) => {
    const result = run(install(file, ">=999.0.0"), ["--no-experimental-sqlite"], "");
    expect(result.stderr).toContain("需要 Node.js >=999.0.0");
    expect(result.stderr).not.toContain("ERR_UNKNOWN_BUILTIN_MODULE");
    expect(result.stderr).not.toContain("REAL ENTRY RAN");
    expect(result.status).toBe(UNSUPPORTED_NODE_EXIT_CODE);
  });

  it.each(PLAIN)("%s refuses when it cannot read the range at all (fails closed)", (file) => {
    const result = run(install(file, undefined), ["--no-experimental-sqlite"], "");
    expect(result.stderr).toContain("讀不到");
    expect(result.stderr).not.toContain("REAL ENTRY RAN");
    expect(result.status).toBe(UNSUPPORTED_NODE_EXIT_CODE);
  });

  it.each(PLAIN)(
    "%s hands over to the real entry when the Node.js is supported (so the checks above are not vacuous)",
    (file) => {
      const result = run(install(file, ">=1.0.0"), [], "");
      expect(result.stderr).toContain("REAL ENTRY RAN");
      expect(result.status).toBe(0);
    },
  );

  it.each(HOOKS)("%s answers the event itself, ends with 0 and never reaches the real hook", (file) => {
    const refused = run(
      install(file, ">=999.0.0"),
      ["--no-experimental-sqlite"],
      JSON.stringify({ hook_event_name: "UserPromptSubmit" }),
    );
    expect(refused.status).toBe(0);
    expect(refused.stderr).toBe("");
    const output = JSON.parse(refused.stdout) as { hookSpecificOutput: { additionalContext: string } };
    expect(output.hookSpecificOutput.additionalContext).toContain(">=999.0.0");
    const stop = run(
      install(file, ">=999.0.0"),
      ["--no-experimental-sqlite"],
      JSON.stringify({ hook_event_name: "Stop" }),
    );
    expect(stop).toMatchObject({ status: 0, stdout: "", stderr: "" });
    const supported = run(install(file, ">=1.0.0"), [], JSON.stringify({ hook_event_name: "UserPromptSubmit" }));
    expect(supported.stderr).toContain("REAL ENTRY RAN");
    expect(supported.stdout).toBe("");
  });

  /** The standalone package layout: bin/ beside package.json, the gate and the launcher helper copied into bin/, and a libexec bundle that needs node:sqlite. */
  function installStandalone(engines: string | undefined): string {
    const root = join(directory, `standalone-${engines ?? "none"}`.replace(/[^\w.-]/g, "_"));
    mkdirSync(join(root, "bin"), { recursive: true });
    mkdirSync(join(root, "libexec/apps/server/dist"), { recursive: true });
    cpSync(new URL("scripts/standalone/work-intelligence.mjs", ROOT), join(root, "bin/work-intelligence.mjs"));
    cpSync(new URL(NODE_RANGE, ROOT), join(root, "bin/node-range.mjs"));
    for (const module of GATE_IMPORTS)
      cpSync(new URL(`plugins/work-intelligence/scripts/${module}`, ROOT), join(root, `bin/${module}`));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ type: "module", ...(engines === undefined ? {} : { engines: { node: engines } }) }),
    );
    writeFileSync(
      join(root, "libexec/apps/server/dist/standalone-cli.js"),
      'import "node:sqlite";\nprocess.stderr.write("REAL ENTRY RAN\\n");\nexport const runStandaloneCli = async () => 0;\n',
    );
    return join(root, "bin/work-intelligence.mjs");
  }

  it.each(["start", "check", "--help"])(
    "the standalone bin refuses `%s` on an unsupported Node.js, and when it cannot read its range",
    (command) => {
      for (const engines of [">=999.0.0", undefined]) {
        const result = spawnSync(process.execPath, ["--no-experimental-sqlite", installStandalone(engines), command], {
          encoding: "utf8",
          timeout: 20_000,
        });
        expect(result.stderr, `engines ${engines}`).toMatch(/需要 Node\.js >=999\.0\.0|讀不到/);
        expect(result.stderr).not.toContain("REAL ENTRY RAN");
        expect(result.status).toBe(UNSUPPORTED_NODE_EXIT_CODE);
      }
      const supported = spawnSync(process.execPath, [installStandalone(">=1.0.0"), command], {
        encoding: "utf8",
        timeout: 20_000,
      });
      expect(supported.stderr).toContain("REAL ENTRY RAN");
      expect(supported.status).toBe(0);
    },
  );
});
