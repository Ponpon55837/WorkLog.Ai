import { commandName } from "@work-intelligence/shared";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import type { TextTable } from "./text-table.js";

/** @internal test-only */
export const TEXT = {
  inUse: {
    "zh-TW": (port: number, check: string) =>
      [
        `127.0.0.1:${port} 已被占用，Work Intelligence 沒有啟動。`,
        `可能已有 Work Intelligence 在執行（開啟 http://127.0.0.1:${port} 確認），或其他程式使用了這個 port。`,
        `請停止占用的程式，或設定 WORK_INTELLIGENCE_PORT 改用其他 port；也可以執行 ${check} 檢查。`,
      ].join("\n"),
    "en-US": (port: number, check: string) =>
      [
        `127.0.0.1:${port} is already in use, so Work Intelligence did not start.`,
        `Work Intelligence may already be running (open http://127.0.0.1:${port} to confirm), or another program is using this port.`,
        `Stop the program that holds it, or set WORK_INTELLIGENCE_PORT to use another port; you can also run ${check} to check.`,
      ].join("\n"),
  },
  denied: {
    "zh-TW": (port: number) => `沒有權限使用 127.0.0.1:${port}。請設定 WORK_INTELLIGENCE_PORT 改用 1024 以上的 port。`,
    "en-US": (port: number) =>
      `There is no permission to use 127.0.0.1:${port}. Set WORK_INTELLIGENCE_PORT to use a port of 1024 or above.`,
  },
  failed: {
    "zh-TW": (port: number, check: string) => `Work Intelligence 無法在 127.0.0.1:${port} 啟動。請執行 ${check} 檢查。`,
    "en-US": (port: number, check: string) =>
      `Work Intelligence could not start on 127.0.0.1:${port}. Run ${check} to check.`,
  },
} satisfies TextTable;

export function describeListenError(
  error: unknown,
  port: number,
  standalone: boolean | undefined,
  language: DisplayLanguage,
): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  if (code === "EADDRINUSE") return TEXT.inUse[language](port, commandName("check", standalone));
  if (code === "EACCES") return TEXT.denied[language](port);
  return TEXT.failed[language](port, commandName("check", standalone));
}
