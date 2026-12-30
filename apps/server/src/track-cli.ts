import { basename, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { ProjectRecord, ProjectStatus } from "@work-intelligence/core";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { commandName } from "@work-intelligence/shared";
import { describeError } from "@work-intelligence/shared/language-error";
import {
  canonicalizeProjectRoot,
  isPathWithinProject,
  projectAtFolder,
  type WorkIntelligenceStore,
} from "@work-intelligence/storage";
import { cliDashHelp, checkCliArgs, type ParsedCliArgs } from "./cli-args.js";
import { inspectProjectFolder } from "./http.js";
import { resolveServerPort } from "./server-port.js";
import type { TextTable } from "./text-table.js";

export interface TrackCliDependencies {
  withStore: <T>(task: (store: WorkIntelligenceStore) => T) => T;
  /** Directory the user ran the command from (pnpm sets INIT_CWD; a standalone command uses its cwd); relative folders resolve against it. */
  invocationDirectory: string;
  log: (message: string) => void;
  error: (message: string) => void;
  isInteractive?: () => boolean;
  confirm?: (question: string) => Promise<boolean>;
  port?: number;
  standalone?: boolean;
  language: DisplayLanguage;
}

interface TrackOptions {
  folder: string;
  name?: string;
  yes: boolean;
}

type TrackPlan =
  | { kind: "already_tracked"; project: ProjectRecord }
  | { kind: "apply"; name: string; rootPath: string; current?: ProjectRecord; overlaps: ProjectRecord[] };

const USAGE_EXIT_CODE = 2;
const STATUS_LABELS: Record<DisplayLanguage, Record<ProjectStatus, string>> = {
  "zh-TW": { tracked: "記錄中", paused: "已暫停", ignored: "已忽略", unregistered: "未記錄" },
  "en-US": { tracked: "Recording", paused: "Paused", ignored: "Ignored", unregistered: "Not recording" },
};
/** @internal test-only */
export const TEXT = {
  status: {
    "zh-TW": (status: ProjectStatus) => STATUS_LABELS["zh-TW"][status],
    "en-US": (status: ProjectStatus) => STATUS_LABELS["en-US"][status],
  },
  trackedMeaning: {
    "zh-TW": () =>
      "「記錄中」的意思：Agent 可以在這個專案讀取 handoff、Git／worktree 與 source，並保存工作紀錄；其他狀態會安靜略過所有讀取。之後可以在 Web 的「專案」頁暫停或忽略。",
    "en-US": () =>
      'What "Recording" means: Agents can read the handoff, Git / worktree and source in this project, and save work records; any other status quietly skips all reads. You can pause or ignore it later on the Projects page of the web app.',
  },
  usage: {
    "zh-TW": (command: string, dashHelp: string) => `用法：
  ${command} <資料夾> [--name <名稱>] [--yes]

把一個專案加入並設為「記錄中」。會先顯示預覽，確認後才寫入。
  --name <名稱>   專案名稱；預設使用資料夾名稱
  --yes           略過確認直接套用（非互動環境沒有 --yes 時只顯示預覽）
${dashHelp}`,
    "en-US": (command: string, dashHelp: string) => `Usage:
  ${command} <folder> [--name <name>] [--yes]

Add a project and set it to Recording. A preview is shown first; nothing is written until you confirm.
  --name <name>   project name; the folder name by default
  --yes           apply without asking (without --yes, a non-interactive run only shows the preview)
${dashHelp}`,
  },
  nameOnce: {
    "zh-TW": () => "--name 只能指定一次。",
    "en-US": () => "--name can be given only once.",
  },
  nameRequired: {
    "zh-TW": () => "--name 需要專案名稱。",
    "en-US": () => "--name needs a project name.",
  },
  unknownArgument: {
    "zh-TW": (argument: string) => `看不懂的參數：${argument}`,
    "en-US": (argument: string) => `Unknown argument: ${argument}`,
  },
  folderRequired: {
    "zh-TW": () => "請指定要記錄的專案資料夾。",
    "en-US": () => "Give the project folder to record.",
  },
  applying: {
    "zh-TW": () => "即將套用（--yes）：",
    "en-US": () => "About to apply (--yes):",
  },
  preview: {
    "zh-TW": () => "預覽（尚未寫入任何資料）：",
    "en-US": () => "Preview (nothing written yet):",
  },
  projectName: {
    "zh-TW": (name: string) => `  專案名稱：${name}`,
    "en-US": (name: string) => `  Project name: ${name}`,
  },
  projectPath: {
    "zh-TW": (path: string) => `  路徑：${path}`,
    "en-US": (path: string) => `  Path: ${path}`,
  },
  statusChange: {
    "zh-TW": (from: string, to: string) => `  狀態：${from} → ${to}`,
    "en-US": (from: string, to: string) => `  Status: ${from} → ${to}`,
  },
  statusNew: {
    "zh-TW": (to: string) => `  狀態：新增專案 → ${to}`,
    "en-US": (to: string) => `  Status: new project → ${to}`,
  },
  overlap: {
    "zh-TW": (name: string, path: string) =>
      `  警告：與專案「${name}」的根目錄重疊（${path}）；兩個專案都可能讀到重疊的檔案。`,
    "en-US": (name: string, path: string) =>
      `  Warning: the root overlaps project "${name}" (${path}); both projects may read the overlapping files.`,
  },
  folderMissing: {
    "zh-TW": (path: string) => `找不到資料夾或無法讀取：${path}`,
    "en-US": (path: string) => `The folder was not found or cannot be read: ${path}`,
  },
  alreadyTracked: {
    "zh-TW": (name: string) => `「${name}」已在記錄中，資料沒有變更。`,
    "en-US": (name: string) => `"${name}" is already being recorded; no data was changed.`,
  },
  nonInteractive: {
    "zh-TW": () => "非互動環境：只顯示預覽，資料沒有變更。確認無誤後請加上 --yes 重新執行。",
    "en-US": () =>
      "Non-interactive environment: only the preview is shown and no data was changed. Once you have checked it, run again with --yes.",
  },
  confirm: {
    "zh-TW": () => "確認開始記錄這個專案？[y/N] ",
    "en-US": () => "Start recording this project? [y/N] ",
  },
  cancelled: {
    "zh-TW": () => "已取消，資料沒有變更。",
    "en-US": () => "Cancelled; no data was changed.",
  },
  notFoundAfterAdd: {
    "zh-TW": () => "專案加入後找不到記錄，資料沒有完成變更。",
    "en-US": () => "The project record was not found after adding it; the change did not complete.",
  },
  started: {
    "zh-TW": (name: string, path: string) => `已開始記錄「${name}」（${path}）。`,
    "en-US": (name: string, path: string) => `Started recording "${name}" (${path}).`,
  },
  dashboard: {
    "zh-TW": (url: string) => `Dashboard：${url}`,
    "en-US": (url: string) => `Dashboard: ${url}`,
  },
  agentsPickUp: {
    "zh-TW": () => "已連線的 Agent 下次讀取時就會生效，不需要重新連線 MCP；完成工作時請 Agent 保存這次工作。",
    "en-US": () =>
      "Connected Agents pick this up on their next read, with no need to reconnect MCP; when work is done, ask the Agent to save it.",
  },
  errorLine: {
    "zh-TW": (message: string) => `錯誤：${message}`,
    "en-US": (message: string) => `Error: ${message}`,
  },
} satisfies TextTable;

/** @internal test-only */
export function trackUsage(standalone: boolean | undefined, language: DisplayLanguage): string {
  return TEXT.usage[language](commandName("track", standalone), cliDashHelp(language));
}

function readTrackOptions(parsed: ParsedCliArgs, language: DisplayLanguage): TrackOptions | string {
  const names = parsed.values.get("--name") ?? [];
  if (names.length > 1) return TEXT.nameOnce[language]();
  const name = names[0]?.trim();
  if (names.length === 1 && !name) return TEXT.nameRequired[language]();
  if (parsed.positionals.length > 1) return TEXT.unknownArgument[language](String(parsed.positionals[1]));
  const folder = parsed.positionals[0];
  if (!folder?.trim()) return TEXT.folderRequired[language]();
  return { folder, yes: parsed.flags.has("--yes"), ...(name ? { name } : {}) };
}

function planTrack(store: WorkIntelligenceStore, folder: string, options: TrackOptions): TrackPlan {
  const projects = store.listProjects();
  const current = projectAtFolder(projects, folder);
  if (current?.status === "tracked") {
    return { kind: "already_tracked", project: current };
  }
  const rootPath = current?.rootPath ?? folder;
  const overlaps = projects.filter(
    (project) =>
      project.rootPath !== rootPath &&
      (isPathWithinProject(rootPath, project.rootPath) || isPathWithinProject(project.rootPath, rootPath)),
  );
  return {
    kind: "apply",
    name: options.name ?? current?.name ?? (basename(rootPath) || rootPath),
    rootPath,
    overlaps,
    ...(current ? { current } : {}),
  };
}

function printPreview(
  plan: Extract<TrackPlan, { kind: "apply" }>,
  applying: boolean,
  print: (message: string) => void,
  language: DisplayLanguage,
): void {
  print(applying ? TEXT.applying[language]() : TEXT.preview[language]());
  print(TEXT.projectName[language](plan.name));
  print(TEXT.projectPath[language](plan.rootPath));
  const tracked = TEXT.status[language]("tracked");
  print(
    plan.current
      ? TEXT.statusChange[language](TEXT.status[language](plan.current.status), tracked)
      : TEXT.statusNew[language](tracked),
  );
  for (const other of plan.overlaps) print(TEXT.overlap[language](other.name, other.rootPath));
  print(TEXT.trackedMeaning[language]());
}

async function askToConfirm(question: string): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(question);
    return ["y", "yes"].includes(answer.trim().toLowerCase());
  } finally {
    prompt.close();
  }
}

export async function runTrackCommand(args: readonly string[], dependencies: TrackCliDependencies): Promise<number> {
  const { language } = dependencies;
  const check = checkCliArgs(args, { flags: ["--yes"], valued: ["--name"] }, language);
  if (check.kind === "help") {
    dependencies.log(trackUsage(dependencies.standalone, language));
    return 0;
  }
  const parsed = check.kind === "error" ? check.message : readTrackOptions(check, language);
  if (typeof parsed === "string") {
    dependencies.error(`${TEXT.errorLine[language](parsed)}\n\n${trackUsage(dependencies.standalone, language)}`);
    return USAGE_EXIT_CODE;
  }
  try {
    const rootPath = canonicalizeProjectRoot(resolve(dependencies.invocationDirectory, parsed.folder));
    if (inspectProjectFolder(rootPath) !== "found") {
      dependencies.error(TEXT.errorLine[language](TEXT.folderMissing[language](rootPath)));
      return 1;
    }
    const plan = dependencies.withStore((store) => planTrack(store, rootPath, parsed));
    if (plan.kind === "already_tracked") {
      dependencies.log(TEXT.alreadyTracked[language](plan.project.name));
      return 0;
    }
    printPreview(plan, parsed.yes, dependencies.log, language);
    const interactive = dependencies.isInteractive ?? (() => Boolean(process.stdin.isTTY && process.stdout.isTTY));
    if (!parsed.yes) {
      if (!interactive()) {
        dependencies.log(TEXT.nonInteractive[language]());
        return 0;
      }
      const confirm = dependencies.confirm ?? askToConfirm;
      if (!(await confirm(TEXT.confirm[language]()))) {
        dependencies.log(TEXT.cancelled[language]());
        return 0;
      }
    }
    const project = dependencies.withStore((store) => {
      const added = store.addProject(plan.name, plan.rootPath);
      return store.updateProject(added.id, {
        status: "tracked",
        ...(parsed.name ? { name: parsed.name } : {}),
      });
    });
    if (!project) {
      dependencies.error(TEXT.errorLine[language](TEXT.notFoundAfterAdd[language]()));
      return 1;
    }
    const port = dependencies.port ?? resolveServerPort();
    dependencies.log(TEXT.started[language](project.name, project.rootPath));
    dependencies.log(TEXT.dashboard[language](`http://127.0.0.1:${port}`));
    dependencies.log(TEXT.agentsPickUp[language]());
    return 0;
  } catch (error) {
    dependencies.error(TEXT.errorLine[language](describeError(error, language)));
    return 1;
  }
}
