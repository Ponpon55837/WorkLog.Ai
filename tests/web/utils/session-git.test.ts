import { beforeAll, describe, expect, it } from "vitest";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import type { SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import SessionRow from "../../../apps/web/src/components/domain/SessionRow.vue";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { sessionGitSource } from "../../../apps/web/src/utils/session-git.js";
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
