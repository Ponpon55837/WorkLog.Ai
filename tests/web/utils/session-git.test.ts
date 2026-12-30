import { beforeAll, describe, expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import type { SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import SessionRow from "../../../apps/web/src/components/domain/SessionRow.vue";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import {
  projectGitFollowText,
  projectGitSourceText,
  sessionGitSource,
} from "../../../apps/web/src/utils/session-git.js";
import { sessionMarkdown } from "../../../apps/web/src/utils/session-markdown.js";

const cases = [
  { language: "zh-TW", checkout: "main", said: "在主要 checkout 觀察到" },
  { language: "zh-TW", checkout: "linked:feature-x", said: "在 linked worktree「feature-x」觀察到" },
  { language: "zh-TW", checkout: undefined, said: "沒有觀察紀錄，可能是 Agent 回報或較早的資料" },
  { language: "en-US", checkout: "main", said: "Observed in the main checkout" },
  { language: "en-US", checkout: "linked:feature-x", said: "Observed in the linked worktree “feature-x”" },
  {
    language: "en-US",
    checkout: undefined,
    said: "No observation on record; may be reported by the Agent or be older data",
  },
] as const;

function record(overrides: Partial<WorkSessionRecord>): WorkSessionRecord {
  return {
    id: "s1",
    title: "Sample",
    summary: "",
    completedAt: "2031-03-01T00:00:00.000Z",
    updatedAt: "2031-03-01T00:00:00.000Z",
    changedFiles: [],
    ...overrides,
  } as WorkSessionRecord;
}

function markdownGit(session: WorkSessionRecord): string | undefined {
  const detail = { session, project: { name: "Orchard" } } as SessionDetail;
  return sessionMarkdown(detail)
    .split("\n")
    .find((line) => line.startsWith("- Git:"));
}

describe.each(cases)("Session Git source ($language, $checkout)", ({ language, checkout, said }) => {
  beforeAll(async () => {
    await loadCatalog(language);
    locale.value = language;
  });

  it("claims an observation only when a checkout was recorded", () => {
    expect(sessionGitSource({ checkout })).toBe(said);
  });

  it("copies the same claim", () => {
    const session = record({ gitBranch: "feat/a", commitSha: "abcdef1234567890", checkout });

    expect(markdownGit(session)).toBe(`- Git: feat/a @ abcdef1 — ${said}`);
  });

  it("titles the row's branch with the same claim", async () => {
    const session = record({ gitBranch: "feat/a", checkout });
    const html = await renderToString(createSSRApp({ render: () => h(SessionRow, { session }) }));

    expect(html).toMatch(new RegExp(`title="${said}"[^>]*>feat/a</span>`));
  });
});

describe("Session Git line without a commit or branch", () => {
  beforeAll(async () => {
    await loadCatalog("zh-TW");
    locale.value = "zh-TW";
  });

  it("says where an empty repository was seen, and nothing when nothing was recorded", () => {
    expect(markdownGit(record({ checkout: "main" }))).toBe("- Git: 在主要 checkout 觀察到");
    expect(markdownGit(record({}))).toBeUndefined();
  });
});

const states = [
  { state: "own", zh: "專案資料夾本身是 Git checkout", en: "The project folder is a Git checkout itself" },
  { state: "granted", zh: "讀取包含專案的 Git checkout", en: "Reading the Git checkout that contains the project" },
  {
    state: "invalid",
    zh: "待處理：指定的 Git checkout 目前無法使用",
    en: "Needs attention: the chosen Git checkout cannot be used right now",
  },
  {
    state: "none",
    zh: "沒有可讀取的 Git，工作仍會存，但沒有分支與提交",
    en: "No Git to read: work is still stored, without branches and commits",
  },
  { state: undefined, zh: "專案沒有追蹤，資料夾沒有讀取", en: "Not recording, so the folder is not read" },
] as const;

describe.each(["zh-TW", "en-US"] as const)("project Git source wording (%s)", (language) => {
  beforeAll(async () => {
    await loadCatalog(language);
    locale.value = language;
  });

  it.each(states)("says what state $state means", ({ state, zh, en }) => {
    expect(projectGitSourceText({ state })).toBe(language === "zh-TW" ? zh : en);
  });

  it.each([
    { followWorktrees: true, zh: "跟隨其他 worktree", en: "Following other worktrees" },
    { followWorktrees: false, zh: "沒有跟隨其他 worktree", en: "Not following other worktrees" },
  ])("says whether worktrees are followed: $followWorktrees", ({ followWorktrees, zh, en }) => {
    expect(projectGitFollowText({ followWorktrees })).toBe(language === "zh-TW" ? zh : en);
  });
});
