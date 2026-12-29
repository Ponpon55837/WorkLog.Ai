import { createRenderer, h, nextTick, shallowRef, toRaw, type RendererOptions } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import UiSidePanel from "../../../apps/web/src/components/ui/UiSidePanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const viewport = 1440;
/** A row 1000px wide whose panel ends 40px short of the window's right edge. */
const rowWidth = 1000;
const panelRight = 1400;

class HostNode {
  static focused: HostNode | undefined;
  props: Record<string, unknown> = {};
  children: HostNode[] = [];
  parent: HostNode | undefined;
  clientWidth = rowWidth;
  classList = { add: () => undefined, remove: () => undefined, toggle: () => undefined };
  constructor(
    readonly type: string,
    public text = "",
  ) {}
  getBoundingClientRect = () => ({ left: 0, right: panelRight, top: 0, bottom: 0 });
  focus(): void {
    HostNode.focused = this;
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((child) => child.contains(node));
  }
  offsetWidth = 640;
  getAttributeNames(): string[] {
    return [];
  }
  matches(): boolean {
    return false;
  }
  querySelector(): null {
    return null;
  }
  querySelectorAll(): HostNode[] {
    return [];
  }
}

let body: HostNode;

const renderer = createRenderer<HostNode, HostNode>({
  patchProp(element, key, _previous, next) {
    element.props[key] = next;
  },
  insert(child, parent, anchor) {
    remove(child);
    child.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(child);
    else parent.children.splice(index, 0, child);
  },
  remove,
  createElement: (type) => new HostNode(type),
  createText: (text) => new HostNode("#text", text),
  createComment: (text) => new HostNode("#comment", text),
  setText(element, text) {
    element.text = text;
  },
  setElementText(element, text) {
    element.children = [new HostNode("#text", text)];
  },
  parentNode: (child) => child.parent ?? null,
  nextSibling(child) {
    const siblings = child.parent?.children ?? [];
    return siblings[siblings.indexOf(child) + 1] ?? null;
  },
  querySelector: () => body,
} satisfies RendererOptions<HostNode, HostNode>);

function remove(child: HostNode): void {
  const siblings = child.parent?.children;
  const index = siblings ? siblings.indexOf(child) : -1;
  if (siblings && index >= 0) siblings.splice(index, 1);
  child.parent = undefined;
}

function find(element: HostNode, className: string): HostNode | undefined {
  if (
    String(element.props["class"] ?? "")
      .split(" ")
      .includes(className)
  )
    return element;
  for (const child of element.children) {
    const match = find(child, className);
    if (match) return match;
  }
  return undefined;
}

let stored: Map<string, string>;
let windowListeners: Map<string, (event: unknown) => void>;
let active: unknown;

async function mountPanel(widthAtOpen = rowWidth) {
  body = new HostNode("body");
  const row = new HostNode("row");
  row.clientWidth = widthAtOpen;
  const root = new HostNode("root");
  const dock = shallowRef<HostNode | null>(row);
  const app = renderer.createApp({
    render: () =>
      h(UiSidePanel, {
        open: true,
        label: "Reader",
        storageKey: "reader",
        dock: dock.value as unknown as HTMLElement | null,
      }),
  });
  app.mount(root);
  await nextTick();
  await nextTick();
  const panel = () => find(row, "ui-side-panel") ?? find(body, "ui-side-panel")!;
  const handle = () => find(panel(), "ui-side-panel__resize")!;
  const width = () => (panel().props["style"] as Record<string, string>)["--panel-width"];
  return {
    row,
    dock,
    panel,
    handle,
    width,
    backdrop: () => find(body, "ui-side-panel__backdrop"),
    async drag(clientX: number) {
      (handle().props["onPointerdown"] as (event: unknown) => void)({ preventDefault: () => undefined });
      windowListeners.get("pointermove")!({ clientX });
      windowListeners.get("pointerup")!({});
      await nextTick();
    },
    async key(key: string) {
      (handle().props["onKeydown"] as (event: unknown) => void)({ key, preventDefault: () => undefined });
      await nextTick();
    },
    unmount: () => app.unmount(),
  };
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  stored = new Map();
  windowListeners = new Map();
  HostNode.focused = undefined;
  active = undefined;
  vi.stubGlobal("HTMLElement", HostNode);
  // The overlay's slide never gets a frame here: its classes are not what these tests read.
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("window", {
    innerWidth: viewport,
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
    addEventListener: (type: string, run: (event: unknown) => void) => windowListeners.set(type, run),
    removeEventListener: (type: string) => windowListeners.delete(type),
  });
  vi.stubGlobal("document", {
    get body() {
      return body;
    },
    get activeElement() {
      return active ?? body;
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("UiSidePanel docked beside a list", () => {
  it("is a named region of the page, without a backdrop, a modal flag or a scroll lock", async () => {
    const panel = await mountPanel();

    expect(panel.panel().parent).toBe(panel.row);
    expect(panel.panel().props["role"]).toBe("region");
    expect(panel.panel().props["aria-label"]).toBe("Reader");
    expect(panel.panel().props["aria-modal"]).toBeUndefined();
    expect(panel.backdrop()).toBeUndefined();
    expect(panel.handle().props["aria-label"]).toBe(t("ui.resize", { label: "Reader" }));
    panel.unmount();
  });

  it("keeps the drag handle, measuring from its own right edge and leaving the list its room", async () => {
    const panel = await mountPanel();

    await panel.drag(panelRight - 500);
    expect(panel.width()).toBe("500px");
    expect(stored.get("wi.side-panel-width.reader")).toBe("500");
    // 1000px of row, 320px of list.
    await panel.drag(0);
    expect(panel.width()).toBe("680px");
    panel.unmount();
  });

  it("steps from the width on screen when the remembered one is wider than the row allows", async () => {
    stored.set("wi.side-panel-width.reader", "900");
    const panel = await mountPanel();

    expect(panel.handle().props["aria-valuenow"]).toBe(680);
    expect(stored.get("wi.side-panel-width.reader")).toBe("900");
    await panel.key("ArrowRight");
    expect(panel.width()).toBe("648px");
    panel.unmount();
  });

  it("gives a remembered width back once the row has settled", async () => {
    let resized = (): void => undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(run: () => void) {
          resized = run;
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    stored.set("wi.side-panel-width.reader", "660");
    // Opened while the row is still 64px narrower than it will be.
    const panel = await mountPanel(rowWidth - 64);
    expect(panel.width()).toBe("616px");

    panel.row.clientWidth = rowWidth;
    resized();
    await nextTick();
    expect(panel.width()).toBe("660px");
    expect(stored.get("wi.side-panel-width.reader")).toBe("660");
    panel.unmount();
  });

  it("takes the row's share until a width is picked, and gives it back on reset", async () => {
    const panel = await mountPanel();
    expect(panel.width()).toBeUndefined();

    await panel.key("ArrowRight");
    // From the 640px on screen, not from the default no one chose.
    expect(panel.width()).toBe("608px");
    expect(stored.get("wi.side-panel-width.reader")).toBe("608");
    await panel.key("Home");
    expect(panel.width()).toBeUndefined();
    expect(stored.has("wi.side-panel-width.reader")).toBe(false);
    panel.unmount();
  });

  it.each([
    ["the focus the move dropped", undefined],
    ["a focus left underneath it", new HostNode("button")],
  ])("covers the page when the dock goes away and takes %s", async (_case, elsewhere) => {
    const panel = await mountPanel();
    HostNode.focused = undefined;
    active = elsewhere;

    panel.dock.value = null;
    await nextTick();
    await nextTick();

    expect(panel.panel().parent).toBe(body);
    expect(panel.panel().props["role"]).toBe("dialog");
    expect(panel.panel().props["aria-modal"]).toBe("true");
    expect(panel.backdrop()).toBeDefined();
    // A ref holds a plain object through a reactive proxy, which a real element never gets.
    // Compared first: chai cannot print a stubbed element, so a failure would otherwise report its own crash.
    expect(toRaw(HostNode.focused) === panel.panel(), "the panel holds the focus").toBe(true);
    panel.unmount();
  });
});
