import { z } from "zod";
import { commandName } from "@work-intelligence/shared";
import { getMcpRuntimeStatus } from "@work-intelligence/shared/mcp-runtime";
import { resolveServerPort } from "./server-port.js";
import { getUserServiceStatus, WINDOWS_TASK_NAME } from "./user-service.js";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import type { TextTable } from "./text-table.js";

/** @internal test-only */
export const TEXT = {
  serverRunning: {
    "zh-TW": (port: number) => `Work Intelligence server 正在 http://127.0.0.1:${port} 執行：`,
    "en-US": (port: number) => `The Work Intelligence server is running at http://127.0.0.1:${port}: `,
  },
  terminalHint: {
    "zh-TW": (start: string) => `若是用 ${start} 啟動，請在該終端機按 Ctrl+C。`,
    "en-US": (start: string) => `If you started it with ${start}, press Ctrl+C in that terminal. `,
  },
  windowsTaskHint: {
    "zh-TW": (task: string, install: string) =>
      `；也可以在工作排程器「結束」名為「${task}」的工作，維護後執行 ${install} 重新啟動`,
    "en-US": (task: string, install: string) =>
      `; you can also End the task named "${task}" in Task Scheduler, then run ${install} after maintenance to start it again`,
  },
  serviceHint: {
    "zh-TW": (uninstall: string, install: string, windowsHint: string) =>
      `若是登入自動啟動服務，請執行 ${uninstall} 停止，維護完成後執行 ${install} 恢復${windowsHint}。`,
    "en-US": (uninstall: string, install: string, windowsHint: string) =>
      `If it is the login auto-start service, run ${uninstall} to stop it, and after maintenance run ${install} to restore it${windowsHint}.`,
  },
  restartNote: {
    "zh-TW": () => "，服務管理器會自動重啟它，Ctrl+C 沒有用",
    "en-US": () => "; the service manager restarts it automatically, so Ctrl+C does not help",
  },
  runningAsService: {
    "zh-TW": (where: string, restartNote: string, serviceHint: string) =>
      `${where}這是登入自動啟動服務${restartNote}。${serviceHint}`,
    "en-US": (where: string, restartNote: string, serviceHint: string) =>
      `${where}this is the login auto-start service${restartNote}. ${serviceHint}`,
  },
  runningUnknown: {
    "zh-TW": (where: string, terminalHint: string, serviceHint: string) => `${where}${terminalHint}${serviceHint}`,
    "en-US": (where: string, terminalHint: string, serviceHint: string) => `${where}${terminalHint}${serviceHint}`,
  },
  runningInTerminal: {
    "zh-TW": (where: string, start: string) => `${where}請在執行 ${start} 的終端機按 Ctrl+C。`,
    "en-US": (where: string, start: string) => `${where}press Ctrl+C in the terminal that runs ${start}.`,
  },
  mcpConnections: {
    "zh-TW": (count: number) =>
      `有 ${count} 個 Agent MCP 連線（Claude Code／Codex 對話）正在使用（依此 checkout 的 MCP 連線計算）：請結束這些對話後重試。`,
    "en-US": (count: number) =>
      `${count} Agent MCP connection(s) (Claude Code / Codex conversations) are in use (counted from this checkout's MCP connections): end these conversations, then try again.`,
  },
  mcpUnknown: {
    "zh-TW": () => "無法判斷 MCP 連線數。",
    "en-US": () => "The number of MCP connections cannot be told.",
  },
  otherProgram: {
    "zh-TW": () => "可能是其他程式開著這個資料庫檔（例如雲端同步或資料庫檢視工具）。",
    "en-US": () => "Another program may have this database file open (for example cloud sync or a database viewer).",
  },
} satisfies TextTable;

export interface DatabaseBusyDiagnosisDependencies {
  probeServer?: (port: number) => Promise<boolean>;
  getMcpStatus?: () => { activeProcesses: number; monitoringAvailable: boolean };
  getServiceStatus?: () => { state: string };
  platform?: NodeJS.Platform;
  port?: number;
  standalone?: boolean;
  language: DisplayLanguage;
}

const HEALTH_PROBE_TIMEOUT_MS = 1500;
const HEALTH_SCHEMA = z.object({ ok: z.boolean(), app: z.literal("Work Intelligence") });

export function isDatabaseInUseError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === "DATABASE_IN_USE";
}

async function probeServerHealth(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
    });
    const parsed = HEALTH_SCHEMA.safeParse(await response.json());
    return response.ok && parsed.success && parsed.data.ok;
  } catch {
    return false;
  }
}

export async function diagnoseDatabaseInUse(
  repositoryRoot: string,
  dependencies: DatabaseBusyDiagnosisDependencies,
): Promise<string[]> {
  const { language } = dependencies;
  const port = dependencies.port ?? resolveServerPort();
  const probeServer = dependencies.probeServer ?? probeServerHealth;
  const getMcpStatus = dependencies.getMcpStatus ?? (() => getMcpRuntimeStatus(repositoryRoot));
  const getServiceStatus = dependencies.getServiceStatus ?? (() => getUserServiceStatus({ repositoryRoot }));
  const platform = dependencies.platform ?? process.platform;
  const command = (script: string): string => commandName(script, dependencies.standalone);
  const lines: string[] = [];
  let serverRunning: boolean;
  let mcpCount = 0;
  let mcpUnknown = false;
  try {
    serverRunning = await probeServer(port);
  } catch {
    serverRunning = false;
  }
  try {
    const status = getMcpStatus();
    if (!status.monitoringAvailable) {
      mcpUnknown = true;
    } else {
      mcpCount = status.activeProcesses;
    }
  } catch {
    mcpUnknown = true;
  }
  if (serverRunning) {
    const where = TEXT.serverRunning[language](port);
    const terminalHint = TEXT.terminalHint[language](command("start"));
    const windowsHint =
      platform === "win32" ? TEXT.windowsTaskHint[language](WINDOWS_TASK_NAME, command("service:install")) : "";
    const serviceHint = TEXT.serviceHint[language](
      command("service:uninstall"),
      command("service:install"),
      windowsHint,
    );
    let serviceState: string | undefined;
    try {
      serviceState = getServiceStatus().state;
    } catch {
      serviceState = undefined;
    }
    if (serviceState === "running") {
      const restartNote = platform === "win32" ? "" : TEXT.restartNote[language]();
      lines.push(TEXT.runningAsService[language](where, restartNote, serviceHint));
    } else if (serviceState === undefined) {
      lines.push(TEXT.runningUnknown[language](where, terminalHint, serviceHint));
    } else {
      lines.push(TEXT.runningInTerminal[language](where, command("start")));
    }
  }
  if (mcpCount > 0) {
    lines.push(TEXT.mcpConnections[language](mcpCount));
  } else if (mcpUnknown) {
    lines.push(TEXT.mcpUnknown[language]());
  }
  if (!serverRunning && mcpCount === 0) {
    lines.push(TEXT.otherProgram[language]());
  }
  return lines;
}
