import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import UiSelect from "../../../apps/web/src/components/ui/UiSelect.vue";

const OPTIONS = [
  { value: "all", label: "All" },
  { value: "one", label: "One" },
];

function render(props: { modelValue: string; defaultValue?: string }): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(UiSelect, { options: OPTIONS, label: "Kind", ...props }) }));
}

describe("UiSelect as a filter", () => {
  it("marks itself only while it holds anything but its default", async () => {
    expect(await render({ modelValue: "all", defaultValue: "all" })).not.toContain("is-applied");
    expect(await render({ modelValue: "one", defaultValue: "all" })).toContain("is-applied");
  });

  it("never marks a form field, which has no default", async () => {
    const html = await render({ modelValue: "one" });

    expect(html).not.toContain("is-applied");
    expect(html).not.toContain("ui-select--filter");
  });
});
