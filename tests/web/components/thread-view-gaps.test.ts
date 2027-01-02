import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ThreadOwedThing, ThreadRow } from "../../../packages/core/src/index.js";
import ThreadView from "../../../apps/web/src/components/domain/ThreadView.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const member = {
  kind: "session",
  sessionId: "s1",
  title: "Latest work",
  completedAt: "2026-11-01T10:00:00Z",
  projectId: "p1",
  projectName: "Orchard",
  verificationStatus: "partial",
  layer: 0,
  openItemCount: 0,
  pendingDecisionCount: 0,
  rejectedDecisionCount: 0,
  continuedByCount: 0,
  knowledgeCount: 0,
  workspace: { kind: "main" },
  alsoContinues: [],
} as const satisfies ThreadRow;

const gaps = (count: number): ThreadOwedThing[] =>
  Array.from({ length: count }, (_, index) => ({
    sessionId: "s1",
    title: "Latest work",
    completedAt: member.completedAt,
    kind: "gap",
    text: `Gap ${index}`,
  }));

async function line(row: ThreadRow, owed: ThreadOwedThing[]): Promise<string> {
  await loadCatalog(locale.value);
  const props = {
    rows: [row],
    folds: new Map(),
    owed,
    noted: new Map(),
    latestId: "s1",
    selectedId: "",
  };
  return renderToString(createSSRApp({ render: () => h(ThreadView, props) }));
}

describe("what a thread row says is still not verified", () => {
  it("names each gap under that label", async () => {
    const html = await line(member, gaps(2));
    const label = t("threads.notVerified");
    const note = (gap: string): string => `<dt[^>]*>${label}</dt><dd[^>]*>${gap}</dd>`;
    expect(html).toMatch(new RegExp(`${note("Gap 0")}(<!--[^>]*-->)*${note("Gap 1")}`));
  });

  it("says how many there are when the loaded part of the owed list does not hold all of them", async () => {
    const html = await line({ ...member, gapCount: 25 }, gaps(20));
    expect(html).toContain(t("threads.things", { count: 25 }));
    expect(html).not.toContain("Gap 0");
  });
});

it("a folded stretch says how many of its Sessions have a verification nobody can read", async () => {
  const fold = {
    kind: "fold",
    afterSessionId: "a",
    beforeSessionId: "b",
    count: 4,
    owedCount: 2,
    setbackCount: 0,
  } as const;
  const rest = { lastAt: member.completedAt, allSmooth: false };
  const said = t("threads.unreadable", { count: 2 });
  expect(await line({ ...fold, ...rest, unreadableSessions: 2 }, [])).toContain(said);
  expect(await line({ ...fold, ...rest }, [])).not.toContain(said);
});
