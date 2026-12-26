#!/usr/bin/env node
/**
 * Writes THIRD_PARTY_LICENSES.txt: every npm package whose code is in a released bundle, with its license text.
 * The set is what the bundlers actually read (server, MCP, desktop shell, web), so it is data, not a hand-kept list;
 * the versions are the installed ones, which `pnpm install --frozen-lockfile` takes from the lockfile.
 *
 *   node scripts/third-party-licenses.mjs          rewrite the file
 *   node scripts/third-party-licenses.mjs --check  fail when the file is not what this checkout would write
 *
 * Needs `pnpm install` and `pnpm build` (the web bundle reads the built workspace packages).
 */
import console from "node:console";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { SHELL_ENTRIES } from "../apps/desktop/scripts/shell-entries.mjs";
import { THIRD_PARTY_FILE, bundleOptions } from "./build-plugin.mjs";
import { MCP_ENTRIES, SERVER_ENTRIES } from "./build-standalone.mjs";
import { isMainModule } from "./main-module.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Code a bundler adds that is not a file below node_modules: the virtual module's prefix and the package it is from. */
const INJECTED_BY = [
  ["\0vite/", "vite"],
  ["\0plugin-vue:", "@vitejs/plugin-vue"],
];

const LICENSE_FILE = /^(licen[sc]e|copying|notice)/i;

/** The directory of the installed package that holds `file`, or undefined for the repository's own sources. */
export function packageDirectoryOf(file) {
  const path = file.replaceAll("\\", "/");
  const at = path.lastIndexOf("node_modules/");
  if (at < 0) return undefined;
  const start = at + "node_modules/".length;
  const parts = path.slice(start).split("/");
  return path.slice(0, start) + parts.slice(0, parts[0].startsWith("@") ? 2 : 1).join("/");
}

/** Vite's license file goes on to list what its own tool code bundles; only its runtime helpers reach our output. */
function licenseText(name, path) {
  let text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  if (name === "vite") text = text.split("\n# Licenses of bundled dependencies")[0];
  return text.replace(/[ \t]+$/gm, "").trim();
}

function describePackage(directory) {
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const files = readdirSync(directory)
    .filter((name) => LICENSE_FILE.test(name))
    .sort();
  if (files.length === 0 || typeof manifest.license !== "string") {
    throw new Error(`${manifest.name}@${manifest.version}: no license file or license field; add it by hand here`);
  }
  return {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license,
    text: files.map((file) => licenseText(manifest.name, join(directory, file))).join("\n\n"),
  };
}

async function bundledInputs(options) {
  const result = await build({
    ...options,
    absWorkingDir: repositoryRoot,
    metafile: true,
    write: false,
    logLevel: "error",
  });
  return Object.keys(result.metafile.inputs).map((input) => join(repositoryRoot, input));
}

async function webInputs() {
  const root = join(repositoryRoot, "apps/web");
  const { build: viteBuild } = await import(pathToFileURL(join(root, "node_modules/vite/dist/node/index.js")).href);
  const modules = new Set();
  const collect = {
    name: "work-intelligence-collect-modules",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk") for (const id of Object.keys(chunk.modules)) modules.add(id);
      }
    },
  };
  await viteBuild({ root, logLevel: "error", build: { write: false }, plugins: [collect] });
  return [...modules].map((id) => {
    if (!id.startsWith("\0")) return id;
    const injected = INJECTED_BY.find(([prefix]) => id.startsWith(prefix));
    if (!injected) throw new Error(`unknown generated module ${JSON.stringify(id)}: name its package in INJECTED_BY`);
    return join(root, "node_modules", injected[1], "package.json");
  });
}

async function shippedInputs() {
  const node = (entries, app) =>
    bundledInputs({
      ...bundleOptions,
      entryPoints: entries.map((name) => `apps/${app}/src/${name}.ts`),
      outdir: "dist/licenses-probe",
    });
  const shell = (entry, platform) =>
    bundledInputs({
      bundle: true,
      platform,
      format: "esm",
      external: ["electron"],
      entryPoints: [`apps/desktop/${entry}`],
      outdir: "dist/licenses-probe",
    });
  // esbuild adds its own module helpers to every bundle that needs them; they appear in no input list.
  const esbuildItself = join(repositoryRoot, "node_modules/esbuild/package.json");
  return {
    Server: [...(await node(SERVER_ENTRIES, "server")), esbuildItself],
    MCP: [...(await node(MCP_ENTRIES, "mcp")), esbuildItself],
    Desktop: [
      ...(await shell(SHELL_ENTRIES.main, "node")),
      ...(await shell(SHELL_ENTRIES.preload, "node")),
      ...(await shell(SHELL_ENTRIES.renderer, "browser")),
      esbuildItself,
    ],
    Web: await webInputs(),
  };
}

/** `[{ name, version, license, text, shippedIn }]`, ordered by name then version (code units, so every OS agrees). */
export function collectPackages(inputsByPart, describe = describePackage) {
  const found = new Map();
  const described = new Map();
  for (const [part, inputs] of Object.entries(inputsByPart)) {
    for (const input of inputs) {
      const directory = packageDirectoryOf(input);
      if (directory === undefined) continue;
      if (!described.has(directory)) described.set(directory, describe(directory));
      const entry = described.get(directory);
      const key = `${entry.name}@${entry.version}`;
      if (!found.has(key)) found.set(key, { ...entry, shippedIn: new Set() });
      found.get(key).shippedIn.add(part);
    }
  }
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...found.values()]
    .sort((a, b) => order(a.name, b.name) || order(a.version, b.version))
    .map((entry) => ({ ...entry, shippedIn: [...entry.shippedIn].sort() }));
}

export function renderNotices(packages) {
  const rule = "=".repeat(80);
  return [
    "THIRD-PARTY SOFTWARE IN WORK INTELLIGENCE",
    "",
    "Generated by scripts/third-party-licenses.mjs. Do not edit: run `pnpm licenses:write`.",
    "Work Intelligence's own license is in LICENSE. The packages below are bundled into the released files; each license",
    "asks that its copyright and permission notice travel with copies, so every text follows in full.",
    "",
    "The desktop App also carries software that is not an npm bundle and keeps its own license files:",
    "- Electron and Chromium: LICENSE.electron.txt and LICENSES.chromium.html (next to the program on Windows,",
    "  in Contents/Resources on macOS).",
    "- Node.js, including SQLite: node/LICENSE inside the runtime folder of runtime-bundle.",
    "",
    ...packages.map((entry) => `${entry.name} ${entry.version} | ${entry.license} | ${entry.shippedIn.join(", ")}`),
    "",
    ...packages.flatMap((entry) => [rule, `${entry.name} ${entry.version} (${entry.license})`, rule, entry.text, ""]),
  ].join("\n");
}

async function main() {
  const text = renderNotices(collectPackages(await shippedInputs()));
  const name = relative(repositoryRoot, THIRD_PARTY_FILE);
  if (!process.argv.includes("--check")) {
    writeFileSync(THIRD_PARTY_FILE, text);
    console.log(`third-party-licenses: wrote ${name}`);
    return;
  }
  if (!existsSync(THIRD_PARTY_FILE) || readFileSync(THIRD_PARTY_FILE, "utf8") !== text) {
    console.error(`third-party-licenses: ${name} does not match the bundled packages; run \`pnpm licenses:write\``);
    process.exit(1);
  }
  console.log(`third-party-licenses: ${name} is current`);
}

if (isMainModule(import.meta)) await main();
