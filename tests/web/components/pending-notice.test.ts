import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it } from "vitest";
import { PENDING_REASONS } from "../../../packages/core/src/index.js";
import PendingNotice from "../../../apps/web/src/components/domain/PendingNotice.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

beforeAll(async () => {
  await loadCatalog("en-US");
});

describe("PendingNotice", () => {
  it.each(
    (["zh-TW", "en-US"] as const).flatMap((language) => PENDING_REASONS.map((reason) => [language, reason] as const)),
  )(
    "in %s, %s: says that no mark of the possibly stale is no proof, and only when that is what is short",
    async (language, reason) => {
      locale.value = language;
      const read = (staleness: boolean) =>
        renderToString(createSSRApp({ render: () => h(PendingNotice, { reason, staleness }) }));
      const noProof = {
        "zh-TW": "沒有標示不代表仍然有效。",
        "en-US": "No mark does not mean an entry still holds.",
      }[language];
      const staleness = await read(true);
      expect(staleness).toContain(noProof);
      expect(staleness).toContain(t("status.possiblyStale"));
      expect(await read(false)).not.toContain(noProof);
    },
  );
});
