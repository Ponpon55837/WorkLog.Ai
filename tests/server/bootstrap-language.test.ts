import { describe, expect, it } from "vitest";
import { unsupportedNodeMessage } from "../../plugins/work-intelligence/scripts/node-range.mjs";
import { BOOTSTRAP_TEXT, runBootstrap, type BootstrapDependencies } from "../../scripts/bootstrap-core.mjs";

type Language = "zh-TW" | "en-US";

/** Every branch of the bootstrap, printed in order. Node's own refusal sentence comes from node-range.mjs. */
async function transcript(language: Language): Promise<string> {
  const lines: string[] = [];
  const run = async (argv: string[], overrides: Partial<BootstrapDependencies>): Promise<void> => {
    const code = await runBootstrap(argv, {
      nodeVersion: "26.15.1",
      requiredNode: ">=26.15.1",
      pnpmVersion: () => "10.0.0",
      requiredPnpm: "10.0.0",
      interactive: true,
      serviceState: () => Promise.resolve("not_installed"),
      log: (message) => lines.push(message),
      error: (message) => lines.push(message),
      ask: (question) => {
        lines.push(question);
        return Promise.resolve("");
      },
      runStep: () => 0,
      language,
      ...overrides,
    });
    lines.push(`exit ${code}`);
  };
  await run(["--bogus"], {});
  await run(["--help"], {});
  await run([], { nodeVersion: "1.0.0" });
  await run([], { pnpmVersion: () => undefined });
  await run([], { pnpmVersion: () => "9.0.0" });
  await run([], { interactive: false });
  await run([], { ask: () => Promise.resolve("n") });
  await run(["--skip-agents", "--service"], {});
  await run([], { runStep: () => 1 });
  await run([], { serviceState: () => Promise.resolve("running") });
  await run([], { serviceState: () => Promise.resolve("invalid") });
  await run(["--yes"], { runStep: (args) => (args[0] === "service:install" || args[0] === "check" ? 1 : 0) });
  await run(["--service", "--yes"], { runStep: (args) => (args[0] === "service:install" ? 1 : 0) });
  return lines.join("\n") + "\n";
}

// The snapshot was written by the script before the language parameter existed, so it pins zh-TW byte for byte.
describe("bootstrap text by language", () => {
  it("writes zh-TW exactly as before", async () => {
    await expect(await transcript("zh-TW")).toMatchFileSnapshot("./__golden__/bootstrap-language-zh-TW.txt");
  });
});

describe("bootstrap text in en-US", () => {
  it("has the same sentences as zh-TW", () => {
    expect(Object.keys(BOOTSTRAP_TEXT["en-US"])).toEqual(Object.keys(BOOTSTRAP_TEXT["zh-TW"]));
  });

  it("writes no Chinese apart from the Node.js refusal of node-range.mjs", async () => {
    // node-range.mjs words its own refusal; it is printed as received.
    const refusal = unsupportedNodeMessage(">=26.15.1", "1.0.0") ?? "";
    const lines = (await transcript("en-US")).replaceAll(refusal, "").split("\n");
    expect(lines.filter((line) => /\p{Script=Han}/u.test(line))).toEqual([]);
  });
});
