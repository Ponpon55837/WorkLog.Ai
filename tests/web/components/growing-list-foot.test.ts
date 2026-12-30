import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import GrowingListFoot from "../../../apps/web/src/components/domain/GrowingListFoot.vue";
import type { ListFoot } from "../../../apps/web/src/composables/useGrowingList.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const whole: ListFoot = { shown: 12, total: 12, hasMore: false, capped: false, loading: false, failed: false };
const render = (list: Partial<ListFoot>, undated = false) =>
  renderToString(
    createSSRApp({ render: () => h(GrowingListFoot, { name: "rows", list: { ...whole, ...list }, undated }) }),
  );

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

describe("GrowingListFoot", () => {
  it("says a whole list is whole, with nothing to load", async () => {
    const html = await render({});
    expect(html).toContain(t("attention.shownOf", { shown: "12", count: "12" }));
    expect(html).not.toContain("rows-more");
  });

  it("offers the next rows, with thousands separated, and without a total that is still being counted", async () => {
    expect(await render({ shown: 50, total: 20001, hasMore: true })).toContain(
      t("attention.shownOf", { shown: "50", count: "20,001" }),
    );
    const counting = await render({ shown: 50, total: undefined, hasMore: true });
    expect(counting).toContain(t("ui.shownOfUncounted", { shown: "50" }));
    expect(counting).toContain("rows-more");
  });

  it("states the longest list as a plain note, not a warning", async () => {
    const capped = { shown: 500, total: 1284, capped: true };
    const html = await render(capped);
    expect(html).toContain(t("ui.listCapped", { count: "500" }));
    expect(html).not.toContain("rows-more");
    expect(html).not.toContain("ui-flash");
    expect(await render(capped, true)).toContain(t("ui.listCappedUndated", { count: "500" }));
  });

  it("keeps the rows and the button when the next ones could not be read", async () => {
    const html = await render({ shown: 50, total: 80, hasMore: true, failed: true });
    expect(html).toContain(t("ui.couldNotLoadMore"));
    expect(html).toContain("rows-more");
  });
});
