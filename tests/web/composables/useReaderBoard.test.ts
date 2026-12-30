import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import { useReaderBoard } from "../../../apps/web/src/composables/useReaderBoard.js";
import { keyHints } from "../../../apps/web/src/composables/useShellKeys.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { mountComposable } from "../helpers/mount-composable.js";
import { openSession, sessionDetailResponder } from "../helpers/open-session.js";
import { FakeElement, stubWindow } from "../helpers/fake-window.js";

let harness: ReturnType<typeof createStoreHarness>;
let unmount: (() => void) | undefined;

function board(options: { wide?: boolean; readable?: boolean } = {}) {
  harness = createStoreHarness(sessionDetailResponder);
  const dom = stubWindow({ wide: options.wide });
  const step = vi.fn<(by: number) => void>();
  const row = new FakeElement();
  const list = ref(new FakeElement([], { '[aria-current="true"]': row }) as unknown as HTMLElement);
  const reader = new FakeElement();
  const main = new FakeElement();
  const content = ref<HTMLElement | null>(null);
  const element = new FakeElement([], {
    ".workbench__reader": reader,
    ".workbench__main": main,
  }) as unknown as HTMLElement;
  const component = mountComposable(() =>
    useReaderBoard({ content, list, step, readable: () => options.readable ?? true }),
  );
  unmount = component.unmount;
  return { dom, step, row, reader, main, content, element, api: component.result };
}

afterEach(async () => {
  unmount?.();
  unmount = undefined;
  await harness.cleanup();
});

describe("useReaderBoard keys", () => {
  it("steps with J and K and lists the keys while there is something to read", () => {
    const { dom, step } = board();
    expect(keyHints.value).toEqual(["step", "read", "back", "search"]);
    expect(dom.press("j").preventDefault).toHaveBeenCalled();
    dom.press("k");
    expect(step.mock.calls).toEqual([[1], [-1]]);
  });

  it("lists no keys while the list holds nothing to read", () => {
    board({ readable: false });
    expect(keyHints.value).toEqual(["search"]);
  });

  it("leaves J to a field, a modified key, a modal and an open side panel", () => {
    const { dom, step } = board();
    dom.press("j", { target: new FakeElement(["textarea"]) });
    dom.press("j", { metaKey: true });
    dom.document.querySelector.mockReturnValue(new FakeElement());
    dom.press("j");
    expect(step).not.toHaveBeenCalled();
  });

  it("returns from the reader to the chosen row with Escape, on a narrow screen only while reading", async () => {
    const { dom, api, row } = board({ wide: false });
    expect(dom.press("Escape").preventDefault).not.toHaveBeenCalled();
    api.reading.value = true;
    dom.press("Escape");
    await nextTick();
    expect(api.reading.value).toBe(false);
    expect(row.focus).toHaveBeenCalled();
  });

  it("on a wide screen Escape goes back only from inside the reader", async () => {
    const { dom, row } = board();
    dom.press("Escape", { target: new FakeElement() });
    await nextTick();
    expect(row.focus).not.toHaveBeenCalled();
    dom.press("Escape", { target: new FakeElement([".workbench__reader"]) });
    await nextTick();
    expect(row.focus).toHaveBeenCalled();
  });
});

describe("useReaderBoard reading", () => {
  it("starts a newly chosen record at the top of both columns", () => {
    const { api, content, element, reader, main } = board();
    content.value = element;
    api.toTop();
    expect(main.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(reader.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("moves focus on to the record for a row opened by keyboard, not by click", async () => {
    const { api, content, element, main } = board();
    content.value = element;
    await api.enter({ detail: 1 } as MouseEvent);
    expect(main.focus).not.toHaveBeenCalled();
    await api.enter({ detail: 0 } as MouseEvent);
    expect(main.focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("opens the whole Session and returns focus to the control that opened it once it closes", async () => {
    const { api } = board();
    const sessions = useSessionsStore();
    const open = vi.spyOn(sessions, "openSessionDetail").mockResolvedValue("shown");
    const opener = new FakeElement();
    api.openSession("s-1", "Failed.", opener as unknown as HTMLElement);
    expect(open).toHaveBeenCalledWith("s-1", { failureMessage: "Failed." });
    open.mockRestore();
    await openSession("s-1");
    await nextTick();
    expect(opener.focus).not.toHaveBeenCalled();
    sessions.dismissSessionDetail();
    await nextTick();
    expect(opener.focus).toHaveBeenCalled();
  });

  it("puts the side column beside the record only when the reader is wide enough, and keeps it while hidden", async () => {
    let measure!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(run: () => void) {
          measure = run;
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const { api, content, element, reader } = board();
    content.value = element;
    await nextTick();
    reader.clientWidth = 899;
    measure();
    expect(api.beside.value).toBe(false);
    reader.clientWidth = 900;
    measure();
    expect(api.beside.value).toBe(true);
    reader.clientWidth = 0;
    measure();
    expect(api.beside.value).toBe(true);
    unmount!();
    unmount = undefined;
    expect(disconnect).toHaveBeenCalled();
  });
});
