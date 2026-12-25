import { createPinia } from "pinia";
import { createRenderer, h, nextTick, ref, type RendererOptions } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import UiDateRangeMenu from "../../../apps/web/src/components/ui/UiDateRangeMenu.vue";
import type { DateRange } from "../../../apps/web/src/components/ui/types";
import { loadCatalog, locale, t, type MessageKey } from "../../../apps/web/src/i18n/index.js";

type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
  getBoundingClientRect: () => { left: number; right: number; top: number; bottom: number };
};

function node(type: string, text?: string): HostNode {
  const rect = () => ({ left: 0, right: 0, top: 0, bottom: 0 });
  return { type, props: {}, children: [], text, getBoundingClientRect: rect };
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

async function mountMenu() {
  body = node("body");
  const root = node("root");
  const model = ref<DateRange>({ from: "", to: "" });
  const app = hostRenderer.createApp({
    render: () =>
      h(UiDateRangeMenu, {
        modelValue: model.value,
        "onUpdate:modelValue": (next: DateRange) => (model.value = next),
      }),
  });
  app.use(createPinia()).mount(root);
  await nextTick();
  const trigger = () => descendants(root).find((element) => element.type === "button")!;
  const click = async (element: HostNode) => {
    (element.props["onClick"] as () => void)();
    await nextTick();
    await nextTick();
  };
  const preset = (key: MessageKey) =>
    descendants(body).find((element) => element.type === "button" && textOf(element).trim() === t(key))!;
  return {
    model,
    text: () => textOf(trigger()).trim(),
    open: () => click(trigger()),
    choose: (key: MessageKey) => click(preset(key)),
    unmount: () => app.unmount(),
  };
}

const presets: ReadonlyArray<readonly [MessageKey, DateRange]> = [
  ["common.today", { from: "2026-12-01", to: "2026-12-01" }],
  ["common.yesterday", { from: "2026-11-30", to: "2026-11-30" }],
  ["ui.last7Days", { from: "2026-11-25", to: "2026-12-01" }],
  ["common.thisMonth", { from: "2026-12-01", to: "2026-12-01" }],
];

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  const target = { addEventListener() {}, removeEventListener() {} };
  vi.stubGlobal("window", { ...target, innerWidth: 1024, innerHeight: 768 });
  vi.stubGlobal("document", target);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 30, 23, 55));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("UiDateRangeMenu presets across midnight", () => {
  it.each(presets)("applies the day of the click for %s", async (key, range) => {
    const menu = await mountMenu();
    await menu.open();
    await menu.open();
    // The clock jumps without running the midnight timer, as after a sleeping computer.
    vi.setSystemTime(new Date(2026, 11, 1, 0, 10));

    await menu.open();
    await menu.choose(key);
    expect(menu.model.value).toEqual(range);
    menu.unmount();
  });

  it.each(presets)("applies the day of the click in a menu left open, for %s", async (key, range) => {
    const menu = await mountMenu();
    await menu.open();
    vi.setSystemTime(new Date(2026, 11, 1, 0, 10));

    await menu.choose(key);
    expect(menu.model.value).toEqual(range);
    menu.unmount();
  });

  it("keeps an applied range and renames it when its day has passed", async () => {
    const menu = await mountMenu();
    await menu.open();
    await menu.choose("common.today");
    expect(menu.text()).toBe(t("common.today"));

    await vi.advanceTimersByTimeAsync(15 * 60_000);

    expect(menu.text()).toBe(t("common.yesterday"));
    expect(menu.model.value).toEqual({ from: "2026-11-30", to: "2026-11-30" });
    menu.unmount();
  });
});
