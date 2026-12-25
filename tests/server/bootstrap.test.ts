import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SUPPORTED_NODE_RANGE } from "../../packages/shared/src/index.js";
import {
  defaultBootstrapDependencies,
  runBootstrap,
  type BootstrapDependencies,
} from "../../scripts/bootstrap-core.mjs";

interface Harness {
  dependencies: BootstrapDependencies;
  steps: string[];
  output: string[];
  errors: string[];
  questions: string[];
}

function createHarness(
  overrides: Partial<BootstrapDependencies> = {},
  options: { answers?: string[]; failing?: string[] } = {},
): Harness {
  const steps: string[] = [];
  const output: string[] = [];
  const errors: string[] = [];
  const questions: string[] = [];
  const answers = [...(options.answers ?? [])];
  const dependencies: BootstrapDependencies = {
    nodeVersion: "24.24.0",
    requiredNode: SUPPORTED_NODE_RANGE,
    pnpmVersion: () => "11.16.0",
    requiredPnpm: "11.16.0",
    interactive: true,
    language: "zh-TW",
    serviceState: async () => "not_installed",
    log: (message) => output.push(message),
    error: (message) => errors.push(message),
    ask: async (question) => {
      questions.push(question);
      return answers.shift() ?? "";
    },
    runStep: (args) => {
      const command = args.join(" ");
      steps.push(command);
      return options.failing?.includes(command) ? 1 : 0;
    },
    ...overrides,
  };
  return { dependencies, steps, output, errors, questions };
}

describe("pnpm bootstrap", () => {
  it("reads the Node.js range from package.json engines", () => {
    expect(defaultBootstrapDependencies().requiredNode).toBe(SUPPORTED_NODE_RANGE);
  });

  it("runs install, build, setup:agents and doctor in order after one confirmation", async () => {
    const harness = createHarness({}, { answers: ["", "n"] });
    expect(await runBootstrap([], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual(["install", "build", "setup:agents", "check"]);
    expect(harness.questions).toHaveLength(2);
    expect(harness.output.join("\n")).toContain("pnpm start");
    expect(harness.output.join("\n")).toContain("或執行 pnpm track <資料夾>");
  });

  it.each([
    ["zh-TW", "保留未動"],
    ["en-US", "left untouched"],
  ] as const)(
    "goes on to the service and the diagnosis when setup:agents kept units, and says so (%s)",
    async (...row) => {
      const [language, words] = row;
      const steps: string[] = [];
      const harness = createHarness({
        language,
        runStep: (args) => {
          steps.push(args.join(" "));
          return args[0] === "setup:agents" ? 2 : 0;
        },
      });

      expect(await runBootstrap(["--yes", "--service"], harness.dependencies)).toBe(0);

      expect(steps).toEqual(["install", "build", "setup:agents", "service:install", "check"]);
      expect(harness.errors).toEqual([]);
      expect(harness.output.filter((line) => line.includes(words))).toHaveLength(2);
      // 2 also follows a declined or non-interactive run, where nothing was written.
      expect(harness.output.join("\n")).not.toMatch(/其他項目已處理|The others are done/);
    },
  );

  // A recursive `pnpm --filter … exec` turns every failing code into 1, so the 2 would never reach bootstrap.
  it("runs setup:agents in a way that passes its exit code through", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(manifest.scripts["setup:agents"]).toBe("pnpm --dir apps/server exec tsx src/setup-agents.ts");
  });

  it("stops when another step ends with 2", async () => {
    const harness = createHarness({ runStep: (args) => (args[0] === "build" ? 2 : 0) });

    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(1);
  });

  it("tells an updated install that connected MCP sessions switch builds without reconnecting", async () => {
    const harness = createHarness();
    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(0);
    const output = harness.output.join("\n");
    expect(output).toContain("之後更新不必重新連線");
    expect(output).toContain("restartRequired");
    expect(output).not.toContain("在 Agent 重新連線 MCP");
  });

  it.each([
    "22.23.5",
    "23.11.0",
    "24.6.0",
    "24.22.2",
    "24.22.3",
    "24.23.9",
    "25.9.0",
    "26.14.0",
    "26.15.0",
    "26.15.1-pre",
  ])("stops before running anything on Node.js %s, which is outside engines.node", async (nodeVersion) => {
    const harness = createHarness({ nodeVersion });
    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(1);
    expect(harness.steps).toEqual([]);
    const errors = harness.errors.join("\n");
    expect(errors).toContain(SUPPORTED_NODE_RANGE);
    expect(errors).toContain(nodeVersion);
    expect(errors).toContain("24.24.0");
  });

  it.each(["24.24.0", "24.99.1", "26.15.1", "v26.16.0"])("runs on the supported Node.js %s", async (nodeVersion) => {
    const harness = createHarness({ nodeVersion });
    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(0);
  });

  it("stops when pnpm is older than the repository requires", async () => {
    const harness = createHarness({ pnpmVersion: () => "10.0.0" });
    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(1);
    expect(harness.steps).toEqual([]);
  });

  it("runs nothing when the interactive confirmation is declined", async () => {
    const harness = createHarness({}, { answers: ["n"] });
    expect(await runBootstrap([], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual([]);
  });

  it("only prints the plan in a non-interactive terminal without --yes", async () => {
    const harness = createHarness({ interactive: false });
    expect(await runBootstrap([], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual([]);
    expect(harness.questions).toEqual([]);
    expect(harness.output.join("\n")).toContain("--yes");
  });

  it("runs non-interactively with --yes and skips the service without asking", async () => {
    const harness = createHarness({ interactive: false });
    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual(["install", "build", "setup:agents", "check"]);
    expect(harness.questions).toEqual([]);
  });

  it("skips connecting Agents with --skip-agents", async () => {
    const harness = createHarness({}, { answers: ["", "n"] });
    expect(await runBootstrap(["--skip-agents"], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual(["install", "build", "check"]);
  });

  it("stops at a failed build and runs nothing after it", async () => {
    const harness = createHarness({}, { answers: [""], failing: ["build"] });
    expect(await runBootstrap([], harness.dependencies)).toBe(1);
    expect(harness.steps).toEqual(["install", "build"]);
    expect(harness.errors.join("\n")).toContain("pnpm bootstrap");
  });

  it("installs the login service only after a yes answer or --service", async () => {
    const declined = createHarness({}, { answers: ["", "n"] });
    await runBootstrap([], declined.dependencies);
    expect(declined.steps).not.toContain("service:install");

    const accepted = createHarness({}, { answers: ["", "y"] });
    await runBootstrap([], accepted.dependencies);
    expect(accepted.steps).toEqual(["install", "build", "setup:agents", "service:install", "check"]);

    const flagged = createHarness({ interactive: false });
    await runBootstrap(["--yes", "--service"], flagged.dependencies);
    expect(flagged.steps).toEqual(["install", "build", "setup:agents", "service:install", "check"]);
    expect(flagged.questions).toEqual([]);
  });

  it("does not ask about the login service when it is already installed and reminds to restart it", async () => {
    const harness = createHarness({ serviceState: async () => "stopped" }, { answers: [""] });
    expect(await runBootstrap([], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual(["install", "build", "setup:agents", "check"]);
    expect(harness.questions).toHaveLength(1);
    expect(harness.output.join(" ")).toContain("pnpm service:restart 重啟服務");

    const quiet = createHarness({ interactive: false, serviceState: async () => "stopped" });
    await runBootstrap(["--yes"], quiet.dependencies);
    expect(quiet.steps).not.toContain("service:install");
    expect(quiet.output.join(" ")).toContain("pnpm service:restart 重啟服務");
  });

  it("sends a login service config the manager cannot load to service:install, not service:restart", async () => {
    const accepted = createHarness({ serviceState: async () => "invalid" }, { answers: ["", ""] });
    expect(await runBootstrap([], accepted.dependencies)).toBe(0);
    expect(accepted.steps).toEqual(["install", "build", "setup:agents", "service:install", "check"]);
    const reminder = accepted.output.find((line) => line.includes("無法被服務管理器載入")) ?? "";
    expect(reminder).toContain("pnpm service:install");
    expect(accepted.output).not.toContain("更新後請執行 pnpm service:restart 重啟服務，讓新版生效。");

    const declined = createHarness({ serviceState: async () => "invalid" }, { answers: ["", "n"] });
    await runBootstrap([], declined.dependencies);
    expect(declined.steps).not.toContain("service:install");

    const quiet = createHarness({ interactive: false, serviceState: async () => "invalid" });
    await runBootstrap(["--yes"], quiet.dependencies);
    expect(quiet.steps).not.toContain("service:install");
    expect(quiet.output.join(" ")).toContain("請執行 pnpm service:install 重新寫入");
    expect(quiet.output).not.toContain("更新後請執行 pnpm service:restart 重啟服務，讓新版生效。");
  });

  it("still runs the service step with --service even when it is already installed", async () => {
    const harness = createHarness({ interactive: false, serviceState: async () => "stopped" });
    await runBootstrap(["--yes", "--service"], harness.dependencies);
    expect(harness.steps).toContain("service:install");
  });

  it("does not fail when doctor reports a problem", async () => {
    const harness = createHarness({ interactive: false }, { failing: ["check"] });
    expect(await runBootstrap(["--yes"], harness.dependencies)).toBe(0);
    expect(harness.steps.at(-1)).toBe("check");
  });

  it("rejects unknown flags with usage and exit code 2", async () => {
    const harness = createHarness();
    expect(await runBootstrap(["--bogus"], harness.dependencies)).toBe(2);
    expect(harness.steps).toEqual([]);
    expect(harness.errors.join("\n")).toContain("用法");
  });

  it("prints usage for --help without running anything", async () => {
    const harness = createHarness();
    expect(await runBootstrap(["--help"], harness.dependencies)).toBe(0);
    expect(harness.steps).toEqual([]);
    expect(harness.output.join("\n")).toContain("--skip-agents");
  });
});
