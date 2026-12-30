import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { useFirstNewRow } from "../../../apps/web/src/composables/useFirstNewRow.js";

afterEach(() => vi.unstubAllGlobals());

/** `focused` is where the reader's focus is: on the page, on the button that loads more, or somewhere of their own. */
function setup(focused: "page" | "button" | "elsewhere" = "button") {
  const body = {};
  const element = { closest: (selector: string) => (focused === "button" && selector === ".ui-load-more" ? {} : null) };
  vi.stubGlobal("document", { body, activeElement: focused === "page" ? body : element });
  const ids = ref(["a", "b"]);
  const focusRow = vi.fn();
  return { ids, focusRow, ...useFirstNewRow(() => ids.value, focusRow) };
}

describe("useFirstNewRow", () => {
  it.each(["page", "button"] as const)("focuses the first new row with focus on the %s", async (focused) => {
    const { ids, focusRow, expect: expectRows } = setup(focused);
    expectRows();
    ids.value = ["a", "b", "c", "d"];
    await nextTick();
    expect(focusRow.mock.calls).toEqual([["c"]]);
    ids.value = ["a", "b", "c", "d", "e"];
    await nextTick();
    expect(focusRow).toHaveBeenCalledTimes(1);
  });

  it("takes a record that came in at the top for no new row, and waits on", async () => {
    const { ids, focusRow, expect: expectRows } = setup();
    expectRows();
    ids.value = ["new", "a", "b"];
    await nextTick();
    expect(focusRow).not.toHaveBeenCalled();
    ids.value = ["new", "a", "b", "c"];
    await nextTick();
    expect(focusRow.mock.calls).toEqual([["c"]]);
  });

  it("leaves a reader who went elsewhere, a refresh nobody asked for, and another list alone", async () => {
    const elsewhere = setup("elsewhere");
    elsewhere.expect();
    elsewhere.ids.value = ["a", "b", "c"];
    await nextTick();
    expect(elsewhere.focusRow).not.toHaveBeenCalled();

    const { ids, focusRow, expect: expectRows } = setup();
    ids.value = ["a", "b", "c"];
    await nextTick();
    expectRows();
    ids.value = ["x", "y"];
    await nextTick();
    expect(focusRow).not.toHaveBeenCalled();
  });
});
