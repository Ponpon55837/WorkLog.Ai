import { createRenderer, h, nextTick, ref, toRaw, type RendererOptions } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Workbench from "../../../apps/web/src/components/layout/Workbench.vue";
import { useReaderDock } from "../../../apps/web/src/composables/useReaderDock.js";

class HostNode {
  props: Record<string, unknown> = {};
  children: HostNode[] = [];
  parent: HostNode | undefined;
  constructor(readonly type: string) {}
}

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
  createText: () => new HostNode("#text"),
  createComment: () => new HostNode("#comment"),
  setText: () => undefined,
  setElementText: () => undefined,
  parentNode: (child) => child.parent ?? null,
  nextSibling(child) {
    const siblings = child.parent?.children ?? [];
    return siblings[siblings.indexOf(child) + 1] ?? null;
  },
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

let resize: (matches: boolean) => void;
let startsWide: boolean;

beforeEach(() => {
  startsWide = true;
  vi.stubGlobal("window", {
    matchMedia: () => ({
      matches: startsWide,
      addEventListener: (_type: string, run: (event: { matches: boolean }) => void) => {
        resize = (matches) => run({ matches });
      },
      removeEventListener: () => undefined,
    }),
  });
});

afterEach(() => {
  useReaderDock().value = null;
  vi.unstubAllGlobals();
});

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
}

async function mount(props: { reading?: boolean; dockSession?: boolean } = {}, side = false) {
  const root = new HostNode("root");
  const reading = ref(props.reading ?? false);
  const app = renderer.createApp({
    render: () =>
      h(
        Workbench,
        { ...props, reading: reading.value },
        { default: () => [], reader: () => [], ...(side ? { side: () => [] } : {}) },
      ),
  });
  app.mount(root);
  await settle();
  return {
    reading,
    row: () => find(root, "workbench")!,
    list: () => find(root, "workbench__list"),
    reader: () => find(root, "workbench__reader"),
    columns: () => find(root, "workbench__columns"),
    unmount: () => app.unmount(),
  };
}

// A template ref hands a plain object through a read-only proxy, which a real element never gets.
const dockedRow = () => toRaw(useReaderDock().value) as unknown as HostNode | null;

describe("Workbench", () => {
  it("offers its row to an open record while there is room beside the list, and takes it back on leaving", async () => {
    const page = await mount();
    expect(dockedRow() === page.row()).toBe(true);

    resize(false);
    await settle();
    expect(dockedRow()).toBeNull();

    resize(true);
    await settle();
    expect(dockedRow() === page.row()).toBe(true);
    page.unmount();
    expect(dockedRow()).toBeNull();
  });

  it("shows one column at a time on a narrow screen", async () => {
    startsWide = false;
    const page = await mount();
    expect(page.list()).toBeDefined();
    expect(page.reader()).toBeUndefined();

    page.reading.value = true;
    await settle();
    expect(page.list()).toBeUndefined();
    expect(page.reader()).toBeDefined();
    expect(dockedRow()).toBeNull();
    page.unmount();
  });

  it("leaves the row alone on a page that docks a panel of its own", async () => {
    const page = await mount({ dockSession: false });
    expect(dockedRow()).toBeNull();
    page.unmount();
  });

  // The reader is the query container, so what its width lays out has to be a box inside it.
  it("stands the reader and its side column in a box inside the reader", async () => {
    const page = await mount({}, true);
    const columns = page.columns()!;
    expect(columns.parent === page.reader()).toBe(true);
    expect(columns.children.map((child) => child.props["class"]).filter(Boolean)).toEqual([
      "workbench__main",
      "workbench__side",
    ]);
    page.unmount();
  });
});
