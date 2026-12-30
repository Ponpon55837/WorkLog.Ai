// Prints the bytes of the bundled files a started MCP server loads.
import console from "node:console";
import process from "node:process";
import { build } from "esbuild";
import { bundleGroups, bundleOptions } from "../../../../scripts/bundle.mjs";

const group = bundleGroups(["index", "finalize-reminder", "codex-finalize-reminder"]).find((names) =>
  names.includes("index"),
);
const { metafile } = await build({
  ...bundleOptions,
  absWorkingDir: process.cwd(),
  entryPoints: group.map((name) => `apps/mcp/src/${name}.ts`),
  outdir: `${process.cwd()}/virtual`,
  write: false,
  metafile: true,
  logLevel: "silent",
});
const { outputs } = metafile;
const shell = Object.keys(outputs).find((path) => outputs[path].entryPoint === "apps/mcp/src/index.ts");
const loaded = new Set();
const waiting = [shell];
while (waiting.length > 0) {
  const path = waiting.pop();
  if (loaded.has(path)) continue;
  loaded.add(path);
  for (const { external, kind, path: next } of outputs[path].imports) {
    if (!external && (kind === "import-statement" || path === shell)) waiting.push(next);
  }
}
console.log([...loaded].reduce((sum, path) => sum + outputs[path].bytes, 0));
