import { PiniaColada } from "@pinia/colada";
import { createPinia, setActivePinia } from "pinia";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import BackupSection from "../../../apps/web/src/components/domain/BackupSection.vue";
import { t } from "../../../apps/web/src/i18n/index.js";
import { useProjectDataTransferStore } from "../../../apps/web/src/stores/project-data-transfer.js";

const EXPORT_REFUSAL = "資料超過 200,000 筆，匯出的檔案會無法匯入。請改用整份備份。";
const IMPORT_REFUSAL = "匯入檔不可超過 256 MiB。";

function refuse(error: string, status = 413, code = "payload_too_large"): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function renderAfter(
  act: (store: ReturnType<typeof useProjectDataTransferStore>) => Promise<void>,
  answer?: () => Response,
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (input: string) =>
        answer?.() ?? refuse(String(input).endsWith("/api/export") ? EXPORT_REFUSAL : IMPORT_REFUSAL),
    ),
  );
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:path(.*)*", component: { render: () => null } }],
  });
  const pinia = createPinia();
  const app = createSSRApp(BackupSection).use(pinia).use(PiniaColada, {}).use(router);
  setActivePinia(pinia);
  await router.push("/projects/backup");
  await app.runWithContext(() => act(useProjectDataTransferStore()));
  return renderToString(app);
}

describe("data transfer refusals on the backup page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows what the API says about an export over an import limit", async () => {
    const html = await renderAfter((store) => store.exportProjectData({ type: "project", projectId: "project-1" }));

    expect(html).toContain(EXPORT_REFUSAL);
    expect(html).not.toContain(t("format.theDataExceedsTheSize"));
  });

  it("shows why there is nothing to export from a database with no project", async () => {
    const reason = "目前沒有可匯出的專案。";
    const html = await renderAfter(
      (store) => store.exportProjectData({ type: "all" }),
      () => refuse(reason, 404, "project_not_found"),
    );

    expect(html).toContain(reason);
  });

  it("keeps the import's own sentence for an upload that is too large", async () => {
    const html = await renderAfter((store) => store.loadImportFile(new File(["{}"], "export.json")));

    expect(html).toContain(IMPORT_REFUSAL);
    expect(html).not.toContain(EXPORT_REFUSAL);
  });
});
