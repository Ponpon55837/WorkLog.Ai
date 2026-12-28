import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import UiBoxRow from "../../../apps/web/src/components/ui/UiBoxRow.vue";

type BoxRowProps = InstanceType<typeof UiBoxRow>["$props"];

function render(props: BoxRowProps): Promise<string> {
  return renderToString(
    createSSRApp({ render: () => h(UiBoxRow, { title: "Row", ...props }, { trailing: () => "Actions" }) }),
  );
}

describe("UiBoxRow trailing wrap", () => {
  it("keeps trailing content on the row's line by default", async () => {
    const html = await render({});

    expect(html).not.toContain("ui-box-row--wrap-trailing");
  });

  it("lets trailing content wrap below the main content when asked", async () => {
    const html = await render({ wrapTrailing: true });

    expect(html).toContain("ui-box-row--wrap-trailing");
  });
});

describe("UiBoxRow selection", () => {
  it("marks the open record on the row and on its button", async () => {
    const html = await render({ clickable: true, selected: true });

    expect(html).toContain("is-selected");
    expect(html).toContain('aria-current="true"');
  });

  it("says nothing about selection otherwise", async () => {
    const html = await render({ clickable: true });

    expect(html).not.toContain("is-selected");
    expect(html).not.toContain("aria-current");
  });
});
