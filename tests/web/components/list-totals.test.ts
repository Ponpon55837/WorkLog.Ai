import { createSSRApp, h, reactive, ref, type Component, type Ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HotspotsBoard from "../../../apps/web/src/components/domain/HotspotsBoard.vue";
import KnowledgePageHistory from "../../../apps/web/src/components/domain/KnowledgePageHistory.vue";
import KnowledgeRecordHistory from "../../../apps/web/src/components/domain/KnowledgeRecordHistory.vue";
import MetadataBackfillSection from "../../../apps/web/src/components/domain/MetadataBackfillSection.vue";
import SessionPanelLinks from "../../../apps/web/src/components/domain/SessionPanelLinks.vue";
import UsageBreakdowns from "../../../apps/web/src/components/domain/UsageBreakdowns.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { formatCount } from "../../../apps/web/src/utils/format.js";

/** What each store holds in the test at hand; a store hands out these refs. */
const held = vi.hoisted(() => ({ stores: {} as Record<string, Record<string, unknown>> }));
const AT = "2031-03-01T00:00:00.000Z";

vi.mock("../../../apps/web/src/stores/graph", () => ({ useGraphStore: () => held.stores.graph }));
vi.mock("../../../apps/web/src/stores/hotspots", () => ({ useHotspotsStore: () => held.stores.hotspots }));
vi.mock("../../../apps/web/src/stores/hotspot-sessions", () => ({ useHotspotSessionsStore: () => ({}) }));
vi.mock("../../../apps/web/src/stores/usage", () => ({ useUsageStore: () => held.stores.usage }));
vi.mock("../../../apps/web/src/stores/knowledge", () => ({ useKnowledgeStore: () => held.stores.knowledge }));
vi.mock("../../../apps/web/src/stores/knowledge-pages", () => ({ useKnowledgePagesStore: () => held.stores.pages }));
vi.mock("../../../apps/web/src/stores/sessions", () => ({ useSessionsStore: () => held.stores.sessions }));
vi.mock("../../../apps/web/src/stores/metadata-backfill", async (original) => ({
  ...(await original<object>()),
  useMetadataBackfillStore: () => held.stores.backfill,
}));
vi.mock("../../../apps/web/src/composables/useReaderBoard", () => ({
  useReaderBoard: () => ({ reading: false, back: vi.fn(), toTop: vi.fn(), enter: vi.fn(), openSession: vi.fn() }),
}));
vi.mock("../../../apps/web/src/composables/useKnowledge", () => ({
  useKnowledgeActions: () => ({ knowledgeAuditFields: () => "" }),
}));
vi.mock("../../../apps/web/src/composables/useActiveRequestWatch", () => ({ useActiveRequestWatch: vi.fn() }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../../apps/web/src/components/domain/GraphListHead.vue", () => ({
  default: (_props: object, { slots }: { slots: { default?: () => unknown } }) => slots.default?.(),
}));
vi.mock("../../../apps/web/src/components/domain/HotspotSessionsPanel.vue", () => ({
  default: { render: () => null },
}));
vi.mock("../../../apps/web/src/components/domain/HotspotDetail.vue", () => ({ default: { render: () => null } }));
vi.mock("../../../apps/web/src/components/domain/HotspotRecent.vue", () => ({ default: { render: () => null } }));
vi.mock("../../../apps/web/src/components/domain/ProjectFilterSelect.vue", () => ({ default: { render: () => null } }));
vi.mock("../../../apps/web/src/components/domain/RelatedWorkBox.vue", () => ({ default: { render: () => null } }));

function store(values: Record<string, unknown>): Record<string, unknown> {
  return reactive(
    Object.fromEntries(
      Object.entries(values).map(([key, value]): [string, Ref | unknown] => [
        key,
        typeof value === "function" ? value : ref(value),
      ]),
    ),
  );
}

async function render(component: Component, props: Record<string, unknown> = {}): Promise<string> {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: {} }] });
  const app = createSSRApp({ render: () => h(component, props) });
  app.config.warnHandler = () => undefined;
  return renderToString(app.use(router));
}

const some = <Row>(length: number, row: (at: number) => Row): Row[] => Array.from({ length }, (_, at) => row(at));
const tokens = { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 };

/** The number beside the heading named `title`; none when the heading has none. */
function headingCount(html: string, title: string): string | undefined {
  const text = html.replace(/<!--.*?-->/g, "").replace(/<[^>]*>/g, "\n");
  return new RegExp(`${title.replace(/[()]/g, "\\$&")}\\s*\\n\\s*([\\d,]+)\\s*\\n`).exec(text)?.[1];
}

function usage(sessions: object, otherTools: object): void {
  held.stores.usage = store({ scanResult: { models: [], operations: [], sessions, otherTools } });
}

interface Place {
  title: () => string;
  note: (shown: string, count: string) => string;
  /** The section is not there when it has nothing to list. */
  hiddenWhenEmpty?: true;
  show: (listed: number, total: number | undefined) => Promise<string>;
}

const PLACES: Record<string, Place> = {
  hotspots: {
    title: () => t("graph.mostChanged"),
    note: (shown, count) => t("graph.hotspotsListed", { shown, count }),
    show(listed, total) {
      held.stores.graph = store({ graphProjectId: "" });
      held.stores.hotspots = store({
        groupBy: "file",
        period: "30",
        searchText: "",
        search: "",
        hotspots: some(listed, (at) => ({ projectId: "p", path: `src/${at}.ts`, sessionCount: 1, recentSessions: [] })),
        hotspotsTotal: total,
        hotspotsPeriod: undefined,
        hotspotsPending: undefined,
        hotspotsLoaded: true,
        hotspotsLoading: false,
        hotspotsError: "",
        setSearch: vi.fn(),
        setActive: vi.fn(),
      });
      return render(HotspotsBoard, { tab: "hotspots" });
    },
  },
  "usage by conversation": {
    title: () => t("usage.sessionsTitle"),
    note: (shown, count) => t("usage.sessionsListed", { shown, count }),
    show(listed, total) {
      const items = some(listed, (at) => ({ id: `s${at}`, primary: 1, tokens, turns: 1, toolCalls: 1 }));
      usage({ total, items }, { total: 0, items: [] });
      return render(UsageBreakdowns);
    },
  },
  "usage of other tools": {
    title: () => t("usage.otherTools"),
    note: (shown, count) => t("usage.otherToolsListed", { shown, count }),
    show(listed, total) {
      usage({ total: 0, items: [] }, { total, items: some(listed, (at) => ({ name: `tool-${at}`, calls: 1 })) });
      return render(UsageBreakdowns);
    },
  },
  "work without metadata": {
    title: () => t("projects.sessionsThatNeedBackfill"),
    note: (shown, count) => t("projects.backfillListed", { shown, count }),
    show(listed, total) {
      const items = some(listed, (at) => ({ sessionId: `s${at}`, title: "Work", completedAt: AT, gaps: [] }));
      held.stores.backfill = store({
        projectId: "",
        requestId: "",
        metadataBackfillPreview: { items, totals: { needsBackfill: total } },
        metadataBackfillLoading: false,
        metadataBackfillError: "",
        metadataBackfillRequest: undefined,
        metadataBackfillRequestIsActive: false,
        metadataBackfillRequestLoading: false,
        metadataBackfillRequestCreating: false,
        metadataBackfillRequestError: "",
      });
      return render(MetadataBackfillSection);
    },
  },
  "linked work": {
    title: () => t("session.linkedSessions"),
    note: (shown, count) => t("attention.shownOf", { shown, count }),
    show(listed, total) {
      const links = some(listed, (at) => ({
        sessionId: `s${at}`,
        title: "Work",
        relation: "related",
        completedAt: AT,
      }));
      held.stores.sessions = store({
        selectedLinks: links,
        linksTotal: total,
        linksHaveMore: total === undefined || listed < total,
        linksCheckedNothing: false,
        linksLoading: false,
        linksError: "",
      });
      const session = { id: "s", voided: true };
      return render(SessionPanelLinks, { detail: { session, project: { status: "tracked" } } });
    },
  },
  "changes of a Knowledge record": {
    title: () => t("knowledge.changeHistory"),
    note: (shown, count) => t("attention.shownOf", { shown, count }),
    show(listed, total) {
      const changes = some(listed, (at) => ({
        id: `c${at}`,
        action: "updated",
        occurredAt: AT,
        after: { title: "R" },
      }));
      held.stores.sessions = store({});
      held.stores.knowledge = store({
        openedKnowledge: { id: "k" },
        knowledgeHistory: changes,
        knowledgeFeedback: [],
        knowledgeHistoryLoading: false,
        knowledgeHistoryError: "",
        knowledgeHistoryTotal: total,
        knowledgeHistoryHasMore: total === undefined || listed < total,
        knowledgeFeedbackHasMore: false,
        knowledgeFeedbackTotal: 0,
        knowledgeHistoryPageLoading: false,
        knowledgeHistoryPageError: "",
      });
      return render(KnowledgeRecordHistory, { knowledgeId: "k" });
    },
  },
  "reports on a Knowledge record": {
    title: () => t("knowledge.confirmationsAndContradictions"),
    hiddenWhenEmpty: true,
    note: (shown, count) => t("attention.shownOf", { shown, count }),
    show(listed, total) {
      held.stores.sessions = store({});
      held.stores.knowledge = store({
        openedKnowledge: { id: "k" },
        knowledgeHistory: [],
        knowledgeFeedback: some(listed, (at) => ({ id: `f${at}`, kind: "manual_confirm", occurredAt: AT })),
        knowledgeHistoryLoading: false,
        knowledgeHistoryError: "",
        knowledgeHistoryTotal: 0,
        knowledgeHistoryHasMore: false,
        knowledgeFeedbackHasMore: total === undefined || listed < total,
        knowledgeFeedbackTotal: total,
        knowledgeHistoryPageLoading: false,
        knowledgeHistoryPageError: "",
      });
      return render(KnowledgeRecordHistory, { knowledgeId: "k" });
    },
  },
  "versions of a Knowledge page": {
    title: () => t("knowledge.versionHistory"),
    note: (shown, count) => t("attention.shownOf", { shown, count }),
    show(listed, total) {
      held.stores.pages = store({
        openPage: { version: listed },
        versions: some(listed, (at) => ({ id: `v${at}`, version: at + 1, createdAt: AT, author: "agent" })),
        versionsLoading: false,
        versionsError: "",
        versionsTotal: total,
        shownVersionId: "",
        hasOlderVersions: total === undefined || listed < total,
        olderVersionsLoading: false,
        olderVersionsError: "",
      });
      return render(KnowledgePageHistory);
    },
  },
};

/** The changes of one record as the page shows them. */
async function changeTexts(...changes: object[]): Promise<string> {
  await PLACES["changes of a Knowledge record"]!.show(0, changes.length);
  const items = changes.map((change, at) => ({ id: `c${at}`, action: "updated", occurredAt: AT, ...change }));
  Object.assign(held.stores.knowledge!, { knowledgeHistory: items });
  return render(KnowledgeRecordHistory, { knowledgeId: "k" });
}

describe.each(["zh-TW", "en-US"] as const)("the number of a list in %s", (language) => {
  beforeAll(() => loadCatalog(language));
  beforeEach(() => {
    locale.value = language;
    held.stores = {};
  });

  it.each(Object.entries(PLACES))("%s", async (_name, { title, note, hiddenWhenEmpty, show }) => {
    for (const [listed, total] of [
      [0, 0],
      [20, 20],
      [20, 21],
      [20, 1234],
    ] as const) {
      const html = await show(listed, total);
      expect(headingCount(html, title())).toBe(hiddenWhenEmpty && total === 0 ? undefined : String(total));
      const sentence = note(formatCount(listed), formatCount(total));
      if (listed < total) expect(html).toContain(sentence);
      else expect(html).not.toContain(sentence);
    }
    const unknown = await show(20, undefined);
    expect(headingCount(unknown, title())).toBeUndefined();
  });

  it("a request takes 500 of the work without metadata, and says how many it leaves", async () => {
    const limit = (rest: string) => t("projects.backfillRequestLimit", { limit: "500", rest }).trim();
    expect(await PLACES["work without metadata"]!.show(50, 500)).not.toContain(limit("0"));
    expect(await PLACES["work without metadata"]!.show(50, 501)).toContain(limit("1"));
    expect(await PLACES["work without metadata"]!.show(50, 812)).toContain(limit("312"));
  });

  it("a change of a Knowledge record that cannot be read keeps its row and says so", async () => {
    const readable = { before: { title: "Old" }, after: { title: "New" } };
    const [whole, lost, half, first] = [
      await changeTexts(readable),
      await changeTexts(readable, { unreadable: true }),
      await changeTexts({ after: { title: "New" } }),
      await changeTexts({ action: "created", after: { title: "New" } }),
    ];
    const [unreadable, beforeUnreadable] = [t("knowledge.changeUnreadable"), t("knowledge.beforeUnreadable")];
    expect([whole, lost, half, first].map((text) => text.includes(unreadable))).toEqual([false, true, false, false]);
    expect([whole, lost, half, first].map((text) => text.includes(beforeUnreadable))).toEqual([
      false,
      false,
      true,
      false,
    ]);
    expect(headingCount(lost, t("knowledge.changeHistory"))).toBe("2");
    expect(half).not.toContain(t("knowledge.initialContent"));
  });
});
