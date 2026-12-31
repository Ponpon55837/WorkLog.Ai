import { createRenderer, h, nextTick, ref } from "vue";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ReportPresentation, ReportSourceReason, ReportSummary } from "@work-intelligence/core";
import SynthesisPresentation from "../../../apps/web/src/components/domain/SynthesisPresentation.vue";
import ReportSourceNotices from "../../../apps/web/src/components/domain/ReportSourceNotices.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const current = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock("../../../apps/web/src/stores/report-presentation", async () => {
  const { computed, reactive, ref: createRef } = await import("vue");
  const { emptyReportPresentation } = await import("../../../packages/core/src/report-presentation.js");
  return {
    // storeToRefs reads through the store's own unwrapping, so the double has to be reactive too.
    useReportPresentationStore: () =>
      reactive({
        data: computed(() => current.data),
        state: createRef(emptyReportPresentation()),
        error: createRef(""),
        saving: createRef(false),
        loading: createRef(false),
        history: createRef([]),
        historyTotal: createRef(0),
        historyHasMore: createRef(false),
        historyLoadingMore: createRef(false),
        historyError: createRef(""),
        setSummary: () => undefined,
      }),
  };
});
vi.mock("../../../apps/web/src/stores/reports", () => ({
  useReportsStore: () => ({ selectReportSynthesisVersion: () => undefined }),
}));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: () => Promise.resolve(true) }));

async function uiStub(tag: string) {
  const { defineComponent, h: createElement } = await import("vue");
  return {
    default: defineComponent({
      inheritAttrs: false,
      setup:
        (_props, { attrs, slots }) =>
        () =>
          createElement(tag, attrs, [slots.default?.(), slots.actions?.()]),
    }),
  };
}
vi.mock("../../../apps/web/src/components/ui/UiActionMenu.vue", () => uiStub("menu"));
vi.mock("../../../apps/web/src/components/ui/UiButton.vue", () => uiStub("button"));
vi.mock("../../../apps/web/src/components/ui/UiDisclosure.vue", () => uiStub("details"));
vi.mock("../../../apps/web/src/components/ui/UiFlash.vue", () => uiStub("flash"));
vi.mock("../../../apps/web/src/components/ui/UiIconButton.vue", () => uiStub("icon"));
vi.mock("../../../apps/web/src/components/ui/UiLabel.vue", () => uiStub("label"));
vi.mock("../../../apps/web/src/components/ui/UiSkeleton.vue", () => uiStub("skeleton"));
vi.mock("../../../apps/web/src/components/domain/ReportBlockEditor.vue", () => uiStub("editor"));

type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
};

const renderer = createRenderer<HostNode, HostNode>({
  patchProp: (node, key, _previous, next) => void (node.props[key] = next),
  insert(node, parent, anchor) {
    node.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node);
    else parent.children.splice(index, 0, node);
  },
  remove(node) {
    const siblings = node.parent?.children;
    const index = siblings ? siblings.indexOf(node) : -1;
    if (siblings && index >= 0) siblings.splice(index, 1);
  },
  createElement: (type) => ({ type, props: {}, children: [] }),
  createText: (text) => ({ type: "#text", props: {}, children: [], text }),
  createComment: () => ({ type: "#comment", props: {}, children: [] }),
  setText: (node, text) => void (node.text = text),
  setElementText(node, text) {
    node.children = [{ type: "#text", props: {}, children: [], text }];
  },
  parentNode: (node) => node.parent ?? null,
  nextSibling(node) {
    const siblings = node.parent?.children ?? [];
    return siblings[siblings.indexOf(node) + 1] ?? null;
  },
});

const block = (title: string, sourceSessionIds: string[]) => ({ title, detail: "Words.", sourceSessionIds });
const summary = {
  id: "summary",
  executiveSummary: "Summary.",
  themes: [block("Cites both", ["a", "b"])],
  highlights: [block("Cites B", ["b"])],
  verification: [block("Cites A", ["a"])],
  comparison: [],
  risks: [],
  decisions: [],
  nextSteps: [],
} as unknown as ReportSummary;

function walk(node: HostNode, visit: (node: HostNode) => void): void {
  visit(node);
  for (const child of node.children) walk(child, visit);
}

function textOf(node: HostNode): string {
  let text = "";
  walk(node, (child) => (text += child.text ?? ""));
  return text;
}

function all(root: HostNode, match: (node: HostNode) => boolean): HostNode[] {
  const found: HostNode[] = [];
  walk(root, (node) => void (match(node) && found.push(node)));
  return found;
}

async function mount(sources: [string, ReportSourceReason][]) {
  current.data = {
    summaryId: "summary",
    revision: 0,
    sources: sources.map(([sessionId, reason]) => ({ sessionId, reason })),
  } as unknown as ReportPresentation;
  const opened = ref<string[][]>([]);
  const root: HostNode = { type: "root", props: {}, children: [] };
  renderer
    .createApp({
      // The report-level notices stand under the article's title, apart from the blocks.
      render: () =>
        h("div", [
          h(ReportSourceNotices),
          h(SynthesisPresentation, {
            summary,
            sessions: [],
            showBody: true,
            onOpenSources: (ids: string[]) => void opened.value.push(ids),
          }),
        ]),
    })
    .mount(root);
  await nextTick();
  // Each section here holds one block, which heads it.
  const items = all(root, (node) => node.props.class === "synthesis-block");
  const titles = items.map((item) => textOf(all(item, (node) => node.type === "h3")[0]!));
  const marks = items.map((item) =>
    all(item, (node) => node.props["data-testid"] === "synthesis-block-review").map((mark) => textOf(mark)),
  );
  return { root, opened, items, marked: titles.filter((_, index) => marks[index]!.length > 0), marks };
}

beforeAll(async () => {
  locale.value = "zh-TW";
  await loadCatalog("zh-TW");
});

describe("report blocks to review (#567)", () => {
  it("marks only the blocks that cite a changed source, with that block's count", async () => {
    const { marked, marks } = await mount([
      ["a", "changed"],
      ["only-the-report", "voided"],
    ]);
    expect(marked).toEqual(["Cites both", "Cites A"]);
    expect(marks[0]![0]).toContain(t("presentation.reviewBlock"));
    expect(marks[0]![0]).toContain(t("presentation.sourcesChanged", { count: 1 }));
  });

  it("opens only the block's changed sources, and offers nothing for a missing one", async () => {
    const changed = await mount([["a", "changed"]]);
    const button = all(
      changed.items[0]!,
      (node) => node.type === "button" && textOf(node) === t("presentation.openSources"),
    );
    (button[0]!.props.onClick as () => void)();
    expect(changed.opened.value).toEqual([["a"]]);
    const missing = await mount([["b", "missing"]]);
    expect(missing.marked).toEqual(["Cites both", "Cites B"]);
    expect(
      all(missing.items[0]!, (node) => node.type === "button" && textOf(node) === t("presentation.openSources")),
    ).toHaveLength(0);
  });

  it("says once, at the report, that a report without its read order cannot confirm unmarked blocks", async () => {
    const { root, marked } = await mount([
      ["a", "unknown"],
      ["b", "voided"],
    ]);
    expect(marked).toEqual(["Cites both", "Cites B"]);
    expect(textOf(root).split(t("presentation.unmarkedUnknown")).length - 1).toBe(1);
  });

  it("says nothing when every source is confirmed unchanged", async () => {
    const { root, marked } = await mount([]);
    expect(marked).toEqual([]);
    expect(textOf(root)).not.toContain(t("presentation.unmarkedUnknown"));
  });
});
