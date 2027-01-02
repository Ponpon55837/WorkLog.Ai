// What nobody can read is never shown as "no failures" or "nothing recorded".
import { createPinia } from "pinia";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Hotspot } from "@work-intelligence/core";
import ChangedFileList from "../../../apps/web/src/components/domain/ChangedFileList.vue";
import HotspotDetail from "../../../apps/web/src/components/domain/HotspotDetail.vue";
import HotspotList from "../../../apps/web/src/components/domain/HotspotList.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

function render(component: object, props: Record<string, unknown>): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(component, props) }).use(createPinia()));
}

const item: Hotspot = {
  projectId: "p1",
  projectName: "Orchard",
  path: "gate/a.ts",
  sessionCount: 3,
  failedCount: 0,
  notRunCount: 0,
  passedCount: 2,
  partialCount: 0,
  lastChangedAt: "2030-01-01T00:00:00.000Z",
  recentSessions: [],
};

beforeAll(() => loadCatalog(locale.value));

describe("a file changed by work nobody can read in full", () => {
  it.each([false, true])(
    "has had no failure only where nothing was passed over (passed over: %s)",
    async (hasSkipped) => {
      const [detail, list] = await Promise.all([
        render(HotspotDetail, { item, period: "January", hasSkipped }),
        render(HotspotList, { items: [item], selectedKey: "", label: "Files", hasSkipped }),
      ]);
      const unknown = t("graph.changedFailuresUnknown", { total: 3 });
      expect(detail.includes(t("graph.changedNoFailures", { total: 3 }))).toBe(!hasSkipped);
      expect(list.includes(`"${t("graph.noFailures")}"`)).toBe(!hasSkipped);
      expect([detail.includes(unknown), list.includes(unknown)]).toEqual([hasSkipped, hasSkipped]);
    },
  );
});

it.each([undefined, ["changedFiles"]])(
  "says a file list is missing only when it is (unreadable: %s)",
  async (unreadable) => {
    const html = await render(ChangedFileList, {
      session: {
        changedFiles: [],
        changedFileChanges: [],
        changedFilesProvenance: [],
        ...(unreadable && { unreadable }),
      },
    });
    expect(html.includes(t("session.noFileMetadataProvidedYet"))).toBe(!unreadable);
    expect(html.includes(t("unreadable.files"))).toBe(Boolean(unreadable));
  },
);
