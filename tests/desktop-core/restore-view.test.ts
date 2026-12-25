import { describe, expect, it, vi } from "vitest";
import { restoreMessages } from "../../packages/desktop-core/src/shell/restore-i18n.js";

interface Node {
  readonly id?: string;
  readonly text?: string;
  readonly children?: readonly Node[];
  readonly dataset: { id?: string };
  readonly onClick?: () => void;
}

vi.mock("../../apps/desktop/src/renderer/repair/dom.js", () => {
  const node = (extra: object = {}) => ({ dataset: {}, setAttribute: () => undefined, ...extra });
  return {
    element: (_tag: string, options: { text?: string } = {}, children: unknown[] = []) =>
      node({ text: options.text, children }),
    section: (_heading: string, ...children: unknown[]) => node({ children }),
    actions: (...children: unknown[]) => node({ children }),
    facts: () => node(),
    path: (text: string) => node({ text }),
    hint: (text: string) => node({ text }),
    button: (label: string, id: string, _enabled: boolean, onClick: () => void) => node({ text: label, id, onClick }),
  };
});

const { restoreSection, setRestoreComparing } = await import("../../apps/desktop/src/renderer/repair/restore-view.js");

const flatten = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...flatten((node.children ?? []).filter((child) => typeof child === "object"))]);

describe("the restore card while a backup is compared", () => {
  it("says so and offers to cancel, only for as long as the comparison runs", () => {
    const restoreCancelCompare = vi.fn(async () => ({ ok: true }));
    const host = {
      api: { restoreCancelCompare, restoreList: async () => ({ ok: false, reason: "failed" }) },
      text: restoreMessages("en"),
      locale: "en",
      pageBusy: false,
      rerender: () => undefined,
      refresh: () => undefined,
    } as unknown as Parameters<typeof restoreSection>[0];
    const render = () => flatten([restoreSection(host) as unknown as Node]);
    const cancel = () => render().find((node) => node.id === "restore-cancel-compare");

    expect(cancel()).toBeUndefined();
    setRestoreComparing(true);
    expect(render().find((node) => node.dataset.id === "restore-comparing")?.text).toBe(
      restoreMessages("en").comparing,
    );
    cancel()?.onClick?.();
    expect(restoreCancelCompare).toHaveBeenCalledOnce();
    setRestoreComparing(false);
    expect(cancel()).toBeUndefined();
  });
});
