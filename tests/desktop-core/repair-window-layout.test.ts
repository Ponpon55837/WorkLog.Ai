import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepairApi, RepairState, RestoreBackupView } from "../../packages/desktop-core/src/index.js";
import { restoreMessages, shellMessages } from "../../packages/desktop-core/src/index.js";
import type { ViewContext } from "../../apps/desktop/src/renderer/repair/context.js";
import { eventually } from "../helpers/eventually.js";

let active: FakeElement | null = null;

// Just enough of the DOM for the window's own helpers, so the real modules build what the tests read.
class FakeElement {
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly children: (FakeElement | string)[] = [];
  private readonly listeners: Record<string, () => void> = {};
  className = "";
  id = "";
  title = "";
  disabled = false;
  hidden = false;
  open = false;
  popover: string | null = null;
  popoverTargetElement: FakeElement | null = null;
  parent: FakeElement | null = null;
  readonly classList = { add: () => undefined, toggle: () => undefined };
  constructor(readonly tag: string) {}
  set textContent(text: string) {
    this.children.length = 0;
    if (text !== "") this.children.push(text);
  }
  get textContent(): string {
    return this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }
  append(...nodes: (FakeElement | string)[]): void {
    for (const node of nodes) {
      if (typeof node !== "string") node.parent = this;
      this.children.push(node);
    }
  }
  setAttribute(name: string, value: string): void {
    if (name === "class") this.className = value;
    else this.attributes[name] = value;
  }
  addEventListener(type: string, listener: () => void): void {
    this.listeners[type] = listener;
  }
  click(): void {
    this.listeners.click?.();
  }
  hidePopover(): void {
    this.open = false;
  }
  showPopover(): void {
    this.open = true;
  }
  focus(): void {
    if (!this.disabled) active = this;
  }
  contains(node: FakeElement): boolean {
    for (let at: FakeElement | null = node; at; at = at.parent) if (at === this) return true;
    return false;
  }
  all(): FakeElement[] {
    return this.children.flatMap((child) => (typeof child === "string" ? [] : [child, ...child.all()]));
  }
  querySelector<T>(selector: string): T | null {
    const id = /^\[data-id="(.*)"\]$/.exec(selector)?.[1];
    const match = (node: FakeElement): boolean => {
      if (id !== undefined) return node.dataset.id === id;
      if (selector === ":popover-open") return node.open;
      if (selector.startsWith("#")) return node.id === selector.slice(1);
      return node.className.split(" ").includes(selector.slice(1));
    };
    return (this.all().find(match) ?? null) as T | null;
  }
}

beforeEach(() => {
  vi.resetModules();
  active = null;
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("HTMLInputElement", class {});
  vi.stubGlobal("HTMLTextAreaElement", class {});
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_namespace: string, tag: string) => new FakeElement(tag),
    get activeElement() {
      return active;
    },
  });
});

afterEach(() => vi.unstubAllGlobals());

const fake = (node: unknown): FakeElement => node as FakeElement;
const byDataId = (root: FakeElement, id: string): FakeElement => {
  const found = root.querySelector<FakeElement>(`[data-id="${id}"]`);
  if (found === null) throw new Error(`no control ${id}`);
  return found;
};
const shapeOf = (node: FakeElement): string | undefined =>
  node.all().find((child) => child.tag === "path")?.attributes.d;
const heading = (node: FakeElement): string | undefined => node.all().find((child) => child.tag === "h2")?.textContent;

async function pageBarModule() {
  return await import("../../apps/desktop/src/renderer/repair/page-bar.js");
}

const messages = shellMessages("en");

function context(state: Partial<RepairState>, api: Partial<RepairApi> = {}): ViewContext {
  return {
    state: {
      locale: "en",
      owner: "APP_MANAGED",
      backend: "running",
      database: { display: "~/synthetic.sqlite", status: "ok" },
      lastBackup: { status: "none" },
      recentErrors: [],
      recoveryNotices: [],
      actions: [
        { id: "choose-database", enabled: true },
        { id: "open-database-folder", enabled: true },
      ],
      candidates: [{ id: "c1", display: "~/other.sqlite", status: "ok", canConfirm: true, needsMigration: false }],
      ...state,
    } as unknown as RepairState,
    messages,
    busy: false,
    riskTicked: new Set<string>(),
    setupFinished: false,
    focusPort: false,
    act: {
      api: { restoreList: async () => ({ ok: false, reason: "failed" }), ...api } as unknown as RepairApi,
      rerender: () => undefined,
      refresh: () => undefined,
    } as unknown as ViewContext["act"],
  };
}

describe("an icon-only control", () => {
  it("says its name in title and aria-label and draws an icon instead of text", async () => {
    const { iconButton } = await pageBarModule();
    const node = fake(iconButton("Refresh", "refresh", "refresh", true, () => undefined));
    expect([node.title, node.attributes["aria-label"], node.textContent]).toEqual(["Refresh", "Refresh", ""]);
    expect(shapeOf(node)).toBeTruthy();
  });
});

describe("the three-dot menu", () => {
  async function bar(onClick: () => void) {
    const { pageBar } = await pageBarModule();
    const root: FakeElement = fake(
      pageBar(
        "Data",
        "More actions",
        [],
        [
          { label: "Open folder", id: "folder", icon: "folder", enabled: false, onClick: () => undefined },
          { label: "Remove", id: "remove", icon: "remove", enabled: true, danger: true, onClick },
        ],
      ),
    );
    const menu: FakeElement = root.querySelector<FakeElement>(".page-menu") as FakeElement;
    return { root, menu };
  }

  it("is opened by a button with no text, and each item has an icon, its words and its own state", async () => {
    const { root, menu } = await bar(() => undefined);
    const opener = byDataId(root, "page-more");
    expect([opener.textContent, opener.attributes["aria-label"]]).toEqual(["", "More actions"]);
    expect(opener.popoverTargetElement).toBe(menu);
    expect(menu.popover).toBe("auto");
    const items = [byDataId(menu, "folder"), byDataId(menu, "remove")];
    expect(items.map((item) => item.textContent)).toEqual(["Open folder", "Remove"]);
    expect(items.every((item) => shapeOf(item) !== undefined)).toBe(true);
    expect(items.map((item) => [item.disabled, item.className])).toEqual([
      [true, "btn btn--menu"],
      [false, "btn btn--menu-danger"],
    ]);
  });

  it("closes before the action runs, so a redraw finds the focus on the three dots", async () => {
    const seen: boolean[] = [];
    let drawn: FakeElement | undefined;
    const { menu } = await bar(() => seen.push(drawn!.open));
    drawn = menu;
    menu.showPopover();
    byDataId(menu, "remove").click();
    expect(seen).toEqual([false]);
  });

  it("stays open over a redraw of its page", async () => {
    const { captureFocus, restoreSnapshot } = await import("../../apps/desktop/src/renderer/repair/focus.js");
    const root = new FakeElement("div");
    const first = await bar(() => undefined);
    root.append(first.root);
    first.menu.showPopover();
    byDataId(first.menu, "remove").focus();
    const snapshot = captureFocus(root as unknown as HTMLElement);
    const second = await bar(() => undefined);
    root.children.length = 0;
    root.append(second.root);
    restoreSnapshot(root as unknown as HTMLElement, snapshot);
    expect(second.menu.open).toBe(true);
    expect(active).toBe(byDataId(second.menu, "remove"));
  });
});

describe("the tabs on the left", () => {
  it("is a vertical list with an icon of its own on every tab", async () => {
    const { APP_TABS } = await import("../../packages/desktop-core/src/shell/app-tabs.js");
    const { createTabStrip } = await import("../../apps/desktop/src/renderer/repair/tabs.js");
    const strip = createTabStrip(() => undefined);
    const per = <T>(value: T) =>
      Object.fromEntries(APP_TABS.map((tab) => [tab, value])) as Record<(typeof APP_TABS)[number], T>;
    strip.update({
      tabs: APP_TABS,
      selected: "status",
      badges: per({ attention: false, busy: false }),
      labels: per("Tab"),
      listLabel: "Tabs",
      attentionLabel: "needs attention",
      busyLabel: "working",
    });
    const list = fake(strip.element);
    expect(list.attributes["aria-orientation"]).toBe("vertical");
    const shapes = (list.children as FakeElement[]).map(shapeOf);
    expect(shapes).not.toContain(undefined);
    expect(new Set(shapes).size).toBe(APP_TABS.length);
  });
});

describe("what a list's length cannot push", () => {
  it("keeps the Data tab's actions in the bar and its two lists at the end", async () => {
    const { dataPanel } = await import("../../apps/desktop/src/renderer/repair/data-view.js");
    const blocks = dataPanel(context({})).map(fake);
    expect(blocks[0]?.className).toBe("page-bar");
    expect(blocks.map(heading)).toEqual([
      messages.tabLabels.data,
      messages.repairDatabaseHeading,
      messages.repairCandidates,
      restoreMessages("en").heading,
    ]);
    const inBar = (id: string) => blocks[0]!.querySelector(`[data-id="${id}"]`) !== null;
    expect(["restore-refresh", "restore-choose", "page-more"].every(inBar)).toBe(true);
    const menu = blocks[0]!.querySelector<FakeElement>(".page-menu")!;
    expect(byDataId(menu, "open-database-folder").textContent).toBe(messages.actionOpenDatabaseFolder);
    expect(blocks.slice(1).some((block) => block.querySelector(`[data-id="open-database-folder"]`))).toBe(false);
  });

  it("says why the service is blocked before the lists on the Status tab, and offers the rest under the dots", async () => {
    const { statusPanel } = await import("../../apps/desktop/src/renderer/repair/status-view.js");
    const blocks = statusPanel(
      context({
        owner: "NEEDS_REPAIR",
        database: { display: "~/synthetic.sqlite", status: "missing" } as RepairState["database"],
        actions: [
          { id: "retry-start", enabled: true },
          { id: "choose-database", enabled: true },
        ] as RepairState["actions"],
      }),
    ).map(fake);
    expect(blocks[0]?.className).toBe("page-bar");
    expect(blocks.map(heading).filter((title) => title !== undefined)).toEqual([
      messages.tabLabels.status,
      messages.repairServiceHeading,
      messages.repairDatabaseHeading,
      messages.repairErrorsHeading,
      messages.repairCandidates,
      restoreMessages("en").heading,
    ]);
    const menu = blocks[0]!.querySelector<FakeElement>(".page-menu")!;
    expect(["choose-database", "restore-choose", "restore-refresh"].map((id) => byDataId(menu, id).tag)).toEqual([
      "button",
      "button",
      "button",
    ]);
    expect(menu.querySelector(`[data-id="retry-start"]`)).toBeNull();
    expect(byDataId(blocks[0]!, "retry-start").textContent).toBe(messages.actionRetry);
  });
});

describe("one backup a row", () => {
  it("says 還原中 only on the row whose button was pressed", async () => {
    const { restoreSection } = await import("../../apps/desktop/src/renderer/repair/restore-view.js");
    const backup = (backupId: string): RestoreBackupView =>
      ({
        backupId,
        fileName: `${backupId}.sqlite`,
        label: "manual",
        bytes: 1,
        createdAt: null,
        schemaVersion: null,
        projects: null,
        sessions: null,
        problem: null,
      }) as unknown as RestoreBackupView;
    let listed = false;
    const text = restoreMessages("en");
    const host = {
      api: {
        restoreList: async () => {
          listed = true;
          return { ok: true, backups: [backup("a"), backup("b")], directoryReadable: true };
        },
        restoreRun: () => new Promise(() => undefined),
      } as unknown as RepairApi,
      text,
      locale: "en",
      pageBusy: false,
      rerender: () => undefined,
      refresh: () => undefined,
    };
    restoreSection(host);
    await eventually(() => expect(listed).toBe(true));
    const drawn = () => fake(restoreSection(host));
    await eventually(() => byDataId(drawn(), "restore-item-1-run"));
    byDataId(drawn(), "restore-item-1-run").click();
    const rows = drawn();
    expect(["restore-item-0-run", "restore-item-1-run"].map((id) => byDataId(rows, id).textContent)).toEqual([
      text.restore,
      text.restoring,
    ]);
    expect(byDataId(rows, "restore-item-0-run").disabled).toBe(true);
  });
});
