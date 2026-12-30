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
  answer: (input: string) => Response | Promise<Response> = (input) =>
    refuse(input.endsWith("/api/export") ? EXPORT_REFUSAL : IMPORT_REFUSAL),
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
          deletedAlone: {},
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

describe("a file whose replacements meet others on this computer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [2, true],
    [undefined, false],
  ])("says how many items the user is then asked about: %o", async (knowledgeForks, shown) => {
    const html = await renderPreview({ additions: { knowledge: 2 }, ...(knowledgeForks ? { knowledgeForks } : {}) });
    expect(html.includes(t("projects.knowledgeForksOnImport", { count: 2 }))).toBe(shown);
  });
});

describe("a file whose project conventions differ from those here", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [{ conventionsBrought: 1, conventionsKeptLocal: 2 }, [true, true]],
    [{ conventionsKeptLocal: 2 }, [false, true]],
    [{}, [false, false]],
  ])("says how many come in and how many stay as they are here: %o", async (parts, shown) => {
    const html = await renderPreview(parts);
    const sentences = [
      t("projects.conventionsBroughtOnImport", { count: 1 }),
      t("projects.conventionsKeptLocalOnImport", { count: 2 }),
    ];
    expect(sentences.map((sentence) => html.includes(sentence))).toEqual(shown);
  });
});

describe("a file with records deleted on this computer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says how many are left out, apart from the conflicts, when nothing else would be written", async () => {
    const html = await renderPreview({ writesData: false, deletedAlone: { sessions: 3, work_events: 4 } });
    const kinds = `${projectDataTableLabels.sessions} 3`;
    const records = t("importPutBack.recordsOfKinds", { count: 7, kinds });
    expect(html).toContain(t("importPutBack.aloneOut", { records }));
    expect(html).toContain(t("projects.nothingToImport"));
    expect(html).not.toContain(t("projects.blockedByConflicts"));
  });

  it("says on a deleted project's row how many went with it", async () => {
    const project = { id: "project-1", name: "Orchard", sourceRootPath: "/work/orchard", rootPath: "/work/orchard" };
    const deletedHere = { projects: 1, sessions: 2, work_events: 5 };
    const html = await renderPreview({
      writesData: false,
      selectedProjects: [{ ...project, resolution: "conflict", deletedHere }],
    });
    const kinds = `${projectDataTableLabels.sessions} 2`;
    const records = t("importPutBack.recordsOfKinds", { count: 8, kinds });
    expect(html).toContain(t("importPutBack.staysOut", { records }));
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
    const exportButton = buttons.find((button) => button.includes(t("common.export")));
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

  it("offers a folder for a project of the file, not for a placeholder in it", async () => {
    const project = { rootPath: "/work/a", resolution: "new", folderStatus: "missing" };
    const placeholder = "/dev/null/missing-project:gone";
    const selectedProjects = [
      { ...project, id: "a", name: "Alpha", sourceRootPath: "/work/a" },
      { ...project, id: "gone", name: "Gone", sourceRootPath: placeholder, rootPath: placeholder },
    ];
    const counts = { additions: { projects: 2 }, skipped: {}, conflicts: {}, updates: {}, keptLocal: {} };
    const preview = {
      ...counts,
      renumbered: {},
      replacedLocal: {},
      conflictGroups: [],
      autoRemaps: [],
      remappedPaths: [],
    };
    const header = { schemaVersion: 40, exportedAt: "2026-09-27T00:00:00.000Z", scope: { type: "all" }, projects: [] };
    const staged = {
      stagingId: "stage-1",
      expiresAt: "2026-09-27T00:30:00.000Z",
      header,
      preview: { ...preview, planDigest: "a", strategy: "merge", writesData: true, selectedProjects },
    };
    const html = await renderAfter(
      (store) => store.loadImportFile(new File(["{}"], "export.json")),
      async () =>
        new Response(JSON.stringify(staged), { status: 201, headers: { "content-type": "application/json" } }),
    );

    expect(html).toContain(placeholder);
    expect(html).toContain(t("projects.chooseANewLocationFor", { name: "Alpha" }));
    expect(html).not.toContain(t("projects.chooseANewLocationFor", { name: "Gone" }));
  });
});
