import { createPinia, setActivePinia } from "pinia";
import { createRenderer, h, nextTick, ref, type RendererOptions } from "vue";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReportPresentation, ReportSectionKey, ReportSummary } from "@work-intelligence/core";
import ReportBlockEditor from "../../../apps/web/src/components/domain/ReportBlockEditor.vue";
import { ApiError } from "../../../apps/web/src/api/client";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const store = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));

vi.mock("../../../apps/web/src/composables/useFocusTrap", () => ({ useFocusTrap: () => undefined }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: () => Promise.resolve(true) }));
vi.mock("../../../apps/web/src/stores/report-presentation", async () => {
  const { ref: createRef } = await import("vue");
  return { useReportPresentationStore: () => ({ ...store, saving: createRef(false) }) };
});

// The UI kit is replaced by plain tags so the editor can be mounted in a DOM-free renderer; each tag keeps its props and listeners.
async function uiStub(tag: string, name: string) {
  const { defineComponent, h: createElement } = await import("vue");
  return {
    default: defineComponent({
      name,
      inheritAttrs: false,
      setup: (_props, { attrs, slots }) => {
        return () => {
          if (name === "UiDialog" && !attrs["open"]) return null;
          return createElement(tag, attrs, [slots.default?.(), slots.footer?.()]);
        };
      },
    }),
  };
}
vi.mock("../../../apps/web/src/components/ui/UiButton.vue", () => uiStub("button", "UiButton"));
vi.mock("../../../apps/web/src/components/ui/UiDialog.vue", () => uiStub("dialog", "UiDialog"));
vi.mock("../../../apps/web/src/components/ui/UiField.vue", () => uiStub("label", "UiField"));
vi.mock("../../../apps/web/src/components/ui/UiFlash.vue", () => uiStub("flash", "UiFlash"));
vi.mock("../../../apps/web/src/components/ui/UiTextInput.vue", () => uiStub("input", "UiTextInput"));
vi.mock("../../../apps/web/src/components/ui/UiTextarea.vue", () => uiStub("textarea", "UiTextarea"));

type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
};
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void };
type EditorHandle = {
  open: (summary: ReportSummary, section: ReportSectionKey, ordinal: number, current: ReportPresentation) => void;
};

const hostRenderer = createRenderer<HostNode, HostNode>({
  patchProp(node, key, _previous, next) {
    node.props[key] = next;
  },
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
    node.parent = undefined;
  },
  createElement: (type) => ({ type, props: {}, children: [] }),
  createText: (text) => ({ type: "#text", props: {}, children: [], text }),
  createComment: (text) => ({ type: "#comment", props: {}, children: [], text }),
  setText(node, text) {
    node.text = text;
  },
  setElementText(node, text) {
    node.children = [{ type: "#text", props: {}, children: [], text }];
  },
  parentNode: (node) => node.parent ?? null,
  nextSibling(node) {
    const siblings = node.parent?.children ?? [];
    return siblings[siblings.indexOf(node) + 1] ?? null;
  },
} satisfies RendererOptions<HostNode, HostNode>);

const block = (title: string, detail: string) => ({ title, detail, sourceSessionIds: [] });
const summary = {
  id: "summary-1",
  title: "Fictional weekly report",
  range: { from: "2026-09-07", to: "2026-09-13" },
  themes: [block("Harbour theme", "Berth 4 detail"), block("Tides theme", "Low at noon")],
  highlights: [block("Lighthouse highlight", "Lamp replaced")],
} as unknown as ReportSummary;

function presentationAt(
  revision: number,
  overrides: ReportPresentation["state"]["overrides"] = [],
): ReportPresentation {
  return {
    summaryId: "summary-1",
    revision,
    state: { pinned: [], hidden: [], overrides },
  } as unknown as ReportPresentation;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function descendants(node: HostNode): HostNode[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

function textOf(node: HostNode): string {
  return node.text ?? node.children.map(textOf).join("");
}

async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await nextTick();
}

async function mountEditor() {
  const root: HostNode = { type: "root", props: {}, children: [] };
  const handle = ref<EditorHandle | null>(null);
  const app = hostRenderer.createApp({
    render: () => h(ReportBlockEditor, { ref: handle, displayedSummaryId: "summary-1" }),
  });
  app.mount(root);
  await flush();
  const nodes = () => descendants(root);
  const findButton = (label: string) => nodes().find((node) => node.type === "button" && textOf(node).includes(label));
  return {
    text: () => textOf(root),
    hasButton: (label: string) => findButton(label) !== undefined,
    isLoading: (label: string) => Boolean(findButton(label)?.props["loading"]),
    /** Mirrors a real button: a disabled or loading one swallows the click. */
    async click(label: string) {
      const button = findButton(label);
      if (!button) throw new Error(`No button "${label}"`);
      if (button.props["disabled"] || button.props["loading"]) return;
      (button.props["onClick"] as () => void)();
      await flush();
    },
    detail: () => String(nodes().find((node) => node.type === "textarea")?.props["modelValue"]),
    async typeDetail(value: string) {
      const node = nodes().find((node) => node.type === "textarea");
      (node?.props["onUpdate:modelValue"] as (next: string) => void)(value);
      await flush();
    },
    async open(section: ReportSectionKey, ordinal: number, current: ReportPresentation) {
      handle.value?.open(summary, section, ordinal, current);
      await flush();
    },
    unmount: () => app.unmount(),
  };
}

describe("report block editor after a version conflict", () => {
  const conflict = () => new ApiError("conflict", 409, "conflict");
  const viewLatest = (): string => t("presentation.latest");
  const applyLatest = (): string => t("presentation.applyLatest");
  const saveChanges = (): string => t("common.saveChanges");
  const failed = (): string => t("presentation.failed");
  const latestMark = (revision: number): string => t("presentation.revision", { revision });

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.stubGlobal("window", { addEventListener: () => undefined, removeEventListener: () => undefined });
  });

  beforeAll(async () => {
    await loadCatalog("zh-TW");
    locale.value = "zh-TW";
  });

  beforeEach(() => {
    store.read.mockReset();
    store.save.mockReset();
  });

  /** Opens a block at revision 1, saves into a conflict and leaves the editor ready to compare. */
  async function conflictedEditor() {
    const editor = await mountEditor();
    await editor.open("themes", 0, presentationAt(1));
    await editor.typeDetail("My draft");
    store.save.mockRejectedValueOnce(conflict());
    await editor.click(saveChanges());
    expect(editor.hasButton(viewLatest())).toBe(true);
    return editor;
  }

  it("compares and applies the draft on the version read by the same edit", async () => {
    const editor = await conflictedEditor();
    store.read.mockResolvedValueOnce(
      presentationAt(5, [{ section: "themes", ordinal: 0, title: "Theirs", detail: "Other text" }]),
    );
    await editor.click(viewLatest());
    expect(editor.text()).toContain("Other text");
    expect(editor.hasButton(applyLatest())).toBe(true);
    expect(editor.hasButton(saveChanges())).toBe(false);

    store.save.mockResolvedValueOnce(presentationAt(6));
    await editor.click(applyLatest());
    expect(store.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        summaryId: "summary-1",
        expectedRevision: 5,
        state: expect.objectContaining({
          overrides: [expect.objectContaining({ section: "themes", ordinal: 0, detail: "My draft" })],
        }),
      }),
    );
    editor.unmount();
  });

  for (const [name, section, ordinal] of [
    ["the same section", "themes", 0],
    ["another section", "highlights", 0],
  ] as const) {
    it(`ignores a slow success that arrives after reopening ${name}`, async () => {
      const editor = await conflictedEditor();
      const pending = deferred<ReportPresentation>();
      store.read.mockReturnValueOnce(pending.promise);
      await editor.click(viewLatest());
      expect(editor.isLoading(viewLatest())).toBe(true);

      await editor.click(t("common.cancel"));
      await editor.open(section, ordinal, presentationAt(7));
      await editor.typeDetail("Fresh draft");

      pending.resolve(presentationAt(5));
      await flush();

      expect(editor.text()).not.toContain(t("presentation.latestContent"));
      expect(editor.text()).toContain(latestMark(7));
      expect(editor.hasButton(applyLatest())).toBe(false);
      expect(editor.hasButton(saveChanges())).toBe(true);
      expect(editor.detail()).toBe("Fresh draft");

      store.save.mockResolvedValueOnce(presentationAt(8));
      await editor.click(saveChanges());
      expect(store.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: 7 }));
      editor.unmount();
    });
  }

  it("shows no error when an earlier request fails after reopening", async () => {
    const editor = await conflictedEditor();
    const pending = deferred<ReportPresentation>();
    store.read.mockReturnValueOnce(pending.promise);
    await editor.click(viewLatest());

    await editor.click(t("common.cancel"));
    await editor.open("highlights", 0, presentationAt(7));
    pending.reject(new Error("network down"));
    await flush();

    expect(editor.text()).not.toContain(failed());
    expect(editor.text()).not.toContain("network down");
    editor.unmount();
  });

  it("keeps the new loading indicator when an earlier request finishes", async () => {
    const editor = await conflictedEditor();
    const stale = deferred<ReportPresentation>();
    store.read.mockReturnValueOnce(stale.promise);
    await editor.click(viewLatest());

    await editor.click(t("common.cancel"));
    await editor.open("themes", 0, presentationAt(7));
    await editor.typeDetail("Fresh draft");
    store.save.mockRejectedValueOnce(conflict());
    await editor.click(saveChanges());
    expect(editor.isLoading(viewLatest())).toBe(false);

    const current = deferred<ReportPresentation>();
    store.read.mockReturnValueOnce(current.promise);
    await editor.click(viewLatest());
    expect(store.read).toHaveBeenCalledTimes(2);
    expect(editor.isLoading(viewLatest())).toBe(true);

    stale.resolve(presentationAt(5));
    await flush();
    expect(editor.isLoading(viewLatest())).toBe(true);
    expect(editor.hasButton(applyLatest())).toBe(false);

    current.resolve(presentationAt(9));
    await flush();
    expect(editor.isLoading(viewLatest())).toBe(false);
    expect(editor.text()).toContain(latestMark(9));
    expect(editor.hasButton(applyLatest())).toBe(true);
    editor.unmount();
  });
});
