// What the MCP processes and the Node.js gate say about themselves (#724). 繁體中文 is checked against fixed strings taken
// from the source before this change (bd5847fb), never against the product's own tables.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { LAUNCHER_TEXT, McpSupervisor } from "../../apps/mcp/src/launcher.js";
import { PROCESS_TEXT } from "../../apps/mcp/src/process-text.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { McpStoreAccess } from "../../apps/mcp/src/store-access.js";
import { supervisedRestartStatus } from "../../apps/mcp/src/supervision.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";
import {
  exitUnlessSupportedNode,
  gateHookEntry,
  hookResponseForUnsupportedNode,
  unsupportedNodeMessage,
} from "../../plugins/work-intelligence/scripts/node-range.mjs";

// The server process keeps the language it first read, so this file records English before anything asks.
writeDisplayLanguage("en-US");
afterAll(() => {
  writeDisplayLanguage("zh-TW");
});
afterEach(() => {
  writeDisplayLanguage("en-US");
});

const RANGE = ">=24.24.0 <25 || >=26.15.1";
const HAN = /\p{Script=Han}/u;

const ZH_PROCESS = {
  runtimeStateUnwritable: "Work Intelligence MCP runtime 狀態無法寫入；本次連線仍會回報本機建置狀態。",
  observationUnwritable: "Work Intelligence MCP 無法記錄 Agent 連線觀察；MCP 連線不受影響。",
  transportFailed: "Work Intelligence MCP transport 無法啟動。",
  databaseUnopenable: "Work Intelligence 資料庫無法開啟，請檢查資料庫檔案、目錄與權限。",
  launcherUpdated: "Work Intelligence MCP launcher 已更新；請重新連線 MCP 一次，之後的建置更新會自動切換。",
  buildSwitches: "磁碟上的 MCP 建置已更新；launcher 會在下一個請求前自動切換，不必重新連線。",
  reconnectAfterSchema: "資料庫 schema 已更新，請重新連線 Work Intelligence MCP。",
  reconnectBeforeWrite: "請重新連線 Work Intelligence MCP 後再寫入。",
  reconnectAfterUpdate: "若剛更新過，請重新連線 Work Intelligence MCP。",
} as const;
const ZH_LAUNCHER = {
  swapFailed: "Work Intelligence MCP 新版 server 無法啟動，仍使用目前版本；請檢查 pnpm build 的輸出後再試。",
  serverStopped: "Work Intelligence MCP server 行程意外結束，已自動重新啟動；請重試這個請求。",
  serverUnavailable: "Work Intelligence MCP server 無法啟動；請執行 pnpm build 後再試。",
  buildMarkerLeft:
    "Work Intelligence MCP：建置標記檔仍在（.work-intelligence-build-in-progress），先以目前的 dist 啟動；若沒有建置在執行，請重新執行 pnpm build。",
} as const;
const ZH_OUTSIDE = `Work Intelligence 需要 Node.js ${RANGE}，目前是 22.23.5。請升級到 Node.js 24.24.0 以上、25 以前，或 26.15.1 以上，再重新啟動。`;
const ZH_UNREADABLE =
  "Work Intelligence 讀不到這個安裝要求的 Node.js 範圍（package.json 的 engines.node），無法確認 Node.js 讀不到版本 可用。請重新安裝或重新建置。";
const ZH_HOOK = `${ZH_OUTSIDE}Work Intelligence 的保存提醒與記錄在這個 Node.js 上不會執行。`;

describe("every text of the processes, in both languages", () => {
  it("is byte for byte as before in 繁體中文 and has no Chinese in English", () => {
    for (const [code, expected] of Object.entries(ZH_PROCESS)) {
      const entry = PROCESS_TEXT[code as keyof typeof ZH_PROCESS];
      expect(entry["zh-TW"]()).toBe(expected);
      expect(entry["en-US"]()).not.toMatch(HAN);
    }
    const lease = { failure: "permission_denied", errorCode: "EACCES" };
    expect(PROCESS_TEXT.leaseUnwritable["zh-TW"](lease)).toBe(
      "Work Intelligence MCP lease 無法寫入（permission_denied EACCES）；系統狀態可能看不到本次連線。",
    );
    expect(PROCESS_TEXT.leaseUnwritable["zh-TW"]({ failure: "unknown" })).toBe(
      "Work Intelligence MCP lease 無法寫入（unknown）；系統狀態可能看不到本次連線。",
    );
    expect(PROCESS_TEXT.leaseUnwritable["en-US"](lease)).toBe(
      "Work Intelligence MCP cannot write its lease (permission_denied EACCES); the system status may not show this connection.",
    );
    expect(Object.keys(PROCESS_TEXT).sort()).toEqual([...Object.keys(ZH_PROCESS), "leaseUnwritable"].sort());
    expect(Object.keys(LAUNCHER_TEXT).sort()).toEqual(Object.keys(ZH_LAUNCHER).sort());
    for (const [code, expected] of Object.entries(ZH_LAUNCHER)) {
      const entry = LAUNCHER_TEXT[code as keyof typeof ZH_LAUNCHER];
      expect(entry["zh-TW"]()).toBe(expected);
      expect(entry["en-US"]()).not.toMatch(HAN);
    }
  });

  it("says the Node.js refusal in the language asked for", () => {
    expect(unsupportedNodeMessage(RANGE, "22.23.5", "zh-TW")).toBe(ZH_OUTSIDE);
    expect(unsupportedNodeMessage(RANGE, "22.23.5", "en-US")).toBe(
      `Work Intelligence needs Node.js ${RANGE}; this is 22.23.5. Upgrade to Node.js 24.24.0 or later and earlier than 25, or 26.15.1 or later, then start it again.`,
    );
    expect(unsupportedNodeMessage(undefined, "", "zh-TW")).toBe(ZH_UNREADABLE);
    expect(unsupportedNodeMessage(undefined, "", "en-US")).toBe(
      "Work Intelligence cannot read the Node.js range this installation requires (engines.node in package.json), so it cannot confirm that Node.js an unreadable version works. Reinstall or rebuild it.",
    );
    const payload = JSON.stringify({ hook_event_name: "PreCompact" });
    expect(hookResponseForUnsupportedNode(RANGE, payload, "22.23.5", "zh-TW")).toEqual({
      supported: false,
      response: ZH_HOOK,
    });
    expect(hookResponseForUnsupportedNode(RANGE, payload, "22.23.5", "en-US")).toEqual({
      supported: false,
      response: `${unsupportedNodeMessage(RANGE, "22.23.5", "en-US")} Work Intelligence's save reminders and records do not run on this Node.js.`,
    });
  });

  it("the gates read the recorded language", () => {
    const written: string[] = [];
    const options = { version: "22.23.5", write: (text: string) => written.push(text), exit: () => undefined };
    exitUnlessSupportedNode(RANGE, options);
    gateHookEntry(new URL("../../apps/mcp/dist/finalize-reminder.js", import.meta.url), {
      ...options,
      readInput: () => JSON.stringify({ hook_event_name: "PreCompact" }),
    });
    expect(written).toHaveLength(2);
    expect(written.join("")).toContain("Upgrade to Node.js");
    expect(written.join("")).not.toMatch(HAN);
  });
});

describe("the gate's language", () => {
  const config = mkdtempSync(join(tmpdir(), "wi-gate-text-"));
  afterAll(() => rmSync(config, { recursive: true, force: true }));
  afterEach(() => vi.restoreAllMocks());
  const gate = fileURLToPath(new URL("../../plugins/work-intelligence/scripts/node-range.mjs", import.meta.url));

  it("is the recorded one in a fresh process", () => {
    writeFileSync(join(config, "display-language.json"), '{"language":"en-US"}\n');
    const env: NodeJS.ProcessEnv = { ...process.env, WORK_INTELLIGENCE_CONFIG_DIR: config };
    const code = `import { exitUnlessSupportedNode } from ${JSON.stringify(pathToFileURL(gate).href)}; exitUnlessSupportedNode(">=999.0.0");`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8" });
    expect(result.status).toBe(78);
    expect(result.stderr).toContain("Work Intelligence needs Node.js >=999.0.0");
    expect(result.stderr).not.toMatch(HAN);
  });

  // The system's locale is injected: Intl is where processLanguage reads it, on every platform.
  it.each([
    ["en-US", "Work Intelligence needs Node.js"],
    ["ja-JP", "Work Intelligence needs Node.js"],
    ["zh-TW", "Work Intelligence 需要 Node.js"],
  ])("is the system's when nothing is recorded: %s", (locale, expected) => {
    const empty = mkdtempSync(join(config, "empty-"));
    vi.stubEnv("WORK_INTELLIGENCE_CONFIG_DIR", empty);
    vi.spyOn(Intl, "DateTimeFormat").mockReturnValue({
      resolvedOptions: () => ({ locale }),
    } as unknown as Intl.DateTimeFormat);
    const written: string[] = [];
    exitUnlessSupportedNode(RANGE, {
      version: "22.23.5",
      write: (text: string) => written.push(text),
      exit: () => undefined,
    });
    vi.unstubAllEnvs();
    expect(written.join("")).toContain(expected);
  });

  // The gate runs before anything else on an old Node.js, so what it imports must stay this small.
  it("the gate loads only built-ins and the two scripts beside it", () => {
    const loaded = new Set<string>();
    const pending = [gate];
    while (pending.length > 0) {
      const file = pending.pop()!;
      for (const [, specifier] of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) {
        if (specifier!.startsWith("node:")) continue;
        expect(specifier, file).toMatch(/^\.\/[\w-]+\.mjs$/);
        const next = join(file, "..", specifier!);
        if (!loaded.has(next)) pending.push(next);
        loaded.add(next);
      }
    }
    expect([...loaded].map((file) => file.split(/[\\/]/).pop()).sort()).toEqual([
      "desktop-integration.mjs",
      "display-language.mjs",
    ]);
  });
});

describe("what the running processes send", () => {
  it("a supervised server reports the restart state in English", () => {
    const identity = { path: "launcher.js", hash: "a", version: 1 };
    const base = { restartRequired: true, updateAvailable: false, monitoringAvailable: true };
    expect(supervisedRestartStatus(base, identity, true).message).toBe(PROCESS_TEXT.launcherUpdated["en-US"]());
    expect(supervisedRestartStatus(base, identity, false).message).toBe(PROCESS_TEXT.buildSwitches["en-US"]());
  });

  it("a database that cannot be opened is reported in English", async () => {
    const access = new McpStoreAccess(join(tmpdir(), "none.sqlite"), () => {
      throw new Error("synthetic");
    });
    const resolution = await access.resolve();
    expect("failure" in resolution && resolution.failure.message).toBe(PROCESS_TEXT.databaseUnopenable["en-US"]());
  });

  it("both reconnect answers of a tool are in English", async () => {
    async function answer(store: WorkIntelligenceStore, restartRequired: boolean): Promise<string> {
      const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION, undefined, () => ({
        restartRequired,
        updateAvailable: false,
        monitoringAvailable: true,
      }));
      const client = new Client({ name: "process-language", version: "1.0.0" });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const result = await client.callTool({
        name: "work_write_idempotent",
        arguments: {
          operation: "work_record_knowledge",
          arguments: { projectRoot: tmpdir(), idempotencyKey: "k", kind: "gotcha", title: "t", body: "b" },
        },
      });
      await client.close();
      return (JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { error: string }).error;
    }
    const store = new WorkIntelligenceStore(":memory:");
    expect(await answer(store, true)).toBe(PROCESS_TEXT.reconnectBeforeWrite["en-US"]());
    store.recordKnowledge = () => {
      throw Object.assign(new Error("synthetic"), { code: "MCP_RESTART_REQUIRED" });
    };
    expect(await answer(store, false)).toBe(PROCESS_TEXT.reconnectAfterSchema["en-US"]());
    store.close();
  });

  it("the launcher reads the language at every output, to stderr and to the Agent", async () => {
    const config = mkdtempSync(join(tmpdir(), "wi-launcher-text-"));
    const input = new PassThrough();
    const output = new PassThrough();
    const errorOutput = new PassThrough();
    let sent = "";
    let logged = "";
    output.on("data", (chunk: Buffer) => (sent += chunk.toString("utf8")));
    errorOutput.on("data", (chunk: Buffer) => (logged += chunk.toString("utf8")));
    // A server that ends at once: the launcher cannot start it, at the start and at every request.
    const entryPath = join(config, "exits.js");
    writeFileSync(entryPath, "process.exit(1);\n");
    const supervisor = new McpSupervisor({
      entryPath,
      readBuildId: () => undefined,
      input,
      output,
      errorOutput,
    });
    // The launcher takes a child still alive after 50 ms for started; with that timer held, only the exit can end the wait.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await supervisor.start();
    const ask = async (id: number) => {
      sent = "";
      // Not expect.poll: it advances the held timers.
      const answered = once(output, "data");
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" })}\n`);
      await answered;
      return (JSON.parse(sent.split("\n")[0]!) as { error: { message: string } }).error.message;
    };
    expect(logged).toContain(LAUNCHER_TEXT.serverUnavailable["en-US"]());
    expect(await ask(1)).toBe(LAUNCHER_TEXT.serverUnavailable["en-US"]());
    writeDisplayLanguage("zh-TW");
    expect(await ask(2)).toBe(ZH_LAUNCHER.serverUnavailable);
    await supervisor.close();
    vi.useRealTimers();
    rmSync(config, { recursive: true, force: true });
  }, 60_000);
});
