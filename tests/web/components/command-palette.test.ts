import { PiniaColada, useQueryCache } from "@pinia/colada";
import { createPinia } from "pinia";
import { createRenderer, h, nextTick, ref, type RendererOptions } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import CommandPalette from "../../../apps/web/src/components/domain/CommandPalette.vue";
import { queryKeys } from "../../../apps/web/src/stores/query-keys";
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
    // As in a browser, a node that is already somewhere moves.
    const before = child.parent?.children;
    if (before?.includes(child)) before.splice(before.indexOf(child), 1);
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
let positions = [1, 2];

/** What the Knowledge page search answers for each request; by default it finds nothing at once. */
let answerPages: (url: URL) => Response | Promise<Response> = noPages;

/** What Session or Knowledge search answers at once, in place of the answers below. */
const instead = new Map<string, () => Response>();

function noPages(): Response {
  return Response.json({ outcome: "knowledge_page_search", items: [], completeness: { state: "complete" } });
}

/** Session search answers only when the test lets it; Knowledge search finds nothing at once. */
function respond(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), "http://localhost");
  const term = url.searchParams.get("q")!;
  if (url.pathname === "/api/knowledge-pages/search") return Promise.resolve(answerPages(url));
  const replaced = instead.get(url.pathname);
  if (replaced) return Promise.resolve(replaced());
  if (url.pathname === "/api/knowledge") {
    return Promise.resolve(Response.json({ outcome: "knowledge", items: [] }));
  }
  return new Promise((resolve) => {
    answers.set(term, () =>
      resolve(
        Response.json({
          items: positions.map((n) => ({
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

const sourceFailed = (source: string): string => t("palette.sourceFailed", { source });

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
    refetch: async () => {
      void useQueryCache(pinia).invalidateQueries({ key: queryKeys.commandPalette.search });
      await wait();
    },
    refetchPages: async () => {
      void useQueryCache(pinia).invalidateQueries({ key: queryKeys.commandPalette.pageSearch });
      await wait();
    },
    options: () => options().map((element) => textOf(element)),
    selected: () => textOf(options().find((element) => element.props["aria-selected"] === true) ?? node("none")),
    active: () => input().props["aria-activedescendant"],
    /** Moves the mouse over the row at `index`. */
    async point(index: number) {
      (options()[index]!.props["onMousemove"] as () => void)();
      await wait();
    },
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
  positions = [1, 2];
  answerPages = noPages;
  instead.clear();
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
    // Matches several pages, so there is something to move between before the search answers.
    await palette.type("wo");
    await palette.press("ArrowDown");
    const chosen = palette.selected();
    expect(chosen).not.toBe(palette.options()[0]);

    await palette.wait(200);
    await palette.answer("wo");

    expect(palette.selected()).toBe(chosen);
  });

  it("keeps the selected item when an entry appears above it", async () => {
    const palette = await showingAlpha();
    await palette.press("ArrowDown");
    const chosen = palette.selected();
    const count = palette.options().length;

    positions = [0, 1, 2];
    await palette.refetch();
    await palette.answer("alpha");

    expect(palette.options()).toHaveLength(count + 1);
    expect(palette.options()[0]).toContain("Result 0 for alpha");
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

  /** The page rows and what is said under the list once every source has answered. */
  async function pageRows(items: unknown[], extra: object = {}) {
    const completeness = { state: "complete" };
    answerPages = () => Response.json({ outcome: "knowledge_page_search", items, completeness, ...extra });
    const palette = await search("rope");
    await palette.answer("rope");
    await palette.wait();
    return { rows: palette.options().slice(2), status: palette.status() };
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

  it("says how many pages and sections are not listed, and marks the page with a source to check", async () => {
    const two = [section, { ...section, index: 3, heading: "Lights" }];
    const mark = t("knowledge.sourcesNeedChecking");
    const more = t("palette.moreSections", { count: 3 });
    const { rows, status } = await pageRows(
      [
        { ...found("Notes"), sections: two, moreSections: 3, needsReview: true },
        { ...found("Plain"), sections: two },
      ],
      { morePages: 4 },
    );

    // The page's first row carries the mark and its last one the count.
    expect(rows.map((row) => [row.includes(mark), row.includes(more)])).toEqual([
      [true, false],
      [false, true],
      [false, false],
      [false, false],
    ]);
    expect(status).toEqual([t("palette.moreKnowledgePages", { count: 4 })]);
  });

  it("marks the row of a page whose title alone matched, and counts nothing that is not missing", async () => {
    const { rows, status } = await pageRows([{ ...found("Notes", true), sections: [], needsReview: true }]);
    expect(rows).toEqual([expect.stringContaining(t("knowledge.sourcesNeedChecking"))]);
    expect(status).toEqual([]);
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
    ["has not answered", () => new Promise<Response>(() => undefined), () => t("palette.searchingKnowledgePages")],
    ["failed", () => Response.json({ error: "boom" }, { status: 500 }), () => sourceFailed(t("common.knowledgePages"))],
    [
      "stopped early",
      () => answer([], { state: "partial", reason: "work_budget" }),
      () => t("palette.knowledgePagesPartial"),
    ],
  ] as const)("says the page search %s and keeps the other results", async (_name, respondPages, message) => {
    answerPages = respondPages;
    const palette = await search("rope");
    await palette.answer("rope");
    await palette.wait();

    expect(palette.status()).toEqual([message()]);
    expect(palette.options()).toHaveLength(2);
  });
});

describe("what is said when a source could not search everything", () => {
  const SOURCES = [
    ["Session", "/api/sessions", "sessions"],
    ["Knowledge", "/api/knowledge", "knowledge"],
  ] as const;
  const found = (outcome: string, items: unknown[], extra = {}) =>
    Response.json({ outcome, items, pageInfo: {}, ...extra });
  const none = (): void => SOURCES.forEach(([, path, outcome]) => instead.set(path, () => found(outcome, [])));

  /** A term no page or preference matches. */
  async function searched() {
    const palette = await mountPalette();
    await palette.type("zzqx");
    await palette.wait(200);
    await palette.wait();
    return palette;
  }

  it("says no item matches when every source searched everything and found nothing", async () => {
    none();
    expect((await searched()).status()).toEqual([t("palette.noMatchingItems")]);
  });

  it.each(SOURCES)("names %s when its search failed", async (source, path) => {
    none();
    instead.set(path, () => Response.json({ error: "boom" }, { status: 500 }));
    expect((await searched()).status()).toEqual([sourceFailed(source)]);
  });

  it("keeps what one source found when the other failed", async () => {
    none();
    instead.set("/api/sessions", () => Response.json({ error: "boom" }, { status: 500 }));
    instead.set("/api/knowledge", () => found("knowledge", [{ id: "k1", projectId: "p1", title: "Kept" }]));
    const palette = await searched();
    expect(palette.options().join()).toContain("Kept");
    expect(palette.status()).toEqual([sourceFailed("Session")]);
  });
});

describe("CommandPalette when a page changes under the chosen section", () => {
  type Listed = { heading: string; index: number; headingUnique?: boolean };
  let version: number;

  const pageOf = (sections: Listed[]) => ({
    pageId: "harbour",
    projectId: "project-1",
    projectName: "Harbour",
    title: "Notes",
    version,
    titleMatched: false,
    sections: sections.map((section) => ({ headingUnique: true, excerpt: "rope", ...section })),
  });
  const list = (sections: Listed[]) => {
    answerPages = () =>
      Response.json({
        outcome: "knowledge_page_search",
        items: [pageOf(sections)],
        completeness: { state: "complete" },
      });
  };

  /** The palette with only the sections of one page listed. */
  async function showing(sections: Listed[]) {
    version = 1;
    positions = [];
    list(sections);
    const palette = await mountPalette();
    await palette.type("rope");
    await palette.wait(200);
    await palette.answer("rope");
    await palette.wait();
    expect(palette.options()).toHaveLength(sections.length);
    return {
      ...palette,
      async change(next: Listed[]) {
        version += 1;
        list(next);
        await palette.refetchPages();
        await palette.wait();
        expect(palette.options()).toHaveLength(next.length);
      },
    };
  }
  const opened = () => app.openFromSearch.mock.calls.map(([, section]) => (section as Listed).index);

  const FENDERS = { heading: "Fenders", index: 0 };
  const WINTER = { heading: "Winter", index: 1 };

  it.each([
    [
      "a section is put before it",
      [
        { heading: "Anchors", index: 0 },
        { ...FENDERS, index: 1 },
        { ...WINTER, index: 2 },
      ],
      2,
    ],
    [
      "the sections trade places",
      [
        { ...WINTER, index: 0 },
        { ...FENDERS, index: 1 },
      ],
      0,
    ],
  ])("stays on that section when %s", async (_name, next, index) => {
    const palette = await showing([FENDERS, WINTER]);
    await palette.press("ArrowDown");

    await palette.change(next);

    expect(palette.selected()).toContain("Winter");
    await palette.press("Enter");
    expect(opened()).toEqual([index]);
  });

  it("stays on the section the mouse chose, the first one too", async () => {
    const palette = await showing([FENDERS, WINTER]);
    await palette.point(0);

    await palette.change([
      { ...WINTER, index: 0 },
      { ...FENDERS, index: 1 },
    ]);

    expect(palette.selected()).toContain("Fenders");
  });

  it("selects nothing once the chosen section is gone, and the arrows go on from where it was", async () => {
    const [A, B, C, D] = ["A", "B", "C", "D"].map((heading, index) => ({ heading, index }));
    for (const [key, expected] of [
      ["ArrowDown", "› D"],
      ["ArrowUp", "› B"],
    ] as const) {
      const palette = await showing([A!, B!, C!, D!]);
      await palette.press("ArrowDown");
      await palette.press("ArrowDown");

      await palette.change([A!, B!, { ...D!, index: 2 }]);

      expect(palette.selected()).toBe("");
      expect(palette.active()).toBeUndefined();
      await palette.press("Enter");
      expect(opened()).toEqual([]);
      expect(open.value).toBe(true);
      await palette.press(key);
      expect(palette.selected()).toContain(expected);
      unmount();
    }
  });

  it("selects the last row with an arrow when the chosen section was the last", async () => {
    const palette = await showing([FENDERS, WINTER]);
    await palette.press("ArrowDown");
    await palette.change([FENDERS]);
    expect(palette.selected()).toBe("");
    await palette.press("ArrowDown");
    expect(palette.selected()).toContain("Fenders");
  });

  it("knows a section whose heading is there twice by its place in that version only", async () => {
    const twice = [
      { heading: "Winter", index: 0, headingUnique: false },
      { heading: "Winter", index: 1, headingUnique: false },
    ];
    const palette = await showing(twice);
    await palette.press("ArrowDown");
    await palette.refetchPages();
    expect(palette.active()).toBeDefined();
    await palette.press("ArrowUp");
    await palette.press("ArrowDown");

    await palette.change(twice);

    expect(palette.selected()).toBe("");
    await palette.press("Enter");
    expect(opened()).toEqual([]);
  });

  it("does not take one of two equal headings for the section chosen while it was the only one", async () => {
    const palette = await showing([FENDERS, WINTER]);
    await palette.press("ArrowDown");
    await palette.change([
      { ...WINTER, index: 0, headingUnique: false },
      { ...WINTER, index: 1, headingUnique: false },
    ]);
    expect(palette.selected()).toBe("");
  });

  it("selects the first row when nothing was chosen, and again after the term changes", async () => {
    const palette = await showing([FENDERS, WINTER]);
    await palette.change([WINTER]);
    expect(palette.selected()).toContain("Winter");

    await palette.press("ArrowDown");
    await palette.change([FENDERS]);
    expect(palette.selected()).toBe("");
    await palette.type("rope ");
    expect(palette.selected()).toContain("Fenders");
  });
});
