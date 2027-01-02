import { getActivePinia } from "pinia";
import { createRenderer, defineComponent, h, nextTick, type RendererOptions } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useKnowledgePageDownload } from "../../../apps/web/src/composables/useKnowledgePageDownload.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { useKnowledgePagesStore } from "../../../apps/web/src/stores/knowledge-pages.js";
import { createStoreHarness, type StoreRequest } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const mocks = vi.hoisted(() => ({ showToast: vi.fn(), downloadText: vi.fn() }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: mocks.showToast }) }));
vi.mock("../../../apps/web/src/utils/download", () => ({ downloadText: mocks.downloadText }));

type HostNode = { type: string; props: Record<string, unknown>; children: HostNode[]; parent?: HostNode };

const renderer = createRenderer<HostNode, HostNode>({
  patchProp(node, key, _previous, next) {
    node.props[key] = next;
  },
  insert(node, parent) {
    node.parent = parent;
    parent.children.push(node);
  },
  remove(node) {
    const siblings = node.parent?.children;
    if (siblings) siblings.splice(siblings.indexOf(node), 1);
  },
  createElement: (type) => ({ type, props: {}, children: [] }),
  createText: () => ({ type: "#text", props: {}, children: [] }),
  createComment: () => ({ type: "#comment", props: {}, children: [] }),
  setText() {},
  setElementText() {},
  parentNode: (node) => node.parent ?? null,
  nextSibling: () => null,
} satisfies RendererOptions<HostNode, HostNode>);

const createdAt = "2030-01-01T00:00:00.000Z";

function versionOf(number: number) {
  return {
    id: `v${number}`,
    pageId: "page-1",
    version: number,
    title: `Title ${number}`,
    question: `Question ${number}?`,
    sections: [{ heading: `Heading ${number}`, content: `Text ${number}.`, sourceSessionIds: [`s-${number}`] }],
    author: "web",
    createdAt,
  };
}

function read(number: number) {
  return {
    outcome: "knowledge_page_version",
    version: versionOf(number),
    isCurrent: number === 2,
    sources: [{ id: `s-${number}`, title: `Source ${number}` }],
  };
}

let page = { ...versionOf(2), id: "page-1", slug: "moorings", projectId: "project-1" };
let readAnswer: (number: number) => unknown;

function responder({ url }: StoreRequest): unknown {
  if (url.pathname === "/api/knowledge-pages") return { outcome: "knowledge_pages", items: [page] };
  if (url.pathname === "/api/knowledge-pages/page-1/versions") {
    return {
      outcome: "knowledge_page_version_list",
      pageId: "page-1",
      versions: [2, 1].map((n) => ({ id: `v${n}`, version: n, title: `Title ${n}`, author: "web", createdAt })),
      completeness: { state: "complete" },
    };
  }
  return readAnswer(Number(url.pathname.split("/v").at(-1)));
}

/** The menu item as the reader builds it, on a button the test can read and press. */
const Download = defineComponent(() => {
  const { label, loading, disabledReason, download } = useKnowledgePageDownload();
  return () =>
    h("button", {
      "aria-label": label.value,
      "aria-busy": loading.value || undefined,
      "data-reason": disabledReason.value,
      disabled: loading.value || Boolean(disabledReason.value),
      onClick: () => void download("Harbor", new Map<string, string>()),
    });
});

let harness: ReturnType<typeof createStoreHarness>;
let unmount: (() => void) | undefined;

async function mount() {
  const store = useKnowledgePagesStore();
  store.setListActive(true);
  store.showPage("page-1");
  await eventually(() => {
    expect(store.openPage).not.toBeNull();
    expect(store.versions).toHaveLength(2);
  });
  const root: HostNode = { type: "root", props: {}, children: [] };
  const app = renderer.createApp(Download);
  app.use(getActivePinia()!);
  app.mount(root);
  unmount = () => app.unmount();
  const button = () => root.children.find((node) => node.type === "button")!;
  return {
    store,
    button: () => button().props,
    async settle() {
      await eventually(async () => {
        await nextTick();
        expect(button().props["aria-busy"]).toBeFalsy();
      });
    },
    async click() {
      if (!button().props["disabled"]) (button().props["onClick"] as () => void)();
      await nextTick();
    },
  };
}

function downloaded(): { content: string; filename: string } {
  expect(mocks.downloadText).toHaveBeenCalledTimes(1);
  const [content, filename] = mocks.downloadText.mock.calls[0] as [string, string];
  return { content, filename };
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

beforeEach(() => {
  page = { ...versionOf(2), id: "page-1", slug: "moorings", projectId: "project-1" };
  readAnswer = read;
  mocks.showToast.mockReset();
  mocks.downloadText.mockReset();
  harness = createStoreHarness(responder);
});

afterEach(async () => {
  unmount?.();
  await harness.cleanup();
});

describe("useKnowledgePageDownload", () => {
  it("downloads the current version and names it in the menu", async () => {
    const view = await mount();
    await view.settle();
    expect(view.button()["aria-label"]).toBe(t("knowledge.downloadVersionMarkdown", { version: 2 }));

    await view.click();
    await view.settle();

    const file = downloaded();
    expect(file.filename).toBe("knowledge-page-moorings-v2.md");
    expect(file.content).toContain("# Title 2");
    expect(file.content).toContain("- `s-2` — Source 2");
    expect(file.content).not.toContain("Text 1.");
    expect(mocks.showToast).toHaveBeenCalledWith(t("knowledge.downloadedVersionMarkdown", { version: 2 }), "success");
  });

  it("downloads an older version on screen, also while comparing", async () => {
    const view = await mount();
    view.store.showVersion("v1");
    view.store.comparing = true;
    await view.settle();
    await eventually(() =>
      expect(view.button()["aria-label"]).toBe(t("knowledge.downloadVersionMarkdown", { version: 1 })),
    );

    await view.click();
    await view.settle();

    const file = downloaded();
    expect(file.filename).toBe("knowledge-page-moorings-v1.md");
    expect(file.content).toContain(t("knowledge.exportOlderVersion", { version: 1 }));
    expect(file.content).toContain("Text 1.");
    expect(file.content).not.toContain("Text 2.");
    expect(file.content).not.toContain("s-2");
  });

  it("writes the version that was clicked when another is chosen during the read", async () => {
    const view = await mount();
    await view.settle();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    readAnswer = (number) => (number === 2 ? held.then(() => read(2)) : read(number));

    await view.click();
    view.store.showVersion("v1");
    await nextTick();
    expect(mocks.downloadText).not.toHaveBeenCalled();
    release();
    await view.settle();

    expect(downloaded().filename).toBe("knowledge-page-moorings-v2.md");
    expect(downloaded().content).toContain("Text 2.");
    expect(downloaded().content).toContain(t("knowledge.exportVersion", { version: 2 }));
  });

  it.each([
    ["another version", () => read(1)],
    ["a missing version", () => ({ outcome: "not_found", pageId: "page-1", reason: "gone" })],
  ])("writes no file when the read answers with %s", async (_, answer) => {
    const view = await mount();
    await view.settle();
    readAnswer = answer;

    await view.click();
    await view.settle();

    expect(mocks.downloadText).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith(t("knowledge.versionCannotBeRead"), "danger");
  });

  it("says so when the read fails", async () => {
    const view = await mount();
    await view.settle();
    readAnswer = () => Promise.reject(new TypeError("offline"));

    await view.click();
    await view.settle();

    expect(mocks.downloadText).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith(expect.any(String), "danger");
  });

  it("is off for an unreadable older version and never takes the current one instead", async () => {
    readAnswer = (number) => (number === 1 ? { outcome: "not_found", pageId: "page-1", reason: "gone" } : read(number));
    const view = await mount();
    view.store.showVersion("v1");
    await eventually(() => expect(view.store.shownVersionUnavailable).toBe(true));
    await view.settle();

    expect(view.button()["disabled"]).toBe(true);
    expect(view.button()["data-reason"]).toBe(t("knowledge.versionCannotBeRead"));
    await view.click();
    expect(mocks.downloadText).not.toHaveBeenCalled();
  });

  it("is off for a page with nothing written", async () => {
    page = { ...page, sections: [], version: 0 };
    const view = await mount();
    await view.settle();

    expect(view.button()["disabled"]).toBe(true);
    expect(view.button()["data-reason"]).toBe(t("knowledge.nothingToExport"));
  });
});
