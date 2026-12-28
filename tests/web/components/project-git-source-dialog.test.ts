import { useQueryCache } from "@pinia/colada";
import { createRenderer, h, nextTick, type RendererOptions } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiErrorCode, ProjectGitSource, ProjectListRecord } from "@work-intelligence/core";
import ProjectGitSourceDialog from "../../../apps/web/src/components/domain/ProjectGitSourceDialog.vue";
import { loadCatalog, locale, t, type MessageKey } from "../../../apps/web/src/i18n/index.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { nextTask } from "../../helpers/waits.js";

vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));

// The UI kit is replaced by plain tags so the dialog can be mounted with no DOM; each tag keeps its props and listeners.
async function uiStub(tag: string, name: string) {
  const { defineComponent, h: createElement } = await import("vue");
  return {
    default: defineComponent({
      name,
      inheritAttrs: false,
      setup: (_props, { attrs, slots }) => {
        return () => {
          if (name === "UiDialog" && !attrs["open"]) return null;
          return createElement(tag, attrs, [slots.default?.(), slots.footer?.()]);
        };
      },
    }),
  };
}
vi.mock("../../../apps/web/src/components/ui/UiButton.vue", () => uiStub("button", "UiButton"));
vi.mock("../../../apps/web/src/components/ui/UiCheckbox.vue", () => uiStub("checkbox", "UiCheckbox"));
vi.mock("../../../apps/web/src/components/ui/UiDialog.vue", () => uiStub("dialog", "UiDialog"));
vi.mock("../../../apps/web/src/components/ui/UiField.vue", () => uiStub("field", "UiField"));
vi.mock("../../../apps/web/src/components/ui/UiFlash.vue", () => uiStub("flash", "UiFlash"));
vi.mock("../../../apps/web/src/components/ui/UiTextInput.vue", () => uiStub("input", "UiTextInput"));

type HostNode = {
  type: string;
  props: Record<string, unknown>;
  children: HostNode[];
  parent?: HostNode;
  text?: string;
};

const hostRenderer = createRenderer<HostNode, HostNode>({
  patchProp(node, key, _previous, next) {
    node.props[key] = next;
  },
  insert(node, parent, anchor) {
    node.parent = parent;
    const index = anchor ? parent.children.indexOf(anchor) : -1;
    if (index < 0) parent.children.push(node);
    else parent.children.splice(index, 0, node);
  },
  remove(node) {
    const siblings = node.parent?.children;
    const index = siblings ? siblings.indexOf(node) : -1;
    if (siblings && index >= 0) siblings.splice(index, 1);
    node.parent = undefined;
  },
  createElement: (type) => ({ type, props: {}, children: [] }),
  createText: (text) => ({ type: "#text", props: {}, children: [], text }),
  createComment: (text) => ({ type: "#comment", props: {}, children: [], text }),
  setText(node, text) {
    node.text = text;
  },
  setElementText(node, text) {
    node.children = [{ type: "#text", props: {}, children: [], text }];
  },
  parentNode: (node) => node.parent ?? null,
  nextSibling(node) {
    const siblings = node.parent?.children ?? [];
    return siblings[siblings.indexOf(node) + 1] ?? null;
  },
} satisfies RendererOptions<HostNode, HostNode>);

function descendants(node: HostNode): HostNode[] {
  return node.children.flatMap((child) => [child, ...descendants(child)]);
}

function textOf(node: HostNode): string {
  return node.type === "#comment" ? "" : (node.text ?? node.children.map(textOf).join(""));
}

const project: ProjectListRecord = {
  id: "project-1",
  name: "Alpha",
  rootPath: "/work/mono/alpha",
  status: "tracked",
  createdAt: "2031-01-01T00:00:00.000Z",
  updatedAt: "2031-01-01T00:00:00.000Z",
  folderStatus: "found",
  gitSource: { state: "none", followWorktrees: false },
};

let harness: ReturnType<typeof createStoreHarness>;
let gitSource: ProjectGitSource;
/** When set, the next PATCH is refused with this code and changes nothing. */
let refusal: ApiErrorCode | undefined;
/** The PATCH answers once this resolves. */
let answered: Promise<void> | undefined;

async function mountDialog(initial: ProjectGitSource) {
  gitSource = initial;
  const store = useProjectsStore();
  await store.loadProjects();
  const onClose = vi.fn();
  const root: HostNode = { type: "root", props: {}, children: [] };
  const app = hostRenderer.createApp({
    render: () => h(ProjectGitSourceDialog, { project: store.projects[0] ?? null, onClose }),
  });
  app.mount(root);

  const nodes = () => descendants(root);
  const one = (type: string) => nodes().find((node) => node.type === type);
  const button = (label: string) => nodes().find((node) => node.type === "button" && textOf(node).includes(label));
  /** The request and the list reload both resolve on later ticks. */
  async function settle(): Promise<void> {
    for (let turn = 0; turn < 20; turn += 1) await nextTask();
    await nextTick();
  }
  await settle();

  return {
    onClose,
    settle,
    text: () => textOf(root),
    button,
    checkbox: () => one("checkbox")!,
    error: () => (one("flash") ? textOf(one("flash")!) : ""),
    async useFolder(path: string) {
      (one("input")!.props["onUpdate:modelValue"] as (value: string) => void)(path);
      await nextTick();
      (one("form")!.props["onSubmit"] as (event: { preventDefault: () => void }) => void)({
        preventDefault: () => undefined,
      });
      await settle();
    },
    async follow(value: boolean) {
      const box = one("checkbox")!;
      (box.props["onUpdate:modelValue"] as (next: boolean) => void)(value);
      (box.props["onChange"] as () => void)();
      await settle();
    },
    async click(label: string) {
      (button(label)!.props["onClick"] as () => void)();
      await settle();
    },
    unmount: () => app.unmount(),
  };
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

beforeEach(() => {
  refusal = undefined;
  answered = undefined;
  harness = createStoreHarness(async ({ url, method, body }) => {
    if (url.pathname === "/api/projects") return [{ ...project, gitSource }];
    if (url.pathname === "/api/projects/project-1/git-source" && method === "PATCH") {
      await answered;
      if (refusal) return jsonResponse({ error: "refused", code: refusal }, 409);
      const change = body as { checkoutRoot?: string | null; followWorktrees?: boolean };
      if (change.followWorktrees !== undefined) {
        gitSource = { ...gitSource, followWorktrees: change.followWorktrees };
      } else if (change.checkoutRoot) {
        gitSource = { state: "granted", checkoutRoot: change.checkoutRoot, subtree: "alpha", followWorktrees: false };
      } else {
        gitSource = { state: "none", followWorktrees: false };
      }
      return { ...project, gitSource };
    }
    return jsonResponse({ error: "unexpected" }, 500);
  });
});

afterEach(() => harness.cleanup());

describe("project Git source dialog", () => {
  it("saves the chosen folder, stays open and shows the checkout and the subfolder", async () => {
    const dialog = await mountDialog({ state: "none", followWorktrees: false });

    await dialog.useFolder("  /work/mono  ");

    expect(harness.calls.find((call) => call.method === "PATCH")?.body).toEqual({ checkoutRoot: "/work/mono" });
    expect(dialog.text()).toContain(t("projects.gitStateGranted"));
    expect(dialog.text()).toContain("/work/mono");
    expect(dialog.text()).toContain(t("projects.gitSubtree"));
    expect(dialog.error()).toBe("");
    expect(dialog.onClose).not.toHaveBeenCalled();
    dialog.unmount();
  });

  it("removes the chosen checkout", async () => {
    const dialog = await mountDialog({
      state: "invalid",
      checkoutRoot: "/work/gone",
      followWorktrees: false,
    });
    expect(dialog.text()).toContain(t("projects.gitStateInvalid"));

    await dialog.click(t("projects.gitClearFolder"));

    expect(harness.calls.find((call) => call.method === "PATCH")?.body).toEqual({ checkoutRoot: null });
    expect(dialog.text()).toContain(t("projects.gitStateNone"));
    expect(dialog.button(t("projects.gitClearFolder"))).toBeUndefined();
    dialog.unmount();
  });

  it("invalidates only the project list after a save", async () => {
    const dialog = await mountDialog({ state: "none", followWorktrees: false });
    const invalidate = vi.spyOn(useQueryCache(), "invalidateQueries");

    await dialog.useFolder("/work/mono");

    expect(invalidate.mock.calls).toEqual([[{ key: queryKeys.projects.list, exact: true }]]);
    expect(harness.count("/api/projects")).toBe(2);
    dialog.unmount();
  });

  it.each<[ApiErrorCode, MessageKey]>([
    ["git_source_not_checkout", "format.gitSourceNotCheckout"],
    ["git_source_not_containing", "format.gitSourceNotContaining"],
    ["git_source_not_witnessed", "format.gitSourceNotWitnessed"],
  ])("stays open and says why when the folder is refused: %s", async (code, message) => {
    const dialog = await mountDialog({ state: "none", followWorktrees: false });
    refusal = code;

    await dialog.useFolder("/work/other");

    expect(dialog.error()).toBe(t(message));
    expect(dialog.text()).toContain(t("projects.gitStateNone"));
    expect(dialog.onClose).not.toHaveBeenCalled();
    dialog.unmount();
  });

  it.each<[string, ApiErrorCode | undefined, MessageKey | undefined]>([
    ["closes once saved", undefined, undefined],
    ["stays open and says why when the save is refused", "git_source_not_checkout", "format.gitSourceNotCheckout"],
  ])("asked to close while saving, it %s", async (_does, code, message) => {
    const dialog = await mountDialog({ state: "none", followWorktrees: false });
    let answer!: () => void;
    answered = new Promise((resolve) => (answer = resolve));
    refusal = code;
    await dialog.useFolder("/work/mono");

    await dialog.click(t("common.close"));
    expect(dialog.onClose).not.toHaveBeenCalled();
    answer();
    await dialog.settle();

    expect(dialog.onClose).toHaveBeenCalledTimes(message ? 0 : 1);
    expect(dialog.error()).toBe(message ? t(message) : "");

    // The wish ends with the save it was made during.
    refusal = undefined;
    await dialog.useFolder("/work/mono");
    expect(dialog.onClose).toHaveBeenCalledTimes(message ? 0 : 1);
    dialog.unmount();
  });

  it("sets the checkbox back when following is refused", async () => {
    const dialog = await mountDialog({ state: "own", followWorktrees: false });
    refusal = "follow_requires_own_checkout";

    await dialog.follow(true);

    expect(dialog.error()).toBe(t("format.followRequiresOwnCheckout"));
    expect(dialog.checkbox().props["modelValue"]).toBe(false);
    expect(dialog.onClose).not.toHaveBeenCalled();
    dialog.unmount();
  });

  it("starts following", async () => {
    const dialog = await mountDialog({ state: "own", followWorktrees: false });

    await dialog.follow(true);

    expect(harness.calls.find((call) => call.method === "PATCH")?.body).toEqual({ followWorktrees: true });
    expect(dialog.checkbox().props["modelValue"]).toBe(true);
    expect(dialog.text()).toContain(t("projects.gitFollowOn"));
    dialog.unmount();
  });

  it.each<[ProjectGitSource, MessageKey | null]>([
    [{ state: "own", followWorktrees: false }, null],
    [{ state: "own", followWorktrees: true }, null],
    // The folder can have become a checkout since it was read.
    [{ state: "none", followWorktrees: false }, null],
    [{ state: "none", followWorktrees: true }, null],
    [
      { state: "granted", checkoutRoot: "/c", subtree: "a", followWorktrees: false },
      "projects.gitFollowBlockedBySubfolder",
    ],
    [{ state: "invalid", checkoutRoot: "/c", followWorktrees: false }, "projects.gitFollowBlockedBySubfolder"],
    // Not tracked: the folder was not read, so only a stored checkout is known to refuse it.
    [{ followWorktrees: false }, null],
    [{ checkoutRoot: "/c", followWorktrees: false }, "projects.gitFollowBlockedBySubfolder"],
  ])("disables following only where the server refuses it: %o", async (value, reason) => {
    const dialog = await mountDialog(value);

    expect(dialog.checkbox().props["disabled"]).toBe(reason !== null);
    expect(dialog.text()).toContain(t(reason ?? "projects.gitFollowHint"));
    dialog.unmount();
  });
});
