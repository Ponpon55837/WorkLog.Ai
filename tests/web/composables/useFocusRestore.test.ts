import { effectScope, markRaw, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFocusRestore } from "../../../apps/web/src/composables/useFocusRestore.js";

/** The web tests run with no DOM, so this is the smallest tree that keeps the browser rules the composable relies on. */
const world: { body: FakeElement | undefined; activeElement: FakeElement | undefined } = {
  body: undefined,
  activeElement: undefined,
};

class FakeElement {
  public readonly children: FakeElement[] = [];
  public parent: FakeElement | undefined;
  public disabled = false;
  public tabIndex = -2;
  public readonly dataset: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();

  public constructor(
    public readonly tag: string,
    public readonly classes: string[] = [],
  ) {
    // The composable keeps elements in a ref; a reactive proxy would not be the element the document focuses.
    markRaw(this);
  }

  public get isConnected(): boolean {
    return this.root() === world.body;
  }

  public append(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
    // A browser moves focus to the page when the focused element leaves the tree.
    if (world.activeElement && !world.activeElement.isConnected) world.activeElement = world.body;
  }

  public hasAttribute(name: string): boolean {
    return name === "tabindex" ? this.tabIndex !== -2 : this.attrs.has(name);
  }

  public focus(): void {
    if (!this.isConnected || this.disabled) return;
    if (this.tag !== "button" && this.tag !== "input" && this.tabIndex === -2) return;
    world.activeElement = this;
  }

  public blur(): void {
    if (world.activeElement === this) world.activeElement = world.body;
  }

  public closest(selector: string): FakeElement | null {
    for (let node: FakeElement | undefined = this; node; node = node.parent) if (matches(node, selector)) return node;
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (selector.split(",").some((part) => matchesChain(child, part.trim(), this))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  private root(): FakeElement {
    let node: FakeElement = this;
    while (node.parent) node = node.parent;
    return node;
  }
}

/** One compound selector: tag, .class, [attribute] and :not(:disabled). */
function matches(node: FakeElement, compound: string): boolean {
  const notDisabled = compound.endsWith(":not(:disabled)");
  const base = notDisabled ? compound.slice(0, -":not(:disabled)".length) : compound;
  if (notDisabled && node.disabled) return false;
  for (const token of base.match(/[a-z]+|\.[\w-]+|\[[\w-]+\]/g) ?? []) {
    if (token.startsWith(".")) {
      if (!node.classes.includes(token.slice(1))) return false;
    } else if (token.startsWith("[")) {
      if (!node.attrs.has(token.slice(1, -1))) return false;
    } else if (node.tag !== token) return false;
  }
  return true;
}

function matchesChain(node: FakeElement, chain: string, scope: FakeElement): boolean {
  const parts = chain.split(/\s+/);
  if (!matches(node, parts[parts.length - 1]!)) return false;
  let ancestor = node.parent;
  for (let index = parts.length - 2; index >= 0; index -= 1) {
    while (ancestor && ancestor !== scope && !matches(ancestor, parts[index]!)) ancestor = ancestor.parent;
    if (!ancestor || ancestor === scope) return false;
    ancestor = ancestor.parent;
  }
  return true;
}

type Listener = () => void;
const listeners = new Map<string, Set<Listener>>();
world.body = new FakeElement("body");
const fakeDocument = {
  body: world.body,
  get activeElement() {
    return world.activeElement;
  },
  set activeElement(value: FakeElement | undefined) {
    world.activeElement = value;
  },
  addEventListener(type: string, listener: Listener) {
    listeners.set(type, (listeners.get(type) ?? new Set()).add(listener));
  },
  removeEventListener(type: string, listener: Listener) {
    listeners.get(type)?.delete(listener);
  },
};
fakeDocument.activeElement = fakeDocument.body;

function dispatch(type: "pointerdown" | "keydown"): void {
  for (const listener of [...(listeners.get(type) ?? [])]) listener();
}

function listenerCount(): number {
  return [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
}

type Fixture = ReturnType<typeof build>;

/** A box with a list root that stays mounted, rows with one action each, and an empty state shown when no rows remain. */
function build(ids: string[], disabled: string[] = []) {
  const box = fakeDocument.body.append(new FakeElement("section"));
  const toast = fakeDocument.body.append(new FakeElement("div", ["ui-toast-host"]));
  const toastButton = toast.append(new FakeElement("button"));
  const outside = fakeDocument.body.append(new FakeElement("input"));
  const root = new FakeElement("div");
  let empty: FakeElement | undefined;
  const scope = effectScope();
  const focus = scope.run(() => useFocusRestore({ rowIdAttribute: "data-row-id", actionSelector: "button.act" }))!;
  focus.boxRef.value = { $el: box } as never;

  function rows(nextIds: string[], nextDisabled: string[]): void {
    for (const row of [...root.children]) row.remove();
    for (const id of nextIds) {
      const row = root.append(new FakeElement("div"));
      row.attrs.set("data-row-id", id);
      row.dataset.rowId = id;
      const action = row.append(new FakeElement("button", ["act"]));
      action.disabled = nextDisabled.includes(id);
    }
    if (nextIds.length > 0) {
      empty?.remove();
      empty = undefined;
      if (!root.parent) box.append(root);
      focus.listRef.value = { $el: root } as never;
    } else {
      root.remove();
      focus.listRef.value = null;
      empty = box.append(new FakeElement("div", ["ui-empty"]));
      empty.append(new FakeElement("button"));
    }
  }

  rows(ids, disabled);
  return {
    ...focus,
    scope,
    toastButton,
    outside,
    actionOf: (id: string) => root.children.find((row) => row.dataset.rowId === id)?.children[0],
    emptyButton: () => empty?.children[0],
    /** The list refreshes; `flush: "post"` watchers run after the DOM update. */
    async refresh(nextIds: string[], nextDisabled: string[] = []) {
      rows(nextIds, nextDisabled);
      await nextTick();
      focus.settleFocus();
    },
  };
}

let fixture: Fixture | undefined;

beforeEach(() => {
  vi.stubGlobal("document", fakeDocument);
});

afterEach(() => {
  fixture?.scope.stop();
  fixture = undefined;
  for (const child of [...fakeDocument.body.children]) child.remove();
  fakeDocument.activeElement = fakeDocument.body;
  listeners.clear();
  vi.unstubAllGlobals();
});

/** The user clicked the row action: the clicked button is disabled while the change runs, and the browser drops its focus. */
function clickAction(box: Fixture, id: string): void {
  box.actionOf(id)?.focus();
  box.actionOf(id)!.disabled = true;
  box.actionOf(id)?.blur();
}

describe("useFocusRestore", () => {
  it("T1 the list refreshes before the restore call: focus lands on the next row", async () => {
    fixture = build(["a", "b"]);
    clickAction(fixture, "a");
    await fixture.refresh(["b"]);
    await fixture.restoreFocus("b");
    expect(fakeDocument.activeElement).toBe(fixture.actionOf("b"));
  });

  it("T2 the restore call comes first, then the list empties: focus lands on the empty state's button", async () => {
    fixture = build(["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus();
    await fixture.refresh([]);
    expect(fakeDocument.activeElement).toBe(fixture.emptyButton());
  });

  it("T3 the restore call comes first, then the refreshed list holds the next row: focus is on it, not on the acted row", async () => {
    fixture = build(["a"], ["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus("b");
    await fixture.refresh(["b"]);
    expect(fakeDocument.activeElement).toBe(fixture.actionOf("b"));
  });

  it("T4 two refreshes, an identical rebuild and then an empty list: focus ends on the empty state's button", async () => {
    fixture = build(["a"], ["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus();
    await fixture.refresh(["a"], ["a"]);
    await fixture.refresh([]);
    expect(fakeDocument.activeElement).toBe(fixture.emptyButton());
  });

  it("T5 the user takes over: a pointer or key event ends the intent and later refreshes do not move focus", async () => {
    for (const type of ["pointerdown", "keydown"] as const) {
      fixture = build(["a"], ["a"]);
      clickAction(fixture, "a");
      await fixture.restoreFocus();
      dispatch(type);
      fakeDocument.activeElement = fakeDocument.body;
      await fixture.refresh([]);
      expect(fakeDocument.activeElement).toBe(fakeDocument.body);
      expect(listenerCount()).toBe(0);
      fixture.scope.stop();
      for (const child of [...fakeDocument.body.children]) child.remove();
    }
  });

  it("T5b Undo: the user's click ends one intent and the next restore arms a new one", async () => {
    fixture = build(["a"], ["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus();
    dispatch("pointerdown");
    fakeDocument.activeElement = fakeDocument.body;
    await fixture.restoreFocus();
    await fixture.refresh([]);
    expect(fakeDocument.activeElement).toBe(fixture.emptyButton());
  });

  it("T6 focus is already on a control outside the list: nothing moves it", async () => {
    fixture = build(["a", "b"]);
    fixture.outside.focus();
    await fixture.restoreFocus("b");
    await fixture.refresh(["b"]);
    await fixture.refresh([]);
    expect(fakeDocument.activeElement).toBe(fixture.outside);
  });

  it("T7 unmounting while armed removes the listeners and later refreshes call no focus", async () => {
    fixture = build(["a"], ["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus();
    expect(listenerCount()).toBe(2);
    fixture.scope.stop();
    expect(listenerCount()).toBe(0);
    const spy = vi.spyOn(FakeElement.prototype, "focus");
    await fixture.refresh([]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("T7b a restore that resolves after unmount arms nothing: no listeners and no focus", async () => {
    fixture = build(["a"], ["a"]);
    clickAction(fixture, "a");
    fixture.scope.stop();
    const spy = vi.spyOn(FakeElement.prototype, "focus");
    await fixture.restoreFocus();
    await fixture.refresh([]);
    expect(listenerCount()).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("T8 focus sits in a toast when the refreshed list arrives: it moves back into the box", async () => {
    fixture = build(["a"], ["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus("b");
    fixture.toastButton.focus();
    await fixture.refresh(["b"]);
    expect(fakeDocument.activeElement).toBe(fixture.actionOf("b"));
  });

  it("T9 the next row is rebuilt by the refresh: focus ends on the rebuilt row's action", async () => {
    fixture = build(["a", "b"], ["a"]);
    clickAction(fixture, "a");
    await fixture.restoreFocus("b");
    expect(fakeDocument.activeElement).toBe(fixture.actionOf("b"));
    await fixture.refresh(["b"]);
    expect(fakeDocument.activeElement).toBe(fixture.actionOf("b"));
    expect(fixture.actionOf("b")?.isConnected).toBe(true);
  });
});
