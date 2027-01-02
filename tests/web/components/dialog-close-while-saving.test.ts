import { h, nextTick, ref, type Component } from "vue";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectListRecord } from "@work-intelligence/core";
import KnowledgePageRequestDialog from "../../../apps/web/src/components/domain/KnowledgePageRequestDialog.vue";
import ProjectGitSourceDialog from "../../../apps/web/src/components/domain/ProjectGitSourceDialog.vue";
import ProjectRepositoryDialog from "../../../apps/web/src/components/domain/ProjectRepositoryDialog.vue";
import { loadCatalog, locale, t, type MessageKey } from "../../../apps/web/src/i18n/index.js";
import { useConfirmStore } from "../../../apps/web/src/stores/confirm.js";
import { useKnowledgePagesStore } from "../../../apps/web/src/stores/knowledge-pages.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { descendants, hostRenderer, textOf, type HostNode } from "../helpers/host-renderer.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { nextTask } from "../../helpers/waits.js";

vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));

// The UI kit is replaced by plain tags so the dialogs can be mounted with no DOM.
async function uiStub(tag: string, name: string) {
  return (await import("../helpers/host-renderer.js")).uiStub(tag, name);
}
vi.mock("../../../apps/web/src/components/ui/UiButton.vue", () => uiStub("button", "UiButton"));
vi.mock("../../../apps/web/src/components/ui/UiCheckbox.vue", () => uiStub("checkbox", "UiCheckbox"));
vi.mock("../../../apps/web/src/components/ui/UiDialog.vue", () => uiStub("dialog", "UiDialog"));
vi.mock("../../../apps/web/src/components/ui/UiField.vue", () => uiStub("field", "UiField"));
vi.mock("../../../apps/web/src/components/ui/UiFlash.vue", () => uiStub("flash", "UiFlash"));
vi.mock("../../../apps/web/src/components/ui/UiSelect.vue", () => uiStub("select", "UiSelect"));
vi.mock("../../../apps/web/src/components/ui/UiTextInput.vue", () => uiStub("input", "UiTextInput"));
vi.mock("../../../apps/web/src/components/ui/UiTextarea.vue", () => uiStub("textarea", "UiTextarea"));

const project: ProjectListRecord = {
  id: "project-1",
  name: "Alpha",
  rootPath: "/work/alpha",
  status: "tracked",
  createdAt: "2031-01-01T00:00:00.000Z",
  updatedAt: "2031-01-01T00:00:00.000Z",
  folderStatus: "found",
  gitSource: { state: "none", followWorktrees: false },
};

type DialogCase = {
  name: string;
  component: Component;
  props: Record<string, unknown>;
  /** What is typed into the text boxes, in their order. */
  typed: string[];
  closeLabel: MessageKey;
  /** The Git source dialog holds several settings, so an ordinary save leaves it open. */
  staysOpen?: boolean;
};

const cases: DialogCase[] = [
  {
    name: "Git source",
    component: ProjectGitSourceDialog,
    props: { project },
    typed: ["/work"],
    closeLabel: "common.close",
    staysOpen: true,
  },
  {
    name: "repository URL",
    component: ProjectRepositoryDialog,
    props: { project },
    typed: ["https://example.invalid/alpha"],
    closeLabel: "common.cancel",
  },
  {
    name: "Knowledge page request",
    component: KnowledgePageRequestDialog,
    props: { open: true, projects: [project], defaultProjectId: project.id },
    typed: ["Fictional page", "fictional-page"],
    closeLabel: "common.cancel",
  },
];

let harness: ReturnType<typeof createStoreHarness>;
let refused: boolean;
/** Writes and re-reads answer once these resolve. */
let written: Promise<void> | undefined;
let reread: Promise<void> | undefined;

function held(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await nextTask();
  await nextTick();
}

/** What closes each dialog: no project to edit, or not open. */
const closedProps = { project: null, open: false };

async function mountDialog({ component, props, typed, closeLabel }: DialogCase) {
  const onClose = vi.fn();
  const root: HostNode = { type: "root", props: {}, children: [] };
  // Opened after mounting, as the pages do: the dialogs fill their fields when they open.
  const opened = ref(false);
  const app = hostRenderer.createApp({
    render: () => h(component, { ...(opened.value ? props : closedProps), projects: [project], onClose }),
  });
  app.mount(root);
  opened.value = true;
  await settle();
  const all = (type: string) => descendants(root).filter((node) => node.type === type);
  const closeButton = () => all("button").find((node) => textOf(node).includes(t(closeLabel)))!;

  return {
    onClose,
    error: () => all("flash").map(textOf).join(""),
    async save() {
      all("input").forEach((input, index) =>
        (input.props["onUpdate:modelValue"] as (value: string) => void)(typed[index]!),
      );
      await nextTick();
      (all("form")[0]!.props["onSubmit"] as (event: { preventDefault: () => void }) => void)({
        preventDefault: () => undefined,
      });
      await settle();
    },
    /** The footer button turns busy, so a wish to close is seen to be taken. */
    closing: () => closeButton().props["loading"] === true,
    /** A disabled button takes no press. */
    pressClose() {
      const button = closeButton();
      if (!button.props["disabled"]) (button.props["onClick"] as () => void)();
    },
    /** Esc, the X and the backdrop: the dialog frame asks to close, unless it was told it is busy. */
    pressEscape() {
      const frame = all("dialog")[0]!;
      if (!frame.props["busy"]) (frame.props["onClose"] as () => void)();
    },
    unmount: () => app.unmount(),
  };
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

beforeEach(() => {
  refused = false;
  written = undefined;
  reread = undefined;
  vi.stubGlobal("window", { addEventListener: () => undefined, removeEventListener: () => undefined });
  harness = createStoreHarness(async ({ url, method, body }) => {
    if (method === "GET") {
      await reread;
      if (url.pathname === "/api/projects") return [project];
      return { outcome: "knowledge_pages", items: [] };
    }
    await written;
    if (refused) return jsonResponse({ error: "refused" }, 400);
    if (url.pathname === "/api/projects/project-1/git-source") {
      return { ...project, gitSource: { state: "granted", checkoutRoot: "/work", subtree: "alpha" } };
    }
    if (url.pathname === "/api/projects/project-1") return { ...project, ...(body as object) };
    return { outcome: "knowledge_page_update_requested", page: { id: "page-1", title: "Fictional page" } };
  });
});

afterEach(() => harness.cleanup());

describe.each(cases)("the $name dialog, asked to close while it saves", (dialogCase) => {
  it.each(["pressClose", "pressEscape"] as const)("closes once saved: %s", async (press) => {
    const save = held();
    written = save.promise;
    const dialog = await mountDialog(dialogCase);
    await dialog.save();

    dialog[press]();
    await settle();
    expect(dialog.onClose).not.toHaveBeenCalled();
    expect(dialog.closing()).toBe(true);
    save.release();
    await settle();

    expect(dialog.onClose).toHaveBeenCalledTimes(1);
    dialog.unmount();
  });

  it.each(["pressClose", "pressEscape"] as const)("stays and says why the save failed: %s", async (press) => {
    const save = held();
    written = save.promise;
    refused = true;
    const dialog = await mountDialog(dialogCase);
    await dialog.save();

    dialog[press]();
    save.release();
    await settle();

    expect(dialog.onClose).not.toHaveBeenCalled();
    expect(dialog.error()).toBe(t("format.theInputIsInvalidCheck"));
    // The wish ended with that save; asked again, it asks about what was typed and closes.
    dialog[press]();
    expect(dialog.onClose).not.toHaveBeenCalled();
    useConfirmStore().settle(true);
    await settle();
    expect(dialog.onClose).toHaveBeenCalledTimes(1);
    dialog.unmount();
  });

  it("shows the save as done without waiting for the list to be read again", async () => {
    useProjectsStore();
    await useProjectsStore().loadProjects();
    useKnowledgePagesStore().setScopeReady(true);
    useKnowledgePagesStore().setListActive(true);
    await settle();
    const dialog = await mountDialog(dialogCase);
    const list = held();
    reread = list.promise;
    const reads = harness.calls.filter(({ method }) => method === "GET").length;

    await dialog.save();
    if (dialogCase.staysOpen) dialog.pressClose();
    await settle();

    expect(harness.calls.filter(({ method }) => method === "GET").length).toBeGreaterThan(reads);
    expect(dialog.onClose).toHaveBeenCalledTimes(1);
    list.release();
    dialog.unmount();
  });
});
