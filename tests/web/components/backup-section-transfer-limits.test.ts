import { PiniaColada } from "@pinia/colada";
import { createPinia, setActivePinia } from "pinia";
import { createSSRApp } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import BackupSection from "../../../apps/web/src/components/domain/BackupSection.vue";
import { t } from "../../../apps/web/src/i18n/index.js";
import { useProjectDataTransferStore } from "../../../apps/web/src/stores/project-data-transfer.js";
import { projectDataTableLabels } from "../../../apps/web/src/utils/labels.js";

const EXPORT_REFUSAL = "資料超過 200,000 筆，匯出的檔案會無法匯入。請改用整份備份。";
const IMPORT_REFUSAL = "匯入檔不可超過 256 MiB。";

function refuse(error: string, code = "payload_too_large", status = 413): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function renderAfter(
  act: (store: ReturnType<typeof useProjectDataTransferStore>) => Promise<void>,
  answer = (url: string): Response => refuse(url.endsWith("/api/export") ? EXPORT_REFUSAL : IMPORT_REFUSAL),
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => answer(String(input))),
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

/** The page after it staged a file whose preview is the empty one with `parts`. */
function renderPreview(parts: Record<string, unknown>): Promise<string> {
  return renderAfter(
    (store) => store.loadImportFile(new File(["{}"], "export.json")),
    () =>
      Response.json({
        outcome: "project_data_import_staged",
        stagingId: "staged-1",
        header: { scope: { projectIds: [] }, projects: [] },
        preview: {
          selectedProjects: [],
          additions: {},
          skipped: {},
          conflicts: {},
          updates: {},
          keptLocal: {},
          renumbered: {},
          replacedLocal: {},
          conflictGroups: [],
          autoRemaps: [],
          remappedPaths: [],
          strategy: "newer-wins",
          writesData: true,
          planDigest: "a".repeat(64),
          ...parts,
        },
      }),
  );
}

describe("a file with kinds an import leaves out", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [{ report_summaries: 3, attention_preferences: 1 }, true],
    [undefined, false],
  ])("says how many of each there are: %o", async (notCarried, shown) => {
    const html = await renderPreview({ additions: { sessions: 2 }, ...(notCarried ? { notCarried } : {}) });
    const line = t("projects.notCarriedOnImport", {
      count: 4,
      kinds: [`${projectDataTableLabels.report_summaries} 3`, `${projectDataTableLabels.attention_preferences} 1`].join(
        t("common.listSeparator"),
      ),
    });
    expect(html.includes(line)).toBe(shown);
  });
});

describe("a file with records deleted on this computer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const deleted = (count: number) => ({
    category: "deleted",
    table: "sessions",
    reason: "Fictional reason.",
    count,
    sampleIds: ["fictional-1"],
  });

  it("says how many are left out when nothing else would be written", async () => {
    const html = await renderPreview({
      writesData: false,
      conflicts: { sessions: 3 },
      conflictGroups: [deleted(3)],
    });
    expect(html).toContain(t("importPutBack.aloneCounted", { kinds: `${projectDataTableLabels.sessions} 3` }));
    expect(html).toContain(t("projects.nothingToImport"));
  });

  it("says how many are left out beside what is written", async () => {
    const html = await renderPreview({
      additions: { sessions: 2 },
      conflicts: { sessions: 3 },
      conflictGroups: [deleted(3)],
    });
    expect(html).toContain(
      t("projects.conflictGroupMeta", {
        category: t("projects.conflictCategoryDeleted"),
        table: projectDataTableLabels.sessions,
        count: 3,
        samples: "fictional-1",
      }),
    );
    expect(html).toContain(t("importPutBack.conflictsInclude"));
  });
});

describe("a file without records deleted on this computer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says nothing about putting back", async () => {
    const html = await renderPreview({ additions: { sessions: 2 } });
    expect(html).not.toMatch(/import-put-back|import-deleted-alone/);
    expect(html).toContain(t("projects.conflictsMeaning"));
  });
});

describe("an export of no project", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("cannot be asked for while no project is known, so the page never sends an empty choice", async () => {
    const html = await renderAfter(async () => undefined);
    const buttons = html.match(/<button[^>]*>(?:(?!<\/button>).)*<\/button>/gs) ?? [];
    const exportButton = buttons.find((button) => button.includes(t("common.exportJson")));
    expect(exportButton).toMatch(/^<button[^>]* disabled/);
  });
});

describe("data transfer refusals on the backup page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows what the API says about an export over an import limit", async () => {
    const html = await renderAfter((store) => store.exportProjectData({ projectIds: ["project-1"] }));

    expect(html).toContain(EXPORT_REFUSAL);
    expect(html).not.toContain(t("format.theDataExceedsTheSize"));
  });

  it("shows what the API says about an export that would leave rows out", async () => {
    const sentence = "有 1 筆資料和它所屬的紀錄對不上。";
    const html = await renderAfter(
      (store) => store.exportProjectData({ projectIds: ["project-1"] }),
      () => refuse(sentence, "export_incomplete", 409),
    );

    expect(html).toContain(sentence);
  });

  it("keeps the import's own sentence for an upload that is too large", async () => {
    const html = await renderAfter((store) => store.loadImportFile(new File(["{}"], "export.json")));

    expect(html).toContain(IMPORT_REFUSAL);
    expect(html).not.toContain(EXPORT_REFUSAL);
  });
});
