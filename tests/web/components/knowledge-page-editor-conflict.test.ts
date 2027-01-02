import { createPinia, setActivePinia } from "pinia";
import { createRenderer, createSSRApp, h, nextTick, reactive, type RendererOptions } from "vue";
import { renderToString, type SSRContext } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageRecord } from "@work-intelligence/core";
import KnowledgePageEditorDialog from "../../../apps/web/src/components/domain/KnowledgePageEditorDialog.vue";
import KnowledgePageLatestValue from "../../../apps/web/src/components/domain/KnowledgePageLatestValue.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const store = vi.hoisted(() => ({ updatePage: vi.fn(), loadLatestPage: vi.fn(), pages: [] }));

type Route = { name: string; params: Record<string, string>; query: Record<string, string> };
const guards = vi.hoisted(() => ({
  leave: undefined as undefined | (() => Promise<boolean>),
  update: undefined as undefined | ((to: unknown, from: unknown) => boolean | Promise<boolean>),
}));
const confirmAction = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock("vue-router", () => ({
  onBeforeRouteLeave: (guard: typeof guards.leave) => (guards.leave = guard),
  onBeforeRouteUpdate: (guard: typeof guards.update) => (guards.update = guard),
}));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction }));
vi.mock("../../../apps/web/src/composables/useFocusTrap", () => ({ useFocusTrap: () => undefined }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));
vi.mock("../../../apps/web/src/stores/knowledge-pages", () => ({ useKnowledgePagesStore: () => store }));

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
vi.mock("../../../apps/web/src/components/ui/UiIconButton.vue", () => uiStub("icon-button", "UiIconButton"));
vi.mock("../../../apps/web/src/components/ui/UiTextInput.vue", () => uiStub("input", "UiTextInput"));
vi.mock("../../../apps/web/src/components/ui/UiTextarea.vue", () => uiStub("textarea", "UiTextarea"));

const page = {
  id: "page-1",
  title: "Moorings",
  sections: [{ heading: "Harbour", content: "Berth 4", sourceSessionIds: ["s1"] }],
  version: 2,
} as unknown as KnowledgePageRecord;

async function render(component: Parameters<typeof h>[0], props: Record<string, unknown>): Promise<string> {
  const context: SSRContext = {};
  const html = await renderToString(createSSRApp({ render: () => h(component, props) }), context);
  return html + String(context.teleports?.["body"] ?? "");
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.stubGlobal("window", { addEventListener: () => undefined, removeEventListener: () => undefined });
});

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

describe("conflict value block", () => {
  it("shows the latest text with the two choices", async () => {
    const html = await render(KnowledgePageLatestValue, {
      title: t("knowledge.latestVersionLabel", { version: 3 }),
      value: "Berth 9",
      keepLabel: t("knowledge.keepMine"),
      useLabel: t("knowledge.useLatest"),
    });
    expect(html).toContain("最新版（第 3 版）");
    expect(html).toContain("Berth 9");
    expect(html).toContain("保留我的");
    expect(html).toContain("使用最新版");
  });

  it("shows only the choices when there is no text to compare", async () => {
    const html = await render(KnowledgePageLatestValue, {
      title: t("knowledge.sectionDeletedInLatest"),
      keepLabel: t("knowledge.keepMySection"),
      useLabel: t("knowledge.discardSection"),
    });
    expect(html).toContain(t("knowledge.sectionDeletedInLatest"));
    expect(html).not.toContain("<pre");
    expect(html).toContain(t("knowledge.discardSection"));
  });
});

describe("knowledge page editor without a conflict", () => {
  it("renders the one-step form with no conflict message", async () => {
    const html = await render(KnowledgePageEditorDialog, { open: true, page });
    expect(html).toContain("Berth 4");
    expect(html).toContain(t("knowledge.saveNewVersion"));
    expect(html).not.toContain(t("knowledge.viewLatestVersion"));
    expect(html).not.toContain(t("knowledge.restoreMyDraft"));
  });
});

type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
};
type Section = { heading: string; content: string; sourceSessionIds: string[] };
type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void };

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

function pageAt(version: number, sections: Section[]): KnowledgePageRecord {
  return { id: "page-1", title: "Moorings", sections, version } as unknown as KnowledgePageRecord;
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

async function mountEditor(initial: KnowledgePageRecord) {
  const state = reactive({ open: true, page: initial });
  const root: HostNode = { type: "root", props: {}, children: [] };
  const onClose = vi.fn(() => (state.open = false));
  const app = hostRenderer.createApp({
    render: () => h(KnowledgePageEditorDialog, { open: state.open, page: state.page, onClose }),
  });
  app.mount(root);
  await flush();
  const nodes = () => descendants(root);
  const findButton = (label: string) => nodes().find((node) => node.type === "button" && textOf(node).includes(label));
  return {
    onClose,
    text: () => textOf(root),
    hasButton: (label: string) => findButton(label) !== undefined,
    /** Mirrors a real button: a disabled or loading one swallows the click. */
    async click(label: string) {
      const button = findButton(label);
      if (!button) throw new Error(`No button "${label}"`);
      if (button.props["disabled"] || button.props["loading"]) return;
      (button.props["onClick"] as () => void)();
      await flush();
    },
    isLoading: (label: string) => Boolean(findButton(label)?.props["loading"]),
    bodies: () => nodes().filter((node) => node.type === "textarea" && !("mono" in node.props)),
    async type(node: HostNode, value: string) {
      (node.props["onUpdate:modelValue"] as (next: string) => void)(value);
      await flush();
    },
    async save() {
      const form = nodes().find((node) => node.type === "form");
      (form?.props["onSubmit"] as (event: { preventDefault: () => void }) => void)({ preventDefault: () => undefined });
      await flush();
    },
    async setOpen(open: boolean, next?: KnowledgePageRecord) {
      state.open = open;
      if (next) state.page = next;
      await flush();
    },
    unmount: () => app.unmount(),
  };
}

describe("knowledge page editor after a version conflict", () => {
  const first = { heading: "Harbour", content: "Berth 4", sourceSessionIds: ["s1"] };
  const second = { heading: "Tides", content: "Low at noon", sourceSessionIds: ["s2"] };
  const viewLatest = (): string => t("knowledge.viewLatestVersion");

  beforeEach(() => {
    store.updatePage.mockReset();
    store.loadLatestPage.mockReset();
  });

  /** Opens at version 1, saves into a conflict with version 2 and asks for the latest version. */
  async function conflictedEditor() {
    const editor = await mountEditor(pageAt(1, [first, second]));
    store.updatePage.mockResolvedValueOnce({ outcome: "version_conflict", currentVersion: 2 });
    await editor.save();
    expect(editor.hasButton(viewLatest())).toBe(true);
    return editor;
  }

  it("merges the latest version into the draft in the same edit session", async () => {
    const editor = await conflictedEditor();
    store.loadLatestPage.mockResolvedValueOnce(pageAt(2, [{ ...first, content: "Berth 5" }, second]));
    await editor.type(editor.bodies()[1]!, "High at dusk");
    await editor.click(viewLatest());
    expect(editor.text()).toContain(t("knowledge.mergedOnVersion", { version: 2 }));
    expect(editor.bodies().map((node) => node.props["model-value"])).toEqual(["Berth 5", "High at dusk"]);
    editor.unmount();
  });

  it("shows a load error when the latest version is older than the conflict", async () => {
    const editor = await conflictedEditor();
    store.loadLatestPage.mockResolvedValueOnce(pageAt(1, [first, second]));
    await editor.click(viewLatest());
    expect(editor.text()).toContain(t("knowledge.couldNotLoadLatestVersion"));
    editor.unmount();
  });

  it("ignores a response that arrives after the dialog was closed and reopened", async () => {
    const editor = await conflictedEditor();
    const pending = deferred<KnowledgePageRecord | null>();
    store.loadLatestPage.mockReturnValueOnce(pending.promise);
    await editor.click(viewLatest());
    expect(editor.isLoading(viewLatest())).toBe(true);

    await editor.setOpen(false);
    await editor.setOpen(true, pageAt(3, [{ ...first, content: "Berth 9" }, second]));
    await editor.type(editor.bodies()[1]!, "High at dusk");

    pending.resolve(pageAt(2, [{ ...first, content: "Berth 5" }, second]));
    await flush();

    expect(editor.text()).not.toContain(t("knowledge.mergedOnVersion", { version: 2 }));
    expect(editor.text()).not.toContain(t("knowledge.restoreMyDraft"));
    expect(editor.bodies().map((node) => node.props["model-value"])).toEqual(["Berth 9", "High at dusk"]);

    store.updatePage.mockResolvedValueOnce({ outcome: "knowledge_page_updated", page: pageAt(4, []) });
    await editor.save();
    expect(store.updatePage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        baseVersion: 3,
        sections: [
          { heading: "Harbour", content: "Berth 9", sourceSessionIds: ["s1"] },
          { heading: "Tides", content: "High at dusk", sourceSessionIds: ["s2"] },
        ],
      }),
    );
    editor.unmount();
  });

  it("does not show a load error when an earlier request fails after the dialog was reopened", async () => {
    const editor = await conflictedEditor();
    const pending = deferred<KnowledgePageRecord | null>();
    store.loadLatestPage.mockReturnValueOnce(pending.promise);
    await editor.click(viewLatest());

    await editor.setOpen(false);
    await editor.setOpen(true, pageAt(3, [first, second]));
    store.updatePage.mockResolvedValueOnce({ outcome: "version_conflict", currentVersion: 4 });
    await editor.save();
    expect(editor.hasButton(viewLatest())).toBe(true);

    pending.reject(new Error("network down"));
    await flush();

    expect(editor.text()).not.toContain(t("knowledge.couldNotLoadLatestVersion"));
    expect(editor.isLoading(viewLatest())).toBe(false);
    editor.unmount();
  });

  it("lets the reopened editor load the latest version while an earlier request is still pending", async () => {
    const editor = await conflictedEditor();
    const stale = deferred<KnowledgePageRecord | null>();
    store.loadLatestPage.mockReturnValueOnce(stale.promise);
    await editor.click(viewLatest());

    await editor.setOpen(false);
    await editor.setOpen(true, pageAt(3, [first, second]));
    store.updatePage.mockResolvedValueOnce({ outcome: "version_conflict", currentVersion: 4 });
    await editor.save();
    expect(editor.isLoading(viewLatest())).toBe(false);

    const current = deferred<KnowledgePageRecord | null>();
    store.loadLatestPage.mockReturnValueOnce(current.promise);
    await editor.click(viewLatest());
    expect(store.loadLatestPage).toHaveBeenCalledTimes(2);
    expect(editor.isLoading(viewLatest())).toBe(true);

    stale.resolve(pageAt(2, [{ ...first, content: "Berth 5" }, second]));
    await flush();
    expect(editor.isLoading(viewLatest())).toBe(true);
    expect(editor.text()).not.toContain(t("knowledge.mergedOnVersion", { version: 2 }));

    current.resolve(pageAt(4, [{ ...first, content: "Berth 12" }, second]));
    await flush();
    expect(editor.isLoading(viewLatest())).toBe(false);
    expect(editor.text()).toContain(t("knowledge.mergedOnVersion", { version: 4 }));
    expect(editor.bodies().map((node) => node.props["model-value"])).toEqual(["Berth 12", "Low at noon"]);
    editor.unmount();
  });
});

describe("knowledge page editor and the page's update requests", () => {
  const section = { heading: "Harbour", content: "Berth 4", sourceSessionIds: ["s1"] };
  const requested = (version: number, ...ids: string[]) =>
    ({
      ...pageAt(version, [section]),
      updateRequests: ids.map((id) => ({ id, requestedAt: "2026-12-29T00:00:00.000Z" })),
    }) as KnowledgePageRecord;

  beforeEach(() => {
    store.updatePage.mockReset();
    store.loadLatestPage.mockReset();
  });

  it("names the requests shown when it opened, not one that arrived while the user wrote", async () => {
    const editor = await mountEditor(requested(1, "r1"));
    await editor.setOpen(true, requested(1, "r1", "r2"));
    store.updatePage.mockResolvedValueOnce({ outcome: "version_conflict", currentVersion: 2 });
    await editor.save();
    expect(store.updatePage).toHaveBeenLastCalledWith(expect.objectContaining({ seenRequestIds: ["r1"] }));

    store.loadLatestPage.mockResolvedValueOnce(requested(2, "r1", "r2", "r3"));
    await editor.click(t("knowledge.viewLatestVersion"));
    store.updatePage.mockResolvedValueOnce({ outcome: "knowledge_page_updated", page: requested(3, "r2", "r3") });
    await editor.save();
    expect(store.updatePage).toHaveBeenLastCalledWith(
      expect.objectContaining({ baseVersion: 2, seenRequestIds: ["r1"] }),
    );

    await editor.setOpen(false);
    await editor.setOpen(true, requested(3, "r2", "r3"));
    store.updatePage.mockResolvedValueOnce({ outcome: "knowledge_page_updated", page: pageAt(4, [section]) });
    await editor.save();
    expect(store.updatePage).toHaveBeenLastCalledWith(expect.objectContaining({ seenRequestIds: ["r2", "r3"] }));
    editor.unmount();
  });
});

describe("knowledge page editor with an unsaved draft", () => {
  const route = (query: Record<string, string>, tab = "pages"): Route => ({
    name: "knowledge",
    params: { tab },
    query,
  });
  const here = route({ knowledgePage: "page-1" });

  beforeEach(() => confirmAction.mockReset());

  it("lets a navigation pass without asking while nothing was typed", async () => {
    await mountEditor(page);
    expect(await guards.update!(route({ knowledgePage: "page-2" }), here)).toBe(true);
    expect(await guards.leave!()).toBe(true);
    expect(confirmAction).not.toHaveBeenCalled();
  });

  it("asks before another page, project or tab takes the draft's place, and keeps the draft on refusal", async () => {
    const editor = await mountEditor(page);
    await editor.type(editor.bodies()[0]!, "Berth 7");
    confirmAction.mockResolvedValue(false);

    for (const to of [
      route({ knowledgePage: "page-2" }),
      route({}),
      route({ knowledgePage: "page-1", project: "p2" }),
      route({ knowledgePage: "page-1" }, "list"),
    ]) {
      expect(await guards.update!(to, here)).toBe(false);
    }
    expect(await guards.leave!()).toBe(false);
    expect(confirmAction).toHaveBeenCalledTimes(5);
    expect(editor.onClose).not.toHaveBeenCalled();
  });

  it("closes the editor once discarding is confirmed", async () => {
    const editor = await mountEditor(page);
    await editor.type(editor.bodies()[0]!, "Berth 7");
    confirmAction.mockResolvedValue(true);

    expect(await guards.leave!()).toBe(true);
    expect(editor.onClose).toHaveBeenCalledOnce();
  });

  it("does not ask for a change of address that keeps the page", async () => {
    const editor = await mountEditor(page);
    await editor.type(editor.bodies()[0]!, "Berth 7");

    expect(await guards.update!(route({ knowledgePage: "page-1", q: "x" }), here)).toBe(true);
    expect(confirmAction).not.toHaveBeenCalled();
  });
});
