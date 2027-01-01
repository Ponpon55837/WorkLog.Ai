import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SelectOption } from "../../../apps/web/src/components/ui/types.js";
import ProjectFilterSelect from "../../../apps/web/src/components/domain/ProjectFilterSelect.vue";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { eventually } from "../../helpers/eventually.js";

vi.mock("../../../apps/web/src/components/ui/UiSelect.vue", () => ({
  default: defineComponent({
    props: { options: { type: Array, required: true }, modelValue: String, defaultValue: String },
    setup: (props) => () =>
      h(
        "ul",
        { "data-default": props.defaultValue ?? "none", "data-model": props.modelValue ?? "none" },
        (props.options as SelectOption[]).map((item) => h("li", { "data-value": item.value }, item.label)),
      ),
  }),
}));

let harness: ReturnType<typeof createStoreHarness>;

function project(id: string, name: string, status: string): Record<string, unknown> {
  return { id, name, status, rootPath: `/work/${name.toLowerCase()}` };
}

async function render(props: Record<string, unknown>): Promise<string> {
  const app = createSSRApp({ render: () => h(ProjectFilterSelect, props) });
  return renderToString(app);
}

function values(html: string): string[] {
  return [...html.matchAll(/<li data-value(?:="([^"]*)")?>/g)].map((match) => match[1] ?? "");
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(async () => {
  harness = createStoreHarness(({ url }) =>
    url.pathname === "/api/projects"
      ? [project("a", "Orchard", "tracked"), project("b", "Harbor", "tracked"), project("c", "Attic", "paused")]
      : {},
  );
  const store = useProjectsStore();
  await store.loadProjects();
  await eventually(() => expect(store.projectsLoaded).toBe(true));
});

afterEach(async () => {
  await harness.cleanup();
});

describe("ProjectFilterSelect", () => {
  it("lists every tracked project whichever one is selected", async () => {
    for (const modelValue of ["", "a", "b"]) {
      const html = await render({ modelValue });
      expect(values(html)).toEqual(["", "a", "b"]);
      expect(html).toContain(t("common.allProjects"));
    }
  });

  it("treats every project as the default, so only a chosen one reads as applied", async () => {
    const html = await render({});
    expect(html).toContain("data-default data-model");
    expect(html).not.toContain('data-default="none"');
  });

  it("lists every project of any status for scope all and takes a custom All label", async () => {
    const html = await render({ scope: "all", allLabel: "Everything" });
    expect(values(html)).toEqual(["", "a", "b", "c"]);
    expect(html).toContain("Everything");
  });
});
