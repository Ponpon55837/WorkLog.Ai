import type { SystemAgentConnections } from "@work-intelligence/core";
import { commandName } from "@work-intelligence/shared";
import { repositoryRoot as defaultRepositoryRoot } from "./config.js";
import { inspectAgentConnections } from "./doctor-core.js";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import type { TextTable } from "./text-table.js";

/** @internal test-only */
export const TEXT = {
  sync: {
    "zh-TW": (bootstrap: string, setup: string) => `${bootstrap}（或 ${setup}）同步`,
    "en-US": (bootstrap: string, setup: string) => `${bootstrap} (or ${setup}) to sync`,
  },
  staleSkill: {
    "zh-TW": (sync: string) => `Agent skill 已過期：執行 ${sync}。`,
    "en-US": (sync: string) => `The Agent skill is out of date: run ${sync}.`,
  },
  staleHook: {
    "zh-TW": (sync: string) => `Codex 保存提醒 hook 使用舊設定：執行 ${sync}。`,
    "en-US": (sync: string) => `The Codex save-reminder hook uses old settings: run ${sync}.`,
  },
} satisfies TextTable;

export interface StartupCheckOptions {
  repositoryRoot?: string;
  standalone?: boolean;
  language: DisplayLanguage;
  inspectConnections?: () => SystemAgentConnections;
}

export function collectStartupHints(options: StartupCheckOptions): string[] {
  const { language } = options;
  try {
    const inspect =
      options.inspectConnections ??
      (() => inspectAgentConnections({ repositoryRoot: options.repositoryRoot ?? defaultRepositoryRoot }));
    const { codex, claudeCode } = inspect();
    const sync = TEXT.sync[language](
      commandName("bootstrap", options.standalone),
      commandName("setup:agents", options.standalone),
    );
    const hints: string[] = [];
    if ([codex.canonicalSkill, codex.legacySkill, claudeCode.skill].includes("stale")) {
      hints.push(TEXT.staleSkill[language](sync));
    }
    if (codex.hook === "stale") {
      hints.push(TEXT.staleHook[language](sync));
    }
    return hints;
  } catch {
    return [];
  }
}
