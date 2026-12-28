import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { responseForCodexHook, type CodexReminderDeps } from "../../apps/mcp/src/codex-finalize-reminder-core.js";
import {
  compactedSessionReminder,
  compactionSummaryInstructions,
  missingStartedAtReason,
  reminderWithStart,
} from "../../apps/mcp/src/finalize-reminder-core.js";
import { writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";
import { hookSandbox } from "../helpers/hook-sandbox.js";
import { commands } from "../helpers/process-limit.js";

const STARTED = "2026-09-27T00:10:00.000Z";
const FILES = Array.from({ length: 31 }, (_, index) => `src/${index}.ts`);
const LISTED = FILES.slice(0, 30);

/** Every text the hooks can print: all the codes of the table, each with and without its optional parts. */
async function everyText(): Promise<string[]> {
  const codex: CodexReminderDeps = {
    isTrackedWorkspace: async () => true,
    hasTrackedFiles: async () => true,
    markerPaths: () => ({ dirty: "d", reminded: "r", segment: "s", preDenied: "p" }),
    markerExists: () => false,
    createMarker: () => true,
    writeMarker: () => true,
    readMarker: () => undefined,
    removeMarker: () => undefined,
    now: () => new Date(STARTED),
  };
  const prompt = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s", cwd: "/w" });
  const segment = JSON.parse((await responseForCodexHook(prompt, codex))!) as {
    hookSpecificOutput: { additionalContext: string };
  };
  return [
    reminderWithStart(undefined),
    reminderWithStart(STARTED),
    missingStartedAtReason(STARTED),
    missingStartedAtReason(STARTED, true),
    compactionSummaryInstructions({ lastFinalize: 0, segmentStartedAt: STARTED, files: ["a.ts", "b.ts"] }),
    compactionSummaryInstructions({ lastFinalize: 0, files: FILES }),
    compactedSessionReminder(STARTED, ["a.ts", "b.ts"]),
    compactedSessionReminder(undefined),
    segment.hookSpecificOutput.additionalContext,
  ];
}

const REMINDER_ZH =
  "這個專案有在 Work Intelligence 記錄，上次保存之後又改了檔案，還沒有保存工作記錄。如果這段工作已經完成，請依 work-intelligence skill 保存；如果還在進行或不需要記錄，直接結束這一輪即可。同一段工作只會提醒一次。";
const START_ZH = `這段工作的開始時間（上一次成功保存後的第一則訊息）：${STARTED}。保存時請把它填入 startedAt；completedAt 請省略，由伺服器記錄。`;
const MISSING_ZH = `保存被暫停一次：沒有填 startedAt。這段工作的開始時間（上一次成功保存後的第一則訊息）是 ${STARTED}，請把 startedAt 設為 ${STARTED} 後重新呼叫；completedAt 照舊省略。`;
const COMPACTED_ZH =
  "對話剛壓縮過，這段工作的狀態仍然有效：這個專案有在 Work Intelligence 記錄，上次保存之後改過檔案，還沒有保存工作記錄。";

afterEach(() => {
  writeDisplayLanguage("zh-TW");
});

describe("the hook texts in each language", () => {
  it("read in 繁體中文 byte for byte as before", async () => {
    expect(await everyText()).toEqual([
      REMINDER_ZH,
      `${REMINDER_ZH}${START_ZH}`,
      MISSING_ZH,
      `${MISSING_ZH}重新呼叫時也請為 changedFiles 補上 changedFileChanges（added／modified／deleted／renamed＋previousPath），依實際 diff，不要猜。`,
      `摘要請保留：這段工作尚未保存 Work Intelligence 工作記錄；開始時間 ${STARTED}；在記錄中專案改過的檔案：a.ts、b.ts。完成後要依 work-intelligence skill 保存。`,
      `摘要請保留：這段工作尚未保存 Work Intelligence 工作記錄；在記錄中專案改過的檔案：${LISTED.join("、")} 等 31 個。完成後要依 work-intelligence skill 保存。`,
      `${COMPACTED_ZH}${START_ZH}上次保存之後改過的檔案：a.ts、b.ts。工作完成後請依 work-intelligence skill 保存。`,
      `${COMPACTED_ZH}工作完成後請依 work-intelligence skill 保存。`,
      `這個專案有在 Work Intelligence 記錄。這段工作的開始時間是 ${STARTED}；之後保存工作記錄時請把 startedAt 設為 ${STARTED}，completedAt 省略。`,
    ]);
  });

  it("read in English without a Chinese character, with the same values", async () => {
    writeDisplayLanguage("en-US");
    const texts = await everyText();
    for (const text of texts) expect(text).not.toMatch(/\p{Script=Han}|[\u3000-\u303f\uff00-\uffef]/u);
    expect(texts[1]).toContain(STARTED);
    expect(texts[4]).toContain("a.ts, b.ts");
    expect(texts[5]).toContain(`${LISTED.join(", ")} and others, 31 in total`);
    expect(texts[8]).toContain(`set startedAt to ${STARTED}`);
  });

  // Real processes: nothing recorded, and a system that is not Chinese.
  it.skipIf(process.platform === "win32")("are English on an English system with nothing recorded", commands(2), () => {
    const sandbox = hookSandbox();
    try {
      const environment = sandbox.environment();
      rmSync(join(environment.WORK_INTELLIGENCE_CONFIG_DIR!, "display-language.json"));
      const env = { ...environment, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", LC_MESSAGES: "en_US.UTF-8" };
      for (const script of ["finalize-reminder.js", "codex-finalize-reminder.js"]) {
        const run = sandbox.run(resolve(import.meta.dirname, "../../apps/mcp/dist", script), { env });
        expect(run.status).toBe(0);
        expect(run.stdout).toContain("This project is recorded in Work Intelligence");
        expect(run.stdout).not.toMatch(/\p{Script=Han}/u);
      }
    } finally {
      sandbox.dispose();
    }
  });
});
