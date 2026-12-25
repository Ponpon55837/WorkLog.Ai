// Each wrong version is one change to the prototype, in its own copy of the package. Every one must turn a test red.
// node docs/experiments/w2-setup-owner/mutants.mjs [name...]
import { execFile } from "node:child_process";
import { cpSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const JSON_CONFIG = "json-config.ts";
const HOOK_SPECS = "hook-specs.ts";

const MUTANTS = {
  "property-branch-off": [JSON_CONFIG, "if (previous?.adopted && JSON_OBJECT(current)) {", "if (false) {"],
  "hook-branch-off": [JSON_CONFIG, "  if (previous?.adopted) {\n", "  if (false) {\n"],
  "timeout-is-ours": [JSON_CONFIG, '["command", "shell"]', '["command", "shell", "timeout"]'],
  "shell-not-ours": [JSON_CONFIG, '["command", "shell"]', '["command"]'],
  "env-is-ours": [JSON_CONFIG, '["command", "args"]', '["command", "args", "env"]'],
  "args-not-ours": [JSON_CONFIG, '["command", "args"]', '["command"]'],
  "record-not-followed": [JSON_CONFIG, "if (!equalValue(expected, previous.expected)) setEntry", "if (false) setEntry"],
  "adopted-dropped": [JSON_CONFIG, "{ ...previous, expected } as ManagedEntry", "{ id: previous.id, kind: previous.kind, expected } as ManagedEntry"],
  "beside-current": [JSON_CONFIG, "away.length > 1 || there.length > 0", "away.length > 1"],
  "first-of-many": [JSON_CONFIG, "away.length > 1 || there.length > 0", "there.length > 0"],
  "old-form-rewritten": [JSON_CONFIG, "samePointer(entry, desired, spec.kind) || atTarget?.(entry)", "samePointer(entry, desired, spec.kind)"],
  "missing-field-kept": [JSON_CONFIG, "if (from[field] === undefined) delete entry[field];\n    else", "if (from[field] !== undefined)"],
  "ambiguous-goes-on": [JSON_CONFIG, 'if (step === "ambiguous") {', "if (false) {"],
  "whole-entries-too": [JSON_CONFIG, "  if (previous?.adopted) {\n", "  if (previous) {\n"],
  "whole-property-too": [JSON_CONFIG, "if (previous?.adopted && JSON_OBJECT(current)) {", "if (previous && JSON_OBJECT(current)) {"],
  "launcher-elsewhere-unseen": [HOOK_SPECS, "if (invokesLauncherAction(value, action)) return true;", ""],
  "checkout-elsewhere-unseen": [HOOK_SPECS, ".action === action) return true;", ".action === undefined) return true;"],
  "folders-forgotten": ["apply.ts", "{ ...beforeManifest.manifest, ...currentManifest.manifest, components }", "{ ...currentManifest.manifest, components }"],
};

function run(folder) {
  const env = { ...process.env, SETUP_OWNER_PACKAGE: folder, SETUP_OWNER_HISTORIES: "150" };
  const args = ["vitest", "run", "--config", "docs/experiments/w2-setup-owner/vitest.config.ts"];
  return new Promise((done) => {
    execFile("npx", args, { cwd: ROOT, env, timeout: 110_000, maxBuffer: 1 << 26 }, (error, stdout) =>
      done({ red: Boolean(error), out: stdout }),
    );
  });
}

async function check(name) {
  const [file, from, to] = MUTANTS[name];
  const folder = `agent-setup-${name}`;
  const copy = `${ROOT}/packages/${folder}`;
  const source = `${ROOT}/packages/agent-setup`;
  try {
    cpSync(`${source}/src`, `${copy}/src`, { recursive: true });
    cpSync(`${source}/package.json`, `${copy}/package.json`);
    symlinkSync(`${source}/node_modules`, `${copy}/node_modules`);
    const before = readFileSync(`${copy}/src/${file}`, "utf8");
    if (before.split(from).length !== 2) return `${name}\tNOT APPLIED`;
    writeFileSync(`${copy}/src/${file}`, before.replace(from, () => to));
    const { red, out } = await run(folder);
    const failed = [...out.matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((match) => match[1]);
    const cases = failed.filter((title) => /^\d/.test(title)).map((title) => title.slice(0, 2));
    const verdict = red && failed.length ? "red" : red ? "BROKEN" : "SURVIVED";
    return `${name}\t${verdict}\tcases ${[...new Set(cases)].join(",") || "-"}\thistories ${failed.length - cases.length}`;
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

// A wrong version only counts when the unchanged prototype passes the very same run.
const control = run("agent-setup");
const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(MUTANTS);
const lines = [];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let name = names.shift(); name; name = names.shift()) {
      const line = await check(name);
      lines.push(line);
      console.log(line);
    }
  }),
);
const { red: controlRed } = await control;
console.log(`unchanged prototype\t${controlRed ? "RED: the results above do not count" : "green"}`);
const missed = lines.filter((line) => line.split("\t")[1] !== "red");
console.log(`${lines.length - missed.length}/${lines.length} red`);
process.exitCode = missed.length || controlRed ? 1 : 0;
