import { dirname, resolve } from "node:path";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import type { ProjectRecord } from "@work-intelligence/core";
import { commandName } from "@work-intelligence/shared";
import {
  UsageScanAbortedError,
  UsageScanTimeoutError,
  formatForAgent,
  formatTable,
  type UsageProjectInput,
} from "@work-intelligence/shared/agent-usage";
import { isPathWithinProject, projectAtFolder, type WorkIntelligenceStore } from "@work-intelligence/storage";
import { cliDashHelp, checkCliArgs, type ParsedCliArgs } from "./cli-args.js";
import { buildUsageResponse } from "./usage-response.js";
import { runUsageScan, USAGE_SCAN_TIMEOUT_MS, type UsageScanContext } from "./usage-scan.js";
import type { TextTable } from "./text-table.js";

interface UsageCliDependencies {
  withStore: <T>(task: (store: WorkIntelligenceStore) => T) => T;
  invocationDirectory: string;
  log: (message: string) => void;
  error: (message: string) => void;
  context: UsageScanContext;
  standalone?: boolean;
  language: DisplayLanguage;
}

interface UsageOptions {
  projects: string[];
  all: boolean;
  json: boolean;
  forAgent: boolean;
  since?: string;
  until?: string;
}

const USAGE_EXIT_CODE = 2;

/** @internal test-only */
export const TEXT = {
  usage: {
    "zh-TW": (command: string, dashHelp: string) => `用法：
  ${command} [--project <名稱或根目錄>]... [--all] [--since <ISO>] [--until <ISO>] [--json] [--for-agent]

統計本機 Claude Code／Codex 紀錄的 Agent 用量（只有次數、token 與工具名稱，不含訊息內容或路徑）。
  --project <名稱或根目錄>   只統計這個記錄中的專案（可重複）；預設為目前資料夾所在的專案，找不到則為全部
  --all                      統計全部記錄中的專案
  --since <ISO> / --until <ISO>   時間範圍
  --json                     輸出彙總 JSON（與 Dashboard 相同的欄位）
  --for-agent                輸出可貼給 Agent 的純文字報告
${dashHelp}`,
    "en-US": (command: string, dashHelp: string) => `Usage:
  ${command} [--project <name or root>]... [--all] [--since <ISO>] [--until <ISO>] [--json] [--for-agent]

Count the Agent usage recorded by local Claude Code / Codex logs (only counts, tokens and tool names; no message content or paths).
  --project <name or root>   count only this tracked project (repeatable); by default the project of the current folder, or all when there is none
  --all                      count all tracked projects
  --since <ISO> / --until <ISO>   time range
  --json                     print the totals as JSON (the same fields as the Dashboard)
  --for-agent                print a plain-text report you can paste to an Agent
${dashHelp}`,
  },
  unknownArgument: {
    "zh-TW": (argument: string) => `看不懂的參數：${argument}`,
    "en-US": (argument: string) => `Unknown argument: ${argument}`,
  },
  rangeOnce: {
    "zh-TW": () => "--since 與 --until 只能各指定一次。",
    "en-US": () => "--since and --until can each be given only once.",
  },
  invalidTime: {
    "zh-TW": (value: string) => `時間格式不正確：${value}`,
    "en-US": (value: string) => `Invalid time format: ${value}`,
  },
  oneFormat: {
    "zh-TW": () => "--json 與 --for-agent 只能擇一。",
    "en-US": () => "Use only one of --json and --for-agent.",
  },
  projectNotFound: {
    "zh-TW": (value: string) => `找不到記錄中的專案：${value}`,
    "en-US": (value: string) => `No tracked project found: ${value}`,
  },
  noProjects: {
    "zh-TW": () => "沒有記錄中的專案可以統計。",
    "en-US": () => "There is no tracked project to count.",
  },
  timedOut: { "zh-TW": () => "逾時", "en-US": () => "timed out" },
  aborted: { "zh-TW": () => "已取消", "en-US": () => "cancelled" },
  readFailed: { "zh-TW": () => "讀取失敗", "en-US": () => "read failed" },
  scanFailed: {
    "zh-TW": (reason: string) => `無法統計 Agent 用量（${reason}）。`,
    "en-US": (reason: string) => `Could not count Agent usage (${reason}).`,
  },
  errorLine: {
    "zh-TW": (message: string) => `錯誤：${message}`,
    "en-US": (message: string) => `Error: ${message}`,
  },
} satisfies TextTable;

/** @internal test-only */
export function usageHelp(standalone: boolean | undefined, language: DisplayLanguage): string {
  return TEXT.usage[language](commandName("usage:report", standalone), cliDashHelp(language));
}

function toInput(project: ProjectRecord): UsageProjectInput {
  return { id: project.id, name: project.name, root: project.rootPath };
}

function readOptions(parsed: ParsedCliArgs, language: DisplayLanguage): UsageOptions | string {
  if (parsed.positionals.length > 0) return TEXT.unknownArgument[language](String(parsed.positionals[0]));
  const since = parsed.values.get("--since") ?? [];
  const until = parsed.values.get("--until") ?? [];
  if (since.length > 1 || until.length > 1) return TEXT.rangeOnce[language]();
  for (const value of [...since, ...until]) {
    if (!Number.isFinite(Date.parse(value))) return TEXT.invalidTime[language](value);
  }
  if (parsed.flags.has("--json") && parsed.flags.has("--for-agent")) return TEXT.oneFormat[language]();
  return {
    projects: [...(parsed.values.get("--project") ?? [])],
    all: parsed.flags.has("--all"),
    json: parsed.flags.has("--json"),
    forAgent: parsed.flags.has("--for-agent"),
    ...(since[0] ? { since: since[0] } : {}),
    ...(until[0] ? { until: until[0] } : {}),
  };
}

/** The project of the nearest folder around `directory` that is registered by another name. */
function projectAround(tracked: ProjectRecord[], directory: string): ProjectRecord | undefined {
  const found = projectAtFolder(tracked, directory);
  const parent = dirname(directory);
  return found || parent === directory ? found : projectAround(tracked, parent);
}

function selectProjects(
  tracked: ProjectRecord[],
  options: UsageOptions,
  directory: string,
  language: DisplayLanguage,
): ProjectRecord[] | string {
  if (options.all) return tracked;
  if (options.projects.length > 0) {
    const selected: ProjectRecord[] = [];
    for (const value of options.projects) {
      const atFolder = projectAtFolder(tracked, resolve(directory, value));
      const match = tracked.find((project) => project.name === value || project.id === value || project === atFolder);
      if (!match) return TEXT.projectNotFound[language](value);
      if (!selected.includes(match)) selected.push(match);
    }
    return selected;
  }
  const containing = tracked.filter((project) => isPathWithinProject(directory, project.rootPath));
  if (containing.length === 0) {
    const around = projectAround(tracked, resolve(directory));
    return around ? [around] : tracked;
  }
  return [containing.reduce((best, project) => (project.rootPath.length > best.rootPath.length ? project : best))];
}

export async function runUsageCommand(args: readonly string[], dependencies: UsageCliDependencies): Promise<number> {
  const { language } = dependencies;
  const check = checkCliArgs(
    args,
    { flags: ["--all", "--json", "--for-agent"], valued: ["--project", "--since", "--until"] },
    language,
  );
  if (check.kind === "help") {
    dependencies.log(usageHelp(dependencies.standalone, language));
    return 0;
  }
  const options = check.kind === "error" ? check.message : readOptions(check, language);
  if (typeof options === "string") {
    dependencies.error(`${TEXT.errorLine[language](options)}\n\n${usageHelp(dependencies.standalone, language)}`);
    return USAGE_EXIT_CODE;
  }
  try {
    const tracked = dependencies.withStore((store) =>
      store.listProjects().filter((project) => project.status === "tracked"),
    );
    const projects = selectProjects(tracked, options, dependencies.invocationDirectory, language);
    if (typeof projects === "string") {
      dependencies.error(TEXT.errorLine[language](projects));
      return 1;
    }
    if (projects.length === 0) {
      dependencies.error(TEXT.errorLine[language](TEXT.noProjects[language]()));
      return 1;
    }
    const started = Date.now();
    const outcome = await runUsageScan(
      {
        projects: projects.map(toInput),
        allProjects: tracked.map(toInput),
        manualFolders: [],
        ...(options.since ? { since: options.since } : {}),
        ...(options.until ? { until: options.until } : {}),
      },
      dependencies.context,
      { deadlineMs: started + USAGE_SCAN_TIMEOUT_MS },
    );
    // The JSON and the Agent report name English `en`.
    const locale = language === "en-US" ? "en" : "zh-TW";
    const range = { since: options.since ?? null, until: options.until ?? null };
    const names = projects.map((project) => project.name);
    const namesById = Object.fromEntries(tracked.map((project) => [project.id, project.name]));
    if (options.json) {
      dependencies.log(
        JSON.stringify(
          buildUsageResponse(outcome.report, {
            problems: outcome.problems,
            unattributedFiles: outcome.unattributedFiles,
            projectNames: names,
            projectNamesById: namesById,
            range,
            durationMs: Date.now() - started,
            locale,
          }),
          null,
          2,
        ),
      );
    } else if (options.forAgent) {
      dependencies.log(
        formatForAgent(outcome.report, {
          projectNames: names,
          projectNamesById: namesById,
          ...(options.since ? { since: options.since } : {}),
          ...(options.until ? { until: options.until } : {}),
          locale,
          unattributedFiles: outcome.unattributedFiles,
        }),
      );
    } else {
      dependencies.log(formatTable(outcome.report, { unattributedFiles: outcome.unattributedFiles }));
    }
    return 0;
  } catch (error) {
    // Only the kind of failure is printed: file-system error messages embed paths.
    const cause =
      error instanceof UsageScanTimeoutError
        ? "timedOut"
        : error instanceof UsageScanAbortedError
          ? "aborted"
          : "readFailed";
    dependencies.error(TEXT.errorLine[language](TEXT.scanFailed[language](TEXT[cause][language]())));
    return 1;
  }
}
