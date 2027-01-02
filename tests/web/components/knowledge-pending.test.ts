import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentReviewedKnowledge,
  KnowledgeCandidate,
  KnowledgeRecord,
  ProjectRecord,
  SessionDecisionRecord,
  WaitingList,
} from "@work-intelligence/core";
import KnowledgePending from "../../../apps/web/src/components/domain/KnowledgePending.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { formatDate } from "../../../apps/web/src/utils/format.js";

const decisions = ref<SessionDecisionRecord[]>([]);
const decisionsTotal = ref<number>();
const decisionsLoaded = ref(true);
const candidates = ref<KnowledgeCandidate[]>([]);
const candidatesHasMore = ref(false);
const candidatesTotal = ref<number>();
const reviewedKnowledge = ref<AgentReviewedKnowledge[]>([]);
const staleKnowledge = ref<KnowledgeRecord[]>([]);
const staleKnowledgeTotal = ref(0);
const reviewedKnowledgeLoaded = ref(true);
const reviewedKnowledgeError = ref("");
const filter = ref("pending");
const tabLists = ref<Record<"decisions" | "candidates" | "stale", WaitingList>>();
const tabListed = ref<number>();
const overturn = vi.fn();
/** SSR cannot click, so the button stub hands each listener to the test under its label. */
const clicks = vi.hoisted(() => new Map<string, () => void>());

vi.mock("../../../apps/web/src/stores/projects", () => ({
  useProjectsStore: () => ({ displayName: (_id: string, name: string) => name }),
}));
vi.mock("vue-router", async () => {
  const { defineComponent: component, h: render } = await import("vue");
  return {
    RouterLink: component({
      props: { to: { type: Object, required: true } },
      setup:
        (props, { slots }) =>
        () =>
          render("a", { "data-query": JSON.stringify(props.to.query) }, slots.default?.()),
    }),
  };
});
vi.mock("../../../apps/web/src/stores/session-decisions", () => ({
  useSessionDecisionsStore: () => reactive({ decisions, decisionsTotal, decisionsLoaded, decisionsError: ref("") }),
}));
vi.mock("../../../apps/web/src/stores/knowledge", () => ({
  useKnowledgeStore: () =>
    reactive({
      candidates,
      candidatesLoaded: ref(true),
      candidatesError: ref(""),
      candidatesHasMore,
      candidatesTotal,
      candidatesLoadingMore: ref(false),
      candidatesMoreError: ref(""),
      candidatesCheckedNothing: ref(false),
      candidateBacklog: ref([]),
      staleKnowledge,
      staleKnowledgeTotal,
      staleKnowledgeSettled: ref(true),
      staleKnowledgeError: ref(""),
      conventionCounts: ref({}),
      setStaleKnowledgeActive: vi.fn(),
      setConventionsActive: vi.fn(),
      closeKnowledgeHistory: vi.fn(),
      loadKnowledgeHistory: vi.fn(),
    }),
}));
vi.mock("../../../apps/web/src/stores/agent-review", () => ({
  useAgentReviewStore: () =>
    reactive({
      filter,
      openRequests: ref([]),
      reviewedCandidates: ref([]),
      reviewedCandidatesLoaded: ref(true),
      reviewedCandidatesError: ref(""),
      reviewedCandidatesHasMore: ref(false),
      reviewedCandidatesLoadingMore: ref(false),
      reviewedCandidatesMoreError: ref(""),
      reviewedCandidatesCheckedNothing: ref(false),
      reviewedKnowledge,
      reviewedKnowledgeLoaded,
      reviewedKnowledgeError,
      reviewedKnowledgeHasMore: ref(false),
      reviewedKnowledgeLoadingMore: ref(false),
      reviewedKnowledgeMoreError: ref(""),
      reviewedKnowledgeCheckedNothing: ref(false),
      reviewedKnowledgeTotal: ref(undefined),
      reviewedCandidateTotal: ref(undefined),
    }),
}));
vi.mock("../../../apps/web/src/stores/work-knowledge-pending", () => ({
  useWorkKnowledgePendingStore: () => reactive({ tabLists, tabListed }),
}));
vi.mock("../../../apps/web/src/stores/attention", () => ({ useAttentionStore: () => ({ snoozeSource: vi.fn() }) }));
vi.mock("../../../apps/web/src/stores/sessions", () => ({ useSessionsStore: () => ({ openSessionDetail: vi.fn() }) }));
vi.mock("../../../apps/web/src/composables/useMediaQuery", () => ({ useMediaQuery: () => ref(true) }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../../apps/web/src/composables/useDecisionReview", () => ({
  useDecisionReview: () => ({ isReviewing: () => false, review: vi.fn(), reviewMany: vi.fn() }),
}));
vi.mock("../../../apps/web/src/composables/useKnowledge", () => ({
  useKnowledgeActions: () => ({ openAgentDecisionEditor: vi.fn() }),
}));
vi.mock("../../../apps/web/src/composables/useKnowledgeRecordAction", () => ({
  useKnowledgeRecordAction: () => vi.fn(),
}));
vi.mock("../../../apps/web/src/composables/useKnowledgeCandidates", () => ({
  useKnowledgeCandidates: () => ({
    openCandidateRequests: ref([]),
    candidatesError: ref(""),
    refreshCandidates: vi.fn(),
    wasStoppedByUser: vi.fn(() => false),
    isDeciding: () => false,
    acceptCandidate: vi.fn(),
    rejectCandidate: vi.fn(),
    openCandidateEditor: vi.fn(),
  }),
}));
vi.mock("../../../apps/web/src/composables/useActiveRequestWatch", () => ({ useActiveRequestWatch: vi.fn() }));
vi.mock("../../../apps/web/src/composables/useAgentReviewActions", () => ({
  useAgentReviewActions: () => ({ overturn }),
}));
vi.mock("../../../apps/web/src/components/ui/UiButton.vue", async () => {
  const { defineComponent: component, h: render } = await import("vue");
  return {
    default: component({
      inheritAttrs: false,
      props: { variant: { type: String, default: "default" } },
      setup(props, { attrs, slots }) {
        return () => {
          const children = slots.default?.() ?? [];
          const label = children.map((node) => String(node.children)).join("");
          if (attrs.onClick) clicks.set(label, attrs.onClick as () => void);
          return render("button", { ...attrs, onClick: undefined, "data-variant": props.variant }, label);
        };
      },
    }),
  };
});

vi.mock("../../../apps/web/src/components/domain/AgentReviewRequestBox.vue", () => ({
  default: { render: () => null },
}));

// The read of the source Session needs the query cache; these tests are about the record itself.
vi.mock("../../../apps/web/src/composables/useSessionBrief", async () => {
  const { ref } = await import("vue");
  return { useSessionBrief: () => ({ session: ref(undefined), failed: ref(false) }) };
});

const project = { id: "project-1", name: "Orchard", rootPath: "/work/orchard" } as ProjectRecord;

function decision(id: string, text: string, extra: Partial<SessionDecisionRecord> = {}): SessionDecisionRecord {
  return {
    id,
    sessionId: "session-1",
    projectId: "project-1",
    position: 0,
    text,
    origin: "agent_autonomous",
    reviewStatus: "pending",
    ...extra,
  };
}

function candidate(index: number): KnowledgeCandidate {
  return {
    id: `candidate-${index}`,
    requestId: "request-1",
    projectId: "project-1",
    kind: "gotcha",
    title: `Candidate ${index}`,
    body: "Body",
    tags: [],
    references: [],
    appliesTo: [],
    rationale: "Rationale",
    status: "proposed",
    createdAt: "2030-01-01T00:00:00.000Z",
  };
}

function reviewed(id: string, title: string): AgentReviewedKnowledge {
  return {
    knowledge: { id, title, kind: "decision", projectId: "project-1", status: "active" },
    verdict: "archive",
    reason: "Still matches the <b>latest</b> mooring layout.",
    reviewedAt: "2030-01-02T00:00:00.000Z",
    requestId: "review-1",
    knowledgeRevision: "41",
  } as unknown as AgentReviewedKnowledge;
}

async function render(props: Record<string, unknown> = {}): Promise<string> {
  const app = createSSRApp({
    render: () => h(KnowledgePending, { projects: [project], projectId: "", ...props }),
  });
  return renderToString(app);
}

function rows(html: string): string[] {
  return [...html.matchAll(/data-pending-key="([^"]+)"/g)].map((match) => match[1]!);
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  decisions.value = [decision("d1", "Use the registry"), decision("d2", "Keep SQLite")];
  decisionsTotal.value = 2;
  decisionsLoaded.value = true;
  candidates.value = [candidate(1)];
  candidatesHasMore.value = false;
  reviewedKnowledge.value = [];
  staleKnowledge.value = [];
  staleKnowledgeTotal.value = 0;
  reviewedKnowledgeLoaded.value = true;
  reviewedKnowledgeError.value = "";
  filter.value = "pending";
  tabLists.value = undefined;
  tabListed.value = 3;
  overturn.mockReset();
  clicks.clear();
});

describe("KnowledgePending", () => {
  it("marks each row put away and says beside its list how many are, of the one answer of the server", async () => {
    decisions.value = [decision("d1", "Keep the gate"), decision("d2", "Move the gate")];
    staleKnowledge.value = [{ id: "k1", projectId: "project-1", kind: "gotcha", title: "Rule" } as KnowledgeRecord];
    staleKnowledgeTotal.value = 1;
    const none = { listed: 2, putAway: [] };
    const marks = (html: string) =>
      [
        ...html.matchAll(
          /data-pending-key="([^"]+)"(?:(?!data-pending-key).)*?data-testid="pending-put-away"[^>]*>(.*?)<\/span>/gs,
        ),
      ].map(([, key, inside]) => [key, inside!.replace(/<[^>]*>/g, "").trim()]);
    tabLists.value = { decisions: none, candidates: none, stale: none };
    const before = await render();
    expect(before).not.toContain("pending__away");
    expect(marks(before)).toEqual([]);

    const until = "2031-03-11T12:00:00.000Z";
    tabLists.value = {
      // The last one is not among the rows read so far, and is counted all the same.
      decisions: {
        listed: 300,
        putAway: [
          { id: "d2", state: "snoozed", snoozedUntil: until },
          { id: "not-loaded", state: "hidden" },
        ],
      },
      candidates: none,
      stale: { listed: 1, putAway: [{ id: "k1", state: "hidden" }] },
    };
    const html = await render();
    const said = [...html.matchAll(/class="pending__away"[^>]*>([^<]*)</g)].map((match) => match[1]);
    expect(said).toEqual([t("knowledge.putAwayOfThese", { count: 2 }), t("knowledge.putAwayOfThese", { count: 1 })]);
    expect(marks(html)).toEqual([
      ["decision:d2", t("status.snoozed")],
      ["stale:k1", t("status.hidden")],
    ]);
    expect(html).toContain(t("attention.until", { date: formatDate(until) }));

    filter.value = "agent";
    const agent = await render();
    expect(agent).not.toContain("pending__away");
    expect(marks(agent)).toEqual([]);
  });

  it("numbers a record among everything listed, put away or not", async () => {
    tabListed.value = 7;
    expect(await render()).toContain(t("attention.position", { index: 1, total: 7 }));
  });

  it("lists decisions, candidates and the two requests to the Agent in one column", async () => {
    expect(rows(await render())).toEqual([
      "decision:d1",
      "decision:d2",
      "candidate:candidate-1",
      "ask-review",
      "ask-candidates",
    ]);
  });

  it("reads the first decision, with Confirm the only primary action and Overturn a default button", async () => {
    const html = await render();
    const reader = html.slice(html.indexOf('data-testid="agent-decision-reader"'));

    expect(reader).toMatch(new RegExp(`data-variant="primary"[^>]*>${t("common.confirm")}<`));
    expect(reader).toMatch(new RegExp(`data-variant="default"[^>]*>${t("knowledge.overturnDecision")}<`));
    expect(reader.match(/data-variant="primary"/g)).toHaveLength(1);
    // Saving it as Knowledge is one button of the toolbar.
    expect(reader.match(new RegExp(`aria-label="${t("knowledge.turnIntoKnowledge")}"`, "g"))).toHaveLength(1);
  });

  it("offers no checkbox until selecting several is turned on", async () => {
    const html = await render();

    expect(html).toContain(t("knowledge.batchSelect"));
    expect(html).not.toContain(t("knowledge.selectDecision", { text: "Use the registry" }));
    expect(html).not.toContain("decision-batch-toolbar");
  });

  it("leaves the empty candidate group out, and keeps the requests to the Agent", async () => {
    decisions.value = [];
    candidates.value = [];

    const html = await render();

    expect(html).toContain(t("knowledge.noDecisionsToConfirm"));
    expect(html).not.toContain('data-testid="knowledge-candidates"');
    expect(rows(html)).toEqual(["ask-review", "ask-candidates"]);
  });

  it("shows no empty text before the first answer", async () => {
    decisions.value = [];
    decisionsLoaded.value = false;

    expect(await render()).not.toContain(t("knowledge.noDecisionsToConfirm"));
  });

  it("offers the next page of candidates while one remains", async () => {
    candidatesHasMore.value = true;
    expect(await render()).toContain('data-testid="knowledge-candidates-more"');
    candidatesHasMore.value = false;
    expect(await render()).not.toContain('data-testid="knowledge-candidates-more"');
  });

  it("has no review actions on the Agent-processed list, and marks a retired decision", async () => {
    filter.value = "agent";
    decisions.value = [
      decision("d1", "Dropped from the summary", {
        reviewStatus: "confirmed",
        reviewedBy: "agent",
        retiredAt: "2030-01-02T00:00:00.000Z",
      }),
    ];
    candidates.value = [];

    const html = await render();

    expect(rows(html)).toEqual(["decision:d1"]);
    expect(html).not.toContain(`>${t("common.confirm")}</button>`);
    expect(html).toContain(t("knowledge.decisionNoLongerInSummary"));
  });

  it("shows an Agent verdict on Knowledge with its reason as text, and overturns it", async () => {
    filter.value = "agent";
    decisions.value = [];
    reviewedKnowledge.value = [reviewed("k1", "Pier lights")];

    for (const [projectRoot, root] of [
      [undefined, "/work/orchard"],
      ["/work/selected", "/work/selected"],
    ]) {
      const html = await render({ projectRoot });
      expect(html).toContain("Still matches the &lt;b&gt;latest&lt;/b&gt; mooring layout.");
      overturn.mockClear();
      clicks.get(t("knowledge.overturn"))?.();
      expect(overturn).toHaveBeenCalledWith(
        "knowledge",
        "k1",
        root,
        { requestId: "review-1", knowledgeRevision: "41" },
        "archive",
      );
    }
  });

  it("lists possibly stale Knowledge, with a link to all of it when more exists than is listed", async () => {
    staleKnowledge.value = [
      { id: "k1", title: "Old mooring note", projectId: "project-1", kind: "gotcha" } as unknown as KnowledgeRecord,
    ];
    staleKnowledgeTotal.value = 60;

    const html = await render();

    expect(rows(html)).toContain("stale:k1");
    expect(html).toContain("Old mooring note");
    expect(html).toContain(t("knowledge.seeAllMayBeStale", { count: 60 }));
    expect(html).toContain("possiblyStale");
  });

  it("shows a load error even without items", async () => {
    filter.value = "agent";
    reviewedKnowledgeError.value = "Could not load it.";

    expect(await render()).toContain("Could not load it.");
  });
});
