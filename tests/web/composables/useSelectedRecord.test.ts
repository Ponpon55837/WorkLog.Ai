import { createRenderer, h, nextTick, ref, type RendererOptions } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSelectedRecord } from "../../../apps/web/src/composables/useSelectedRecord.js";

/** The composable only needs a component instance for its lifecycle hooks, so the host renders nothing. */
const renderer = createRenderer<object, object>({
  patchProp: () => undefined,
  insert: () => undefined,
  remove: () => undefined,
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => undefined,
  setElementText: () => undefined,
  parentNode: () => null,
  nextSibling: () => null,
} satisfies RendererOptions<object, object>);

let wide: boolean;
let keydown: (event: object) => void;
/** Runs between the capture and the bubble listeners, as a layer closing on the same key does. */
let meanwhile: () => void;
let blocked: boolean;

beforeEach(() => {
  wide = true;
  blocked = false;
  meanwhile = () => undefined;
  let capture: (event: object) => void = () => undefined;
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: wide, addEventListener: () => undefined, removeEventListener: () => undefined }),
    addEventListener: (_type: string, run: (event: object) => void, onCapture?: boolean) => {
      if (onCapture) capture = run;
      else
        keydown = (event) => {
          capture(event);
          meanwhile();
          run(event);
        };
    },
    removeEventListener: () => undefined,
  });
  vi.stubGlobal("document", {
    body: { classList: { contains: () => false } },
    querySelector: () => (blocked ? {} : null),
  });
});

afterEach(() => vi.unstubAllGlobals());

function mount(
  initial: string[] = ["a", "b", "c"],
  chosen = "",
  dropMissing = false,
  settled: (() => boolean) | undefined = undefined,
) {
  const ids = ref(initial);
  const chosenId = ref(chosen);
  const page = ref(1);
  let record!: ReturnType<typeof useSelectedRecord>;
  const app = renderer.createApp({
    setup() {
      record = useSelectedRecord({
        chosenId,
        ids: () => ids.value,
        scope: [page],
        rowAttribute: "data-id",
        dropMissing,
        settled,
      });
      return () => h("div");
    },
  });
  app.mount({});
  return { record, ids, chosenId, page };
}

function press(key: string, extra: object = {}): boolean {
  let prevented = false;
  keydown({ key, target: null, preventDefault: () => (prevented = true), ...extra });
  return prevented;
}

describe("useSelectedRecord", () => {
  it("shows the first record on a wide screen without naming it in the address", () => {
    const { record, chosenId } = mount();
    expect(record.shownId.value).toBe("a");
    expect(chosenId.value).toBe("");
  });

  it("keeps the shown record when a refetch puts a new one above it", async () => {
    const { record, ids } = mount();
    ids.value = ["new", "a", "b", "c"];
    await nextTick();
    expect(record.shownId.value).toBe("a");
    expect(record.index.value).toBe(1);
  });

  it("moves on from a held record that is no longer listed, only where the list holds every record", async () => {
    const every = mount(["a", "b"], "", true);
    const paged = mount(["a", "b"]);
    every.ids.value = ["b"];
    paged.ids.value = ["b"];
    await nextTick();
    await nextTick();
    expect(every.record.shownId.value).toBe("b");
    expect(paged.record.shownId.value).toBe("a");
  });

  it("starts from the first record again when the listed scope changes", async () => {
    const { record, ids, page } = mount();
    page.value = 2;
    ids.value = ["d", "e"];
    await nextTick();
    await nextTick();
    expect(record.shownId.value).toBe("d");
  });

  it("keeps the chosen record while the new scope lists it, and reads the first one once it does not", async () => {
    const { record, ids, chosenId, page } = mount();
    record.choose("b");
    page.value = 2;
    ids.value = ["d", "b"];
    await nextTick();
    expect([chosenId.value, record.shownId.value]).toEqual(["b", "b"]);

    page.value = 3;
    ids.value = ["d", "e"];
    await nextTick();
    expect([chosenId.value, record.shownId.value]).toEqual(["", "d"]);

    record.choose("e");
    page.value = 4;
    ids.value = [];
    await nextTick();
    expect([chosenId.value, record.shownId.value]).toEqual(["", ""]);
  });

  it("judges a record by the rows of the new scope, not by those left from the one before", async () => {
    const settled = ref(true);
    for (const pick of ["", "b"]) {
      const { record, ids, page } = mount(["a", "b"], "", false, () => settled.value);
      if (pick) record.choose(pick);
      settled.value = false;
      page.value = 2;
      await nextTick();
      expect(record.shownId.value).toBe(pick || "a");
      // A press on a row that is about to go.
      if (pick) record.choose("a");
      ids.value = ["d"];
      settled.value = true;
      await nextTick();
      expect(record.shownId.value).toBe("d");
    }
  });

  it("keeps a record an address names outside the list until the scope changes again", async () => {
    const { record, chosenId, page } = mount();
    record.choose("b");
    page.value = 2;
    chosenId.value = "unlisted";
    await nextTick();
    expect(record.shownId.value).toBe("unlisted");
    page.value = 3;
    await nextTick();
    expect(record.shownId.value).toBe("a");
  });

  it("shows nothing on a narrow screen until a record is chosen, and returns to the list", async () => {
    wide = false;
    const { record, chosenId } = mount();
    expect(record.shownId.value).toBe("");
    record.choose("b");
    expect(chosenId.value).toBe("b");
    await record.back();
    expect(chosenId.value).toBe("");
    expect(record.shownId.value).toBe("");
  });

  it("steps with J and K and stops at both ends", async () => {
    const { record, chosenId } = mount();
    expect(press("k")).toBe(true);
    await nextTick();
    expect(chosenId.value).toBe("");
    press("j");
    await nextTick();
    expect(chosenId.value).toBe("b");
    press("j");
    await nextTick();
    press("j");
    await nextTick();
    expect(record.shownId.value).toBe("c");
    expect(record.hasNext.value).toBe(false);
    expect(record.hasPrevious.value).toBe(true);
  });

  it("leaves the keys to an open layer and to shortcuts with a modifier", async () => {
    const { chosenId } = mount();
    expect(press("j", { ctrlKey: true })).toBe(false);
    blocked = true;
    expect(press("j")).toBe(false);
    expect(press("Escape")).toBe(false);
    await nextTick();
    expect(chosenId.value).toBe("");
  });

  it("does not act on the Escape that closed a layer before the page heard it", async () => {
    wide = false;
    const { record, chosenId } = mount();
    record.choose("b");
    blocked = true;
    meanwhile = () => (blocked = false);
    expect(press("Escape")).toBe(false);
    await nextTick();
    expect(chosenId.value).toBe("b");
  });

  it("shows nothing in place of a named record that cannot be opened, until one is picked", async () => {
    const { record, ids, chosenId } = mount(["a", "b"], "gone", true);
    record.refuse("Fictional reason");
    ids.value = ["a", "b", "c"];
    await nextTick();
    await nextTick();
    expect(chosenId.value).toBe("");
    expect(record.shownId.value).toBe("");
    expect(record.refusal.value).toBe("Fictional reason");
    press("j");
    await nextTick();
    expect(record.shownId.value).toBe("a");
    expect(record.refusal.value).toBe("");
  });

  it("forgets the refusal when the scope changes or another record is named", async () => {
    const { record, chosenId, page } = mount(["a", "b"], "gone");
    record.refuse("Fictional reason");
    page.value = 2;
    await nextTick();
    expect(record.shownId.value).toBe("a");

    record.refuse("Fictional reason");
    chosenId.value = "b";
    await nextTick();
    expect(record.refusal.value).toBe("");
    expect(record.shownId.value).toBe("b");
  });

  it("keeps a refusal that follows a change of scope in the same tick", async () => {
    const { record, page } = mount(["a", "b"], "gone");
    page.value = 2;
    record.refuse("Fictional reason");
    await nextTick();
    expect(record.shownId.value).toBe("");
  });

  it("takes the list to its top when the scope changes, and not when the list is read again", async () => {
    const { record, ids, page } = mount(["a", "b"]);
    const scrollTo = vi.fn();
    record.list.value = {
      closest: (selector: string) => (selector === ".workbench__body" ? { scrollTo } : null),
    } as unknown as HTMLElement;
    ids.value = ["new", "a", "b"];
    await nextTick();
    expect(scrollTo).not.toHaveBeenCalled();

    page.value = 2;
    // At once: the rows of the new scope may take a while, and a scroll made until then has to stay.
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0 });
  });
});
