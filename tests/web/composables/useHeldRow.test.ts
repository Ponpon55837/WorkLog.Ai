import { defineComponent, h, nextTick, onBeforeUpdate, ref, type Ref } from "vue";
import { describe, expect, it } from "vitest";
import { useHeldRow } from "../../../apps/web/src/composables/useHeldRow.js";
import { descendants, hostRenderer, type HostNode } from "../helpers/host-renderer.js";

const SCROLLER_TOP = 100;
const ROW_HEIGHT = 40;

/**
 * Rows of one height under each other in a scroller, each where a browser would draw it. `browserMoves` is how far the
 * browser itself scrolls while the rows change; WebKit may leave that out, and so does this by default.
 */
function setup(options: { scrollTop: number; browserMoves?: number; list?: "missing" | "outside a scroller" }) {
  const rows = ref(["a", "b", "c", "d", "e"]);
  const scroller = { scrollTop: options.scrollTop, getBoundingClientRect: () => ({ top: SCROLLER_TOP }) };
  const root: HostNode = { type: "root", props: {}, children: [] };
  const drawnRows = () => descendants(root).filter((node) => "data-row" in node.props);
  const elementOf = (node: HostNode) => ({
    get isConnected() {
      return drawnRows().includes(node);
    },
    // A row that left the page has no place, which a browser reports as zero.
    getBoundingClientRect() {
      const index = drawnRows().indexOf(node);
      return { top: index < 0 ? 0 : SCROLLER_TOP + index * ROW_HEIGHT - scroller.scrollTop };
    },
  });
  const list = {
    closest: (selector: string) => (selector === ".scroller" && !options.list ? scroller : null),
    querySelectorAll: (selector: string) => (selector === "[data-row]" ? drawnRows().map(elementOf) : []),
  };
  const component = defineComponent(() => {
    useHeldRow(ref(options.list === "missing" ? null : list) as unknown as Ref<HTMLElement | null>, ".scroller");
    onBeforeUpdate(() => {
      scroller.scrollTop += options.browserMoves ?? 0;
    });
    return () => h("ul", [h("li", "heading"), ...rows.value.map((id) => h("li", { key: id, "data-row": id }))]);
  });
  hostRenderer.createApp(component).mount(root);
  const show = async (ids: string[]) => {
    rows.value = ids;
    await nextTick();
  };
  return { scroller, show };
}

describe("useHeldRow", () => {
  // With 100 px scrolled, a and b are out of view, c is cut off by the edge and d is the first whole row.
  it.each([
    ["rows come in above it", ["x", "y", "a", "b", "c", "d", "e"], 180],
    ["a row above it leaves", ["b", "c", "d", "e"], 60],
    ["a row comes in right above it, below the one cut off", ["a", "b", "c", "x", "d", "e"], 140],
    ["rows come in below it", ["a", "b", "c", "d", "x", "e"], 100],
  ])("keeps the first whole row in view where it is when %s", async (_change, ids, scrollTop) => {
    const { scroller, show } = setup({ scrollTop: 100 });
    await show(ids);
    expect(scroller.scrollTop).toBe(scrollTop);
  });

  it.each([
    ["has moved it already", 40, 140],
    ["has moved it to between two pixels", 40.5, 140.5],
    ["has moved it a whole pixel too far", 41, 140],
  ])("leaves only a real move to make up for when the browser %s", async (_case, browserMoves, scrollTop) => {
    const { scroller, show } = setup({ scrollTop: 100, browserMoves });
    await show(["x", "a", "b", "c", "d", "e"]);
    expect(scroller.scrollTop).toBe(scrollTop);
  });

  it("shows what is new in a list at its start, also after it held a row", async () => {
    const { scroller, show } = setup({ scrollTop: 100 });
    await show(["x", "a", "b", "c", "d", "e"]);
    expect(scroller.scrollTop).toBe(140);
    scroller.scrollTop = 0;
    await show(["y", "x", "a", "b", "c", "d", "e"]);
    expect(scroller.scrollTop).toBe(0);
  });

  it("stays where it is when the row it held leaves the list", async () => {
    const { scroller, show } = setup({ scrollTop: 100 });
    await show(["x", "a", "b", "c", "e"]);
    expect(scroller.scrollTop).toBe(100);
  });

  it.each(["missing", "outside a scroller"] as const)("scrolls nothing with the list %s", async (list) => {
    const { scroller, show } = setup({ scrollTop: 100, list });
    await show(["x", "a", "b", "c", "d", "e"]);
    expect(scroller.scrollTop).toBe(100);
  });
});
