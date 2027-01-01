import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";
import { collectDoctorFindings, type DoctorFinding } from "../../apps/server/src/doctor-core.js";
import {
  getMcpRuntimeStatus,
  readMcpBuildIdentity,
  registerMcpProcess,
} from "../../packages/shared/src/mcp-runtime.js";
import { createMcpRuntimeFixture } from "../helpers/mcp-runtime-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Language = "zh-TW" | "en-US";

const CHINESE = /[\p{Script=Han}，。：；！？（）「」、]/u;
const directories: string[] = [];

afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function home() {
  const directory = makeTemporaryDirectory("work-intelligence-doctor-language-");
  directories.push(directory);
  const homeDirectory = join(directory, "home");
  mkdirSync(join(homeDirectory, ".claude"), { recursive: true });
  return {
    directory,
    homeDirectory,
    repositoryRoot: createMcpRuntimeFixture(join(directory, "repository")),
    environment: {
      HOME: homeDirectory,
      CLAUDE_CONFIG_DIR: join(homeDirectory, ".claude"),
      WORK_INTELLIGENCE_DB: join(directory, "synthetic.sqlite"),
      // Its own port, as in cli-language-scenarios.ts.
      WORK_INTELLIGENCE_PORT: "65529",
    },
  };
}

async function finding(options: ReturnType<typeof home>, title: string, language: Language): Promise<DoctorFinding> {
  const findings = await collectDoctorFindings({
    ...options,
    language,
    userServiceStatus: {
      supported: false,
      state: "unsupported",
      manager: null,
      enabled: false,
      running: false,
      configPath: join(options.directory, "service.conf"),
      databasePath: options.environment.WORK_INTELLIGENCE_DB,
      backupDirectory: join(options.directory, "backups"),
      logPath: join(options.directory, "server.log"),
    },
    userServiceNode: null,
  });
  const found = findings.find((item) => item.title === title);
  if (!found) throw new Error(`No ${title} finding`);
  return found;
}

const words = (item: DoctorFinding) => `${item.detail}\n${item.recommendation ?? ""}`;

// The doctor words each state of the MCP runtime itself; @work-intelligence/shared keeps its own zh-TW for MCP and Web.
const RUNTIME_STATES: Array<[string, (repositoryRoot: string) => () => void]> = [
  ["no monitored connection", () => () => {}],
  [
    "a connection of another contract",
    (root) => registerMcpProcess(root, { ...readMcpBuildIdentity(root)!, compatibilityId: "b".repeat(64) }),
  ],
  [
    "a build that cannot be identified",
    (root) => {
      writeFileSync(join(root, "apps/mcp/dist/index.js"), "export {};\n");
      return () => {};
    },
  ],
];

describe("doctor's MCP runtime line by language", () => {
  it.each(RUNTIME_STATES)("says %s in the chosen language", async (_name, arrange) => {
    const options = home();
    const release = arrange(options.repositoryRoot);
    try {
      const shared = getMcpRuntimeStatus(options.repositoryRoot, undefined, {
        environment: process.env,
      }).message!;
      expect((await finding(options, "MCP runtime", "zh-TW")).detail).toContain(shared);
      expect(words(await finding(options, "MCP runtime", "en-US"))).not.toMatch(CHINESE);
    } finally {
      release();
    }
  });
});

describe("doctor's old-form hook by language", () => {
  it("says what is wrong and how to fix it", async () => {
    const options = home();
    const command = String.raw`"C:\bin\work-intelligence-launcher.cmd" claude-finalize-reminder`;
    writeFileSync(
      join(options.homeDirectory, ".claude/settings.json"),
      JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } }),
    );
    const original = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...original, value: "win32" });
    try {
      const chinese = words(await finding(options, "Claude 全域 hook", "zh-TW"));
      expect(chinese).toContain("指令格式已過期");
      expect(chinese).toContain("預覽並套用");
      const english = words(await finding(options, "Claude global hook", "en-US"));
      expect(english).toContain("old format");
      expect(english).not.toMatch(CHINESE);
    } finally {
      Object.defineProperty(process, "platform", original);
    }
  });
});
