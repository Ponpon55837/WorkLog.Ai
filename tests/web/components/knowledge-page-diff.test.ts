import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import KnowledgePageDiff from "../../../apps/web/src/components/domain/KnowledgePageDiff.vue";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";

const section = (heading: string, content: string) => ({ heading, content, sourceSessionIds: ["s1"] });
const apply = section("套用更新", "a");
const backup = section("備份", "b");

function render(props: { previous: unknown[]; current: unknown[]; previousTitle?: string; currentTitle?: string }) {
  return renderToString(
    createSSRApp({
      render: () =>
        h(KnowledgePageDiff, {
          previousVersion: 1,
          previousTitle: "Runbook",
          currentTitle: "Runbook",
          ...props,
        } as never),
    }),
  );
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

describe("KnowledgePageDiff", () => {
  it("says identical only when nothing differs", async () => {
    expect(await render({ previous: [apply, backup], current: [apply, backup] })).toContain("完全相同");
  });

  it("shows a swap as moved with both orders instead of identical", async () => {
    const html = await render({ previous: [apply, backup], current: [backup, apply] });
    expect(html).not.toContain("完全相同");
    expect(html).toContain("已移動");
    const markup = html.replace(/<!--[^>]*-->/g, "").replace(/ data-v-[\w-]+(="")?/g, "");
    expect(markup).toContain("上一版順序</p><ol><li>套用更新</li><li>備份</li></ol>");
    expect(markup).toContain("目前順序</p><ol><li>備份</li><li>套用更新</li></ol>");
  });

  it("shows the title change", async () => {
    const html = await render({
      previous: [apply],
      current: [apply],
      currentTitle: "Release Runbook",
    });
    expect(html).not.toContain("完全相同");
    expect(html).toContain("頁名：Runbook → Release Runbook");
  });
});
