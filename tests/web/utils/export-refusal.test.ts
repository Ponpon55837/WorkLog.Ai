import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { PROJECT_DATA_TABLES } from "../../../packages/core/src/index.js";
import { ApiError } from "../../../apps/web/src/api/client.js";
import { catalogEntries, loadCatalog, locale, LOCALES } from "../../../apps/web/src/i18n/index.js";
import { exportRefusalText } from "../../../apps/web/src/utils/export-refusal.js";
import { projectDataTableLabels } from "../../../apps/web/src/utils/labels.js";

const API_SENTENCE = "The API's own sentence.";
const NAME_KEYS = "labels.dataTable.";

function refusal(details?: unknown, code = "export_incomplete"): string {
  return exportRefusalText(new ApiError(code, 409, API_SENTENCE, details));
}

beforeAll(() => loadCatalog("en-US"));

afterEach(() => {
  locale.value = "zh-TW";
});

describe.each(LOCALES)("the names of the record types in %s", (language) => {
  it("are one for each table of the list, with none left over and no two alike", () => {
    locale.value = language;
    expect(Object.keys(projectDataTableLabels).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
    const names = PROJECT_DATA_TABLES.map((table) => projectDataTableLabels[table]);
    expect(names.filter((name) => !name || name.includes("_") || name.startsWith(NAME_KEYS))).toEqual([]);
    expect(new Set(names).size).toBe(PROJECT_DATA_TABLES.length);
    const written = Object.entries(catalogEntries(language)).filter(([key]) => key.startsWith(NAME_KEYS));
    expect(written.map(([, name]) => name).sort()).toEqual([...names].sort());
  });

  it.each(PROJECT_DATA_TABLES)("stand in the refusal for %s, never the table's own name", (table) => {
    locale.value = language;
    const text = refusal({ incomplete: [{ table, count: 7, ids: [] }] });
    expect(text).toContain(projectDataTableLabels[table]);
    expect(text).not.toContain(API_SENTENCE);
    expect(text).not.toMatch(/[a-z]_[a-z]/);
  });
});

describe("a refused export", () => {
  const two = {
    incomplete: [
      { table: "session_decisions", count: 1, ids: ["a"] },
      { table: "sessions", count: 2, ids: ["b", "c"] },
    ],
  };

  it("says how many rows of each kind, in the order of every other list of kinds", () => {
    expect(refusal(two)).toBe(
      "有 3 筆資料和它所屬的紀錄對不上，匯出的檔案會少資料，所以沒有匯出。請改用整份備份。（Session 2 筆、Session 決策 1 筆）",
    );
    locale.value = "en-US";
    expect(refusal(two)).toBe(
      "3 records do not match the records they belong to, so the exported file would miss data and nothing was exported. Use a full backup. (Sessions: 2, Session decisions: 1)",
    );
  });

  it.each([
    undefined,
    null,
    {},
    { incomplete: [] },
    { incomplete: [null] },
    { incomplete: [{ table: "sessions" }] },
    // A newer API may know a kind this page does not: its sentence is whole, one without that kind is not.
    { incomplete: [...two.incomplete, { table: "kind_of_a_newer_version", count: 1 }] },
  ])("keeps the API's own sentence for details it cannot name whole (%j)", (details) => {
    expect(refusal(details)).toBe(API_SENTENCE);
  });

  it("keeps the API's own sentence for a file over the limits", () => {
    expect(refusal(two, "payload_too_large")).toBe(API_SENTENCE);
  });
});
