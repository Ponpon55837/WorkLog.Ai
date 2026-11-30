import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString, type SSRContext } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgePageRecord } from "@work-intelligence/core";
import KnowledgePageEditorDialog from "../../../apps/web/src/components/domain/KnowledgePageEditorDialog.vue";
import KnowledgePageLatestValue from "../../../apps/web/src/components/domain/KnowledgePageLatestValue.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/composables/useFocusTrap", () => ({ useFocusTrap: () => undefined }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));
vi.mock("../../../apps/web/src/stores/knowledge-pages", () => ({
  useKnowledgePagesStore: () => reactive({ updatePage: vi.fn(), loadLatestPage: vi.fn(), pages: ref([]) }),
}));

const page = {
  id: "page-1",
  title: "Moorings",
  sections: [{ heading: "Harbour", content: "Berth 4", sourceSessionIds: ["s1"] }],
  version: 2,
} as unknown as KnowledgePageRecord;

async function render(component: Parameters<typeof h>[0], props: Record<string, unknown>): Promise<string> {
  const context: SSRContext = {};
  const html = await renderToString(createSSRApp({ render: () => h(component, props) }), context);
  return html + String(context.teleports?.["body"] ?? "");
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

describe("conflict value block", () => {
  it("shows the latest text with the two choices", async () => {
    const html = await render(KnowledgePageLatestValue, {
      title: t("knowledge.latestVersionLabel", { version: 3 }),
      value: "Berth 9",
      keepLabel: t("knowledge.keepMine"),
      useLabel: t("knowledge.useLatest"),
    });
    expect(html).toContain("最新版（第 3 版）");
    expect(html).toContain("Berth 9");
    expect(html).toContain("保留我的");
    expect(html).toContain("使用最新版");
  });

  it("shows only the choices when there is no text to compare", async () => {
    const html = await render(KnowledgePageLatestValue, {
      title: t("knowledge.sectionDeletedInLatest"),
      keepLabel: t("knowledge.keepMySection"),
      useLabel: t("knowledge.discardSection"),
    });
    expect(html).toContain(t("knowledge.sectionDeletedInLatest"));
    expect(html).not.toContain("<pre");
    expect(html).toContain(t("knowledge.discardSection"));
  });
});

describe("knowledge page editor without a conflict", () => {
  it("renders the one-step form with no conflict message", async () => {
    const html = await render(KnowledgePageEditorDialog, { open: true, page });
    expect(html).toContain("Berth 4");
    expect(html).toContain(t("knowledge.saveNewVersion"));
    expect(html).not.toContain(t("knowledge.viewLatestVersion"));
    expect(html).not.toContain(t("knowledge.restoreMyDraft"));
  });
});
