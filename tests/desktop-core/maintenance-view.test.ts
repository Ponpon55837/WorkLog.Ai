import { describe, expect, it, vi } from "vitest";
import type { ViewContext } from "../../apps/desktop/src/renderer/repair/context.js";
import { maintenanceMessages } from "../../packages/desktop-core/src/shell/maintenance-i18n.js";
import { shellMessages } from "../../packages/desktop-core/src/index.js";
import { eventually } from "../helpers/eventually.js";

interface Node {
  readonly id?: string;
  readonly text?: string;
  readonly enabled?: boolean;
  readonly children?: readonly Node[];
  readonly dataset: { id?: string };
  readonly onClick?: () => void;
}

// The DOM helpers are replaced by plain records, so the view's choices can be read without a browser.
vi.mock("../../apps/desktop/src/renderer/repair/dom.js", () => {
  const node = (extra: object = {}) => ({
    dataset: {},
    setAttribute: () => undefined,
    append: () => undefined,
    ...extra,
  });
  return {
    element: (_tag: string, options: { text?: string } = {}, children: unknown[] = []) =>
      node({ text: options.text, children }),
    section: (_heading: string, ...children: unknown[]) => node({ children }),
    actions: (...children: unknown[]) => node({ children }),
    facts: () => node(),
    path: (text: string) => node({ text }),
    hint: (text: string) => node({ text }),
    checkbox: () => node(),
    button: (_label: string, id: string, enabled: boolean, onClick: () => void) => node({ id, enabled, onClick }),
  };
});

vi.mock("../../apps/desktop/src/renderer/repair/page-bar.js", () => ({
  iconButton: () => ({ dataset: {} }),
  pageBar: () => ({ dataset: {} }),
}));

const { dataPanel } = await import("../../apps/desktop/src/renderer/repair/data-view.js");

const flatten = (nodes: readonly Node[]): Node[] =>
  nodes.flatMap((node) => [node, ...flatten((node.children ?? []).filter((child) => typeof child === "object"))]);

function render(status: "ok" | "needs-migration", runMaintenance = vi.fn(), rerender = () => undefined) {
  const ctx = {
    state: {
      locale: "zh-TW",
      database: { display: "~/synthetic.sqlite", status },
      lastBackup: { status: "none" },
      actions: [],
      candidates: [],
      maintenance: { reclaimableBytes: null, databaseBytes: null, suggest: false, last: null, check: null },
    },
    messages: shellMessages("zh-TW"),
    busy: false,
    riskTicked: new Set<string>(),
    act: {
      api: { runMaintenance, restoreList: async () => ({ ok: false, reason: "failed" }) },
      rerender,
      refresh: () => undefined,
    },
  } as unknown as ViewContext;
  return flatten(dataPanel(ctx) as unknown as Node[]);
}

const button = (nodes: Node[], id: string) => nodes.find((node) => node.id === id);

describe("the maintenance card", () => {
  it("disables maintaining, not the check, on a database that needs an update, and says why", () => {
    const nodes = render("needs-migration");
    expect(button(nodes, "maintenance-run")?.enabled).toBe(false);
    expect(button(nodes, "maintenance-check")?.enabled).toBe(true);
    expect(nodes.find((node) => node.dataset.id === "maintenance-needs-migration")?.text).toBe(
      maintenanceMessages("zh-TW").needsMigration,
    );
    expect(button(render("ok"), "maintenance-run")?.enabled).toBe(true);
  });

  it("does not say nothing changed when main never answered", async () => {
    const answered = vi.fn();
    const run = vi.fn(async () => Promise.reject(new Error("synthetic")));
    button(render("ok", run, answered), "maintenance-run")?.onClick?.();
    await eventually(() => expect(answered).toHaveBeenCalledTimes(2));
    const answer = render("ok").find((node) => node.dataset.id === "maintenance-answer")?.text;
    expect(answer).toBe(maintenanceMessages("zh-TW").failed);
  });
});
