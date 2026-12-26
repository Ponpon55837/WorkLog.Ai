import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bundleOptions } from "../../scripts/bundle.mjs";
import { hookSandbox } from "../helpers/hook-sandbox.js";

const sources = resolve(fileURLToPath(new URL("../../apps/mcp/src", import.meta.url)));
const ENTRIES = ["finalize-reminder", "codex-finalize-reminder"];
let output: string;
let dist: string;

beforeAll(async () => {
  output = mkdtempSync(join(tmpdir(), "work-intelligence-reminder-bundle-"));
  // The standalone package's layout: each entry reads the Node.js minimum from the package.json three folders up.
  const { engines } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    engines: { node: string };
  };
  writeFileSync(join(output, "package.json"), JSON.stringify({ type: "module", engines }));
  dist = join(output, "apps/mcp/dist");
  await build({
    ...bundleOptions,
    entryPoints: ENTRIES.map((name) => join(sources, `${name}.ts`)),
    outdir: dist,
  });
}, 120_000);

afterAll(() => {
  rmSync(output, { recursive: true, force: true });
});

// The bundle builds each reminder from its own entry file, and the two share the same finalize-reminder module: an entry
// that ran its main from inside that module would run in both (RT5-L4). One Stop event is meant for both reminders; each
// answers it differently and keeps its markers in a directory of its own, so these say which of them ran.
describe("the bundled reminder entries", () => {
  it.each([
    [
      "finalize-reminder runs the Claude reminder and not the Codex one",
      "finalize-reminder",
      { claude: ["<key>"], codex: ["<key>.dirty"] },
    ],
    [
      "codex-finalize-reminder runs the Codex reminder and not the Claude one",
      "codex-finalize-reminder",
      { claude: [], codex: ["<key>.dirty", "<key>.reminded"] },
    ],
  ] as const)("%s", (_, name, markers) => {
    const sandbox = hookSandbox();
    try {
      const run = sandbox.run(join(dist, `${name}.js`));
      expect(run.status, run.stderr).toBe(0);
      // One answer, not two: a second main would print a second line.
      const answer = JSON.parse(run.stdout) as Record<string, unknown>;
      expect(answer).toMatchObject({ decision: "block" });
      expect("hookSpecificOutput" in answer).toBe(name === "finalize-reminder");
      expect(sandbox.markers()).toEqual(markers);
    } finally {
      sandbox.dispose();
    }
  });
});
