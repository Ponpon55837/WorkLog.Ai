import { h, nextTick, ref } from "vue";
import { beforeAll, expect, it, vi } from "vitest";
import ProjectExportSection from "../../../apps/web/src/components/domain/ProjectExportSection.vue";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { descendants, hostRenderer, type HostNode } from "../helpers/host-renderer.js";

const NAMES = ["ΟΔΟΣΑ", "Οδός", "Сад", "Orchard"];
/** A project that shares its name is listed with the end of its folder. */
const SHOWN: Readonly<Record<string, string>> = { Orchard: "Orchard · Север" };
const LISTED = ["ΟΔΟΣΑ", "Οδός", "Сад", "Orchard · Север"];

vi.mock("../../../apps/web/src/stores/projects", () => ({
  useProjectsStore: () => ({
    projectsFailed: ref(false),
    reloadProjects: vi.fn(),
    displayName: (id: string, fallback: string) => SHOWN[id] ?? fallback,
  }),
}));
vi.mock("../../../apps/web/src/stores/project-data-transfer", () => ({
  useProjectDataTransferStore: () => ({ transferError: ref(""), portableExporting: ref(false) }),
}));
vi.mock("../../../apps/web/src/stores/project-export", () => ({
  useProjectExportStore: () => ({
    projects: ref(NAMES.map((name) => ({ id: name, name }))),
    projectsLoaded: ref(true),
    chosenProjects: ref([]),
    chosenIds: ref([]),
    allChosen: ref(false),
    sessionCounts: ref(new Map()),
    goneCount: ref(0),
    countsFailed: ref(false),
    preview: ref(undefined),
    previewFailed: ref(false),
    exportCount: ref(0),
    setActive: vi.fn(),
  }),
}));
vi.mock("pinia", async (original) => ({ ...(await original<object>()), storeToRefs: (store: object) => store }));
// The UI kit is replaced by plain tags, so the section can be mounted with no DOM.
async function uiStub(tag: string, name: string) {
  return (await import("../helpers/host-renderer.js")).uiStub(tag, name);
}
vi.mock("../../../apps/web/src/composables/useFocusRestore", () => ({
  useFocusRestore: () => ({ boxRef: ref(), listRef: ref(), restoreFocus: vi.fn() }),
}));
vi.mock("../../../apps/web/src/components/ui/UiTextInput.vue", () => uiStub("input", "UiTextInput"));
vi.mock("../../../apps/web/src/components/ui/UiSelectionBar.vue", () => uiStub("div", "UiSelectionBar"));
vi.mock("../../../apps/web/src/components/ui/UiBox.vue", () => uiStub("section", "UiBox"));
vi.mock("../../../apps/web/src/components/VirtualList.vue", () => ({
  default: (props: { items: unknown[] }, { slots }: { slots: { default: (row: object) => unknown } }) =>
    props.items.map((item) => slots.default({ item })),
}));
vi.mock("../../../apps/web/src/components/ui/UiCheckbox.vue", () => uiStub("i", "UiCheckbox"));

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

it.each([
  ["", LISTED],
  [" οδος ", ["ΟΔΟΣΑ"]],
  ["ΟΔΌΣ", ["Οδός"]],
  ["сад", ["Сад"]],
  ["север", ["Orchard · Север"]],
  ["none", []],
])("lists for %j the projects whose shown name holds it, whatever the case", async (typed, listed) => {
  const root: HostNode = { type: "root", props: {}, children: [] };
  hostRenderer.createApp({ render: () => h(ProjectExportSection) }).mount(root);
  const input = descendants(root).find(({ type }) => type === "input")!;
  (input.props["onUpdate:modelValue"] as (value: string) => void)(typed);
  await nextTick();
  const shown = descendants(root).filter(({ props }) => props["class"] === "project-export__name");
  expect(shown.map(({ props }) => props["title"])).toEqual(listed);
});
