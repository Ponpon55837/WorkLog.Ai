import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import UiActionMenu from "../../../apps/web/src/components/ui/UiActionMenu.vue";

function render(iconOnly: boolean): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(UiActionMenu, { label: "Actions", items: [], iconOnly }) }));
}

describe("UiActionMenu icon trigger", () => {
  it("names itself by label and tooltip, with neither text nor caret", async () => {
    const html = await render(true);

    expect(html).toContain('title="Actions"');
    expect(html).toContain('aria-label="Actions"');
    expect(html).not.toContain("ui-action-menu__text");
    expect(html).not.toContain("<svg");
  });

  it("keeps the text and the caret otherwise", async () => {
    const html = await render(false);

    expect(html).toContain("ui-action-menu__text");
    expect(html.match(/<svg/g)).toHaveLength(1);
  });
});
