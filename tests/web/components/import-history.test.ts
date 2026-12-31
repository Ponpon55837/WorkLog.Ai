import { createSSRApp, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ImportHistoryDisclosure from "../../../apps/web/src/components/domain/ImportHistoryDisclosure.vue";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";
import { differencesResultText } from "../../../apps/web/src/utils/labels.js";

const importHistory = ref<{ items: object[]; hasOlder: boolean }>();
vi.mock("../../../apps/web/src/stores/project-data-transfer", () => ({
  useProjectDataTransferStore: () =>
    reactive({
      importHistory,
      importHistoryError: ref(""),
      setImportHistoryActive: vi.fn(),
      loadImportHistory: vi.fn(),
    }),
}));

/** The lines under the counts of one import that recorded `values`. */
async function lines(values: object): Promise<string[]> {
  const counts = { additions: {}, updates: {}, keptLocal: {}, skipped: {}, conflicts: {}, renumbered: {} };
  const row = { importedAt: "2031-03-01T00:00:00.000Z", sameSourceAsPrevious: false, strategy: "merge", changed: true };
  importHistory.value = { items: [{ ...row, ...counts, replacedLocal: {}, ...values }], hasOlder: false };
  const html = await renderToString(createSSRApp(ImportHistoryDisclosure));
  return [...html.matchAll(/data-testid="project-import-history-line"[^>]*>([^<]*)</g)].map(([, text]) => text!.trim());
}

const none = { taken: null, deletedHere: {}, deletedAlone: {} };

describe("what the import history says of one import", () => {
  beforeAll(() => loadCatalog("zh-TW"));
  beforeEach(() => {
    locale.value = "zh-TW";
  });

  it.each([
    ["with its project and alone", { projects: 3, sessions: 9 }, { sessions: 2 }, "專案 12 筆，單獨刪除過的 2 筆"],
    ["with its project only", { sessions: 1200 }, {}, "專案 1,200 筆。"],
    ["alone only", {}, { sessions: 2 }, "單獨刪除過的 2 筆。"],
  ])("rows left out %s", async (_name, deletedHere, deletedAlone, said) => {
    const [line, ...others] = await lines({ ...none, deletedHere, deletedAlone });
    expect(line).toContain(said);
    expect(others).toEqual([]);
  });

  it("rows left out, one and more in English", async () => {
    await loadCatalog("en-US");
    locale.value = "en-US";
    const said = async (projects: number, alone: number) =>
      (await lines({ ...none, deletedHere: { sessions: projects }, deletedAlone: { sessions: alone } }))[0];
    const here = "permanently deleted on this computer";
    expect(await said(12, 2)).toBe(`Not imported: 12 records of projects ${here}, 2 records deleted individually.`);
    expect(await said(1, 1)).toBe(`Not imported: 1 record of a project ${here}, 1 record deleted individually.`);
    expect(await said(1, 0)).toBe(`Not imported: 1 record of a project ${here}.`);
    expect(await said(1200, 0)).toBe(`Not imported: 1,200 records of projects ${here}.`);
    expect(await said(0, 1)).toBe("Not imported: 1 record deleted individually on this computer.");
    expect(await said(0, 2)).toBe("Not imported: 2 records deleted individually on this computer.");
  });

  it("nothing for an import that left out none, or did not record it", async () => {
    expect(await lines(none)).toEqual([]);
    expect(await lines({ taken: null, deletedHere: null, deletedAlone: null })).toEqual([]);
  });

  it("the differences in the words of the import's own result", async () => {
    for (const taken of [
      { file: 3, local: 2, undecided: 0 },
      { file: 0, local: 0, undecided: 4 },
    ])
      expect(await lines({ ...none, taken })).toEqual([differencesResultText(taken)]);
  });
});
