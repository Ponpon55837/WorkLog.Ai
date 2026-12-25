import { afterEach, describe, expect, it } from "vitest";
import { SETUP_TEXT } from "../../packages/agent-setup/src/setup-text.js";
import { removeFixtures } from "./fixture.js";
import { removeScenarioRoots, transcript } from "./language-scenarios.js";

afterEach(() => {
  removeFixtures();
  removeScenarioRoots();
});

// The snapshot was written by the code before the language parameter existed, so it pins zh-TW byte for byte.
// Temporary paths are host paths, so the fixed strings are POSIX ones.
describe.skipIf(process.platform === "win32")("agent setup text by language", () => {
  it("writes zh-TW exactly as before", async () => {
    await expect(transcript("zh-TW")).toMatchFileSnapshot("./__golden__/language-zh-TW.txt");
  });

  // The scenarios' own fixture text is ASCII, so any Han character left comes from the package.
  it("writes no Chinese in en-US", () => {
    const lines = transcript("en-US").split("\n");
    expect(lines.length).toBeGreaterThan(1000);
    expect(lines.filter((line) => /\p{Script=Han}/u.test(line))).toEqual([]);
  });
});

// No scenario reaches these, so their zh-TW is pinned here, copied from the code before the language parameter.
describe("agent setup zh-TW messages the scenarios do not reach", () => {
  it("are unchanged", () => {
    const zh = "zh-TW";
    const variable = "WORK_INTELLIGENCE_DB";
    expect(SETUP_TEXT.uninstallNothing[zh]()).toBe("沒有可安全移除的 Work Intelligence 設定。");
    expect(SETUP_TEXT.hookNotPlainNode[zh]()).toBe("指令不是單純的 node [選項] <script> 形式");
    expect(SETUP_TEXT.hookNotNodeScriptForm[zh]()).toBe("指令不是 node <script> 形式");
    expect(SETUP_TEXT.tomlCwdUnsafe[zh]()).toBe("cwd 不是可安全改寫的單純寫法");
    expect(SETUP_TEXT.tomlDatabaseUnsafe[zh]({ variable })).toBe(`${variable} 不是可安全改寫的單純寫法`);
    expect(SETUP_TEXT.tomlEnvUnsafe[zh]({ variable })).toBe(`env 不是可安全補上 ${variable} 的單純寫法`);
    expect(SETUP_TEXT.tomlDatabaseRemoveUnsafe[zh]({ label: "L", location: "p", variable })).toBe(
      `L（p）：${variable} 不是可安全移除的單純寫法；保留且拒絕修改。`,
    );
    expect(SETUP_TEXT.applyFailed[zh]()).toBe("無法完成 Agent 設定。");
  });
});

// The scenarios cannot reach every message (some guard states setup never writes), so each entry is also called here.
describe("agent setup text table", () => {
  const sample = {
    ...{
      label: "L",
      path: "p",
      id: "i",
      variable: "V",
      location: "l",
      server: "s",
      root: "r",
      from: "a",
      to: "b",
      agent: "A",
    },
    ...{ event: "e", scriptPath: "s", relativePath: "r", reason: "why", database: "db", backup: "bak", unit: "codex" },
    ...{ names: ["A"], candidates: ["c"], keys: ["k"], differs: ["d"], missing: ["m"], parts: ["x"], matcher: "x" },
  };
  const variants = [
    ...(["create", "update", "delete"] as const).map((change) => ({ ...sample, change, finding: "current" })),
    ...["no-source", "unreadable", "missing-legacy", "missing-canonical", "missing-claude", "current-legacy"].map(
      (finding) => ({ ...sample, change: "create", finding }),
    ),
    ...["current", "stale-legacy", "stale"].map((finding) => ({ ...sample, change: "create", finding })),
    ...["same-as-app", "kept", "app-later"].map((kind) => ({
      ...sample,
      change: "create",
      finding: "current",
      note: { kind, database: "db" },
    })),
  ];
  const entries = Object.entries(SETUP_TEXT) as unknown as [string, Record<string, (params: unknown) => string>][];

  it.each(entries)("writes %s in both languages", (_key, texts) => {
    for (const params of variants) {
      // Some entries are only a product name and punctuation, so zh-TW is told apart by its full-width marks too.
      expect(texts["zh-TW"]!({ ...params, parts: ["x", "y"] })).toMatch(/\p{Script=Han}|[（），；：]/u);
      expect(texts["en-US"]!({ ...params, parts: ["x", "y"] })).not.toMatch(
        /\p{Script=Han}|[（），；：]|undefined|\[object/u,
      );
    }
  });
});
