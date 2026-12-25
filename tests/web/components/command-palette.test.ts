import { PiniaColada } from "@pinia/colada";
import { createPinia } from "pinia";
import { createRenderer, h, nextTick, ref, type RendererOptions } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import CommandPalette from "../../../apps/web/src/components/domain/CommandPalette.vue";
import { usePreferencesStore } from "../../../apps/web/src/stores/preferences";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const app = vi.hoisted(() => ({ push: vi.fn(), openSessionDetail: vi.fn(), openFromSearch: vi.fn() }));

vi.mock("../../../apps/web/src/router", () => ({ router: { push: app.push } }));
vi.mock("../../../apps/web/src/composables/useFocusTrap", () => ({ useFocusTrap: () => undefined }));
vi.mock("../../../apps/web/src/stores/sessions", () => ({
  useSessionsStore: () => ({ openSessionDetail: app.openSessionDetail }),
}));
vi.mock("../../../apps/web/src/stores/knowledge-pages", () => ({
  useKnowledgePagesStore: () => ({ openFromSearch: app.openFromSearch }),
}));
vi.mock("../../../apps/web/src/stores/desktop-language", () => ({
  useDesktopLanguageStore: () => ({ changeLocale: vi.fn() }),
}));
vi.mock("../../../apps/web/src/stores/preferences", async () => {
  const { defineStore } = await import("pinia");
  const { ref: createRef } = await import("vue");
  return {
    usePreferencesStore: defineStore("preferences", () => ({
      locale: createRef("en-US"),
      theme: createRef("dark"),
      resolvedTheme: createRef("dark"),
    })),
  };
});

type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
  value: string;
  style: Record<string, string>;
  listeners: Record<string, (event: unknown) => void>;
  addEventListener: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener: () => void;
  focus: () => void;
};

function node(type: string, text?: string): HostNode {
  const listeners: HostNode["listeners"] = {};
  return {
    type,
    props: {},
    children: [],
    text,
    value: "",
    style: {},
    listeners,
    addEventListener: (event, listener) => (listeners[event] = listener),
    removeEventListener: () => undefined,
    focus: () => undefined,
  };
}

let body: HostNode;

const hostRenderer = createRenderer<HostNode, HostNode>({
  patchProp(element, key, _previous, next) {
    element.props[key] = next;
  },
  insert(child, parent, anchor) {
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(child);
    else parent.children.splice(index, 0, child);
  },
  remove(child) {
    const siblings = child.parent?.children;
    const index = siblings ? siblings.indexOf(child) : -1;
    if (siblings && index >= 0) siblings.splice(index, 1);
    child.parent = undefined;
  },
  createElement: (type) => node(type),
  createText: (text) => node("#text", text),
  createComment: (text) => node("#comment", text),
  setText(element, text) {
    element.text = text;
  },
  setElementText(element, text) {
    element.children = [node("#text", text)];
  },
  parentNode: (child) => child.parent ?? null,
  nextSibling(child) {
    const siblings = child.parent?.children ?? [];
    return siblings[siblings.indexOf(child) + 1] ?? null;
  },
  querySelector: () => body,
} satisfies RendererOptions<HostNode, HostNode>);

function descendants(element: HostNode): HostNode[] {
  return element.children.flatMap((child) => [child, ...descendants(child)]);
}

function textOf(element: HostNode): string {
  return element.type === "#comment" ? "" : (element.text ?? element.children.map(textOf).join(""));
}

const answers = new Map<string, () => void>();

/** What the Knowledge page search answers for each request; by default it finds nothing at once. */
let answerPages: (url: URL) => Response | Promise<Response> = noPages;

function noPages(): Response {
  return Response.json({ outcome: "knowledge_page_search", items: [], completeness: { state: "complete" } });
}

/** Session search answers only when the test lets it; Knowledge search finds nothing at once. */
function respond(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), "http://localhost");
  const term = url.searchParams.get("q")!;
  if (url.pathname === "/api/knowledge-pages/search") return Promise.resolve(answerPages(url));
  if (url.pathname === "/api/knowledge") {
    return Promise.resolve(Response.json({ outcome: "knowledge", items: [] }));
  }
  return new Promise((resolve) => {
    answers.set(term, () =>
      resolve(
        Response.json({
          items: [1, 2].map((n) => ({
            id: `${term}-${n}`,
            title: `Result ${n} for ${term}`,
            completedAt: "2026-11-30T00:00:00.000Z",
          })),
          pageInfo: {},
        }),
      ),
    );
  });
}

const open = ref(true);
let unmount: () => void;

async function mountPalette() {
  body = node("body");
  open.value = true;
  const vueApp = hostRenderer.createApp({
    render: () => h(CommandPalette, { open: open.value, "onUpdate:open": (next: boolean) => (open.value = next) }),
  });
  const pinia = createPinia();
  vueApp.use(pinia).use(PiniaColada).mount(node("root"));
  unmount = () => vueApp.unmount();
  await vi.advanceTimersByTimeAsync(0);
  const input = () => descendants(body).find((element) => element.type === "input")!;
  const options = () => descendants(body).filter((element) => element.props["role"] === "option");
  const wait = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    await nextTick();
  };
  return {
    wait,
    preferences: () => usePreferencesStore(pinia),
    options: () => options().map((element) => textOf(element)),
    selected: () => textOf(options().find((element) => element.props["aria-selected"] === true) ?? node("none")),
    active: () => input().props["aria-activedescendant"],
    status: () =>
      descendants(body)
        .filter((element) => element.props["role"] === "status")
        .map((element) => textOf(element).trim()),
    async type(value: string) {
      input().value = value;
      input().listeners["input"]!({ target: input() });
      await wait();
    },
    async press(key: string) {
      (input().props["onKeydown"] as (event: unknown) => void)({ key, preventDefault: () => undefined });
      await wait();
    },
    async answer(term: string) {
      answers.get(term)!();
      await wait();
      await wait();
    },
  };
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  answers.clear();
  answerPages = noPages;
  app.push.mockReset();
  app.openSessionDetail.mockReset();
  app.openFromSearch.mockReset();
  vi.useFakeTimers();
  // After useFakeTimers, so the palette's debounce runs on the fake clock.
  vi.stubGlobal("window", { setTimeout, clearTimeout });
  vi.stubGlobal("fetch", vi.fn(respond));
});

afterEach(() => {
  unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The palette with the results of "alpha" on screen and the first of them selected. */
async function showingAlpha() {
  const palette = await mountPalette();
  await palette.type("alpha");
  await palette.wait(200);
  await palette.answer("alpha");
  expect(palette.selected()).toContain("Result 1 for alpha");
  return palette;
}

describe("CommandPalette while the term changes", () => {
  it.each([
    ["inside the debounce", 0],
    ["sent and not answered", 200],
  ])("lists no earlier result and ignores Enter %s", async (_name, ms) => {
    const palette = await showingAlpha();

    await palette.type("bravo");
    await palette.wait(ms);
    await palette.press("Enter");

    expect(app.openSessionDetail).not.toHaveBeenCalled();
    expect(open.value).toBe(true);
    expect(palette.options()).toEqual([]);
    expect(palette.active()).toBeUndefined();
    expect(palette.status()).toEqual([t("palette.searching")]);
  });

  it("selects the first new result and opens it", async () => {
    const palette = await showingAlpha();
    await palette.press("ArrowDown");

    await palette.type("bravo");
    await palette.wait(200);
    await palette.answer("bravo");

    expect(palette.selected()).toContain("Result 1 for bravo");
    expect(palette.active()).toBe("palette-session-bravo-1");
    expect(palette.status()).toEqual([]);
    await palette.press("Enter");
    expect(app.openSessionDetail).toHaveBeenCalledWith("bravo-1");
  });

  it("keeps the current results when an earlier term answers late", async () => {
    const palette = await mountPalette();
    await palette.type("alpha");
    await palette.wait(200);
    await palette.type("bravo");
    await palette.wait(200);
    await palette.answer("bravo");

    await palette.answer("alpha");

    expect(palette.options().join()).not.toContain("alpha");
    expect(palette.active()).toBe("palette-session-bravo-1");
  });

  it("keeps the results for a term that only gains a trailing space", async () => {
    const palette = await showingAlpha();
    await palette.type("alpha ");
    expect(palette.selected()).toContain("Result 1 for alpha");
    expect(palette.status()).toEqual([]);
  });

  it("opens a matching page at once, without waiting for the search", async () => {
    const palette = await showingAlpha();

    await palette.type(t("nav.workReports"));
    expect(palette.status()).toEqual([t("palette.searching")]);
    await palette.press("Enter");

    expect(app.push).toHaveBeenCalledOnce();
    expect(open.value).toBe(false);
  });

  it("stays on the item chosen before the results arrived", async () => {
    const palette = await mountPalette();
    // Matches both preference entries' keywords, so there is something to move between.
    await palette.type("th");
    await palette.press("ArrowDown");
    const chosen = palette.selected();
    expect(chosen).not.toBe(palette.options()[0]);

    await palette.wait(200);
    await palette.answer("th");

    expect(palette.selected()).toBe(chosen);
  });

  it("keeps the selected item when an entry appears above it", async () => {
    const palette = await mountPalette();
    palette.preferences().theme = "system";
    await palette.wait();
    // The last entry is the language one; "follow the system theme" is inserted before it.
    const count = palette.options().length;
    for (let step = 0; step < count; step += 1) await palette.press("ArrowDown");
    const chosen = palette.selected();

    palette.preferences().theme = "dark";
    await palette.wait();

    expect(palette.options()).toHaveLength(count + 1);
    expect(palette.selected()).toBe(chosen);
  });

  it("says nothing matched only once the search has answered", async () => {
    const palette = await mountPalette();
    await palette.type("zz");
    expect(palette.status()).toEqual([t("palette.searching")]);
  });
});

describe("CommandPalette with Knowledge pages", () => {
  const section = { index: 2, heading: "Ropes", headingUnique: true, excerpt: "…coil the spare rope…" };
  const found = (title: string, titleMatched = false) => ({
    pageId: `page-${title}`,
    projectId: "project-1",
    projectName: "Harbour",
    title,
    version: 4,
    titleMatched,
    sections: [section],
  });
  const answer = (items: unknown[], completeness: unknown = { state: "complete" }) =>
    Response.json({ outcome: "knowledge_page_search", items, completeness });

  async function search(term: string) {
    const palette = await mountPalette();
    await palette.type(term);
    await palette.wait(200);
    return palette;
  }

  it("asks only after Session and Knowledge search have answered, then lists the pages after them", async () => {
    const asked = vi.fn(() => answer([found("Notes", true)]));
    answerPages = asked;
    const palette = await search("rope");
    expect(asked).not.toHaveBeenCalled();

    await palette.answer("rope");
    await palette.wait();

    expect(asked).toHaveBeenCalledOnce();
    const rows = palette.options();
    expect(rows.map((row) => row.replace(/\s+/g, ""))).toEqual([
      expect.stringContaining("Result1"),
      expect.stringContaining("Result2"),
      "NotesHarbour",
      "Notes›RopesHarbour·…coilthesparerope…",
    ]);
    expect(palette.status()).toEqual([]);
  });

  it("hands the chosen section to the page store and goes to the page in its project", async () => {
    answerPages = () => answer([found("Notes")]);
    const palette = await search("rope");
    await palette.answer("rope");
    await palette.wait();
    await palette.press("ArrowDown");
    await palette.press("ArrowDown");
    await palette.press("Enter");

    expect(app.openFromSearch).toHaveBeenCalledExactlyOnceWith("page-Notes", { ...section, version: 4 });
    expect(app.push).toHaveBeenCalledExactlyOnceWith({
      name: "knowledge",
      params: { tab: "pages" },
      query: { project: "project-1", knowledgePage: "page-Notes" },
    });
  });

  it("shows only the later of two quick searches, though the earlier one answers last", async () => {
    let releaseAlpha = (_response: Response): void => undefined;
    answerPages = (url) =>
      url.searchParams.get("q") === "alpha"
        ? new Promise<Response>((resolve) => (releaseAlpha = resolve))
        : answer([found("bravo page")]);
    const palette = await search("alpha");
    await palette.answer("alpha");
    await palette.type("bravo");
    await palette.wait(200);
    await palette.answer("bravo");
    await palette.wait();

    releaseAlpha(answer([found("alpha page")]));
    await palette.wait();

    expect(palette.options().join()).toContain("bravo page");
    expect(palette.options().join()).not.toContain("alpha page");
  });

  it.each([
    ["has not answered", () => new Promise<Response>(() => undefined), "palette.searchingKnowledgePages"],
    ["failed", () => Response.json({ error: "boom" }, { status: 500 }), "palette.knowledgePagesFailed"],
    ["stopped early", () => answer([], { state: "partial", reason: "work_budget" }), "palette.knowledgePagesPartial"],
  ] as const)("says the page search %s and keeps the other results", async (_name, respondPages, message) => {
    answerPages = respondPages;
    const palette = await search("rope");
    await palette.answer("rope");
    await palette.wait();

    expect(palette.status()).toEqual([t(message)]);
    expect(palette.options()).toHaveLength(2);
  });
});
