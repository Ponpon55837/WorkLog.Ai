// What an import or an export refuses, in each language and on both import paths. The zh-TW sentences are asserted word
// for word in project-data-import-error-parity.test.ts; here each has its English, naming the same place of the file.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { MAX_PROJECT_DATA_VALUE_LENGTH } from "../../packages/schema/src/index.js";
import { LanguageError } from "../../packages/shared/src/language-error.js";
import {
  LATEST_SCHEMA_VERSION,
  ProjectDataTransferError,
  ValidatedProjectDataImport,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { IMPORTED_JSON_SHAPES } from "../../packages/storage/src/project-data-json-shapes.js";
import { everyProject } from "../helpers/every-project.js";
import { IMPORT_PATHS, importInputThrough } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";

type Rows = Record<string, unknown>[];
type Change = (bundle: ProjectDataExport) => void;

const CHINESE = /[\p{Script=Han}，。：；（）「」、]/u;
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function memoryStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

let world: ProjectDataExport | undefined;
function exported(): ProjectDataExport {
  if (!world) {
    const directory = mkdtempSync(join(tmpdir(), "wi-refusal-language-"));
    directories.push(directory);
    const { store } = seedProjectDataWorld(directory);
    stores.push(store);
    world = store.exportProjectData(everyProject(store));
  }
  return structuredClone(world);
}

const rowsOf = (bundle: ProjectDataExport, table: string): Rows =>
  (bundle as unknown as { tables: Record<string, Rows> }).tables[table]!;

/** What `run` throws says, by language; the English of a refusal is never the Chinese one. */
function refusal(run: () => unknown): { zh: string; en: string } {
  try {
    run();
  } catch (error) {
    if (!(error instanceof LanguageError)) throw error;
    expect(error.message).toBe(error.describe("zh-TW"));
    return { zh: error.message, en: error.describe("en-US") };
  }
  throw new Error("Nothing was refused.");
}

const FILES: { name: string; change: Change; zh: string; en: string }[] = [
  {
    name: "a newer schema",
    change: (bundle) => Object.assign(bundle, { schemaVersion: LATEST_SCHEMA_VERSION + 1 }),
    zh: `匯入檔使用較新的 schema 版本 ${LATEST_SCHEMA_VERSION + 1}，此程式最高支援 ${LATEST_SCHEMA_VERSION}。請先更新 Work Intelligence 再匯入。`,
    en: `The import file uses the newer schema version ${LATEST_SCHEMA_VERSION + 1}; this version supports up to ${LATEST_SCHEMA_VERSION}. Update Work Intelligence before importing.`,
  },
  {
    name: "an older schema",
    change: (bundle) => Object.assign(bundle, { schemaVersion: 1 }),
    zh: "匯入檔使用 schema 版本 1，此程式可匯入",
    en: "The import file uses schema version 1; this version can import exports from",
  },
  {
    name: "a value that is too long",
    change: (bundle) => (rowsOf(bundle, "sessions")[0]!.title = "x".repeat(MAX_PROJECT_DATA_VALUE_LENGTH + 1)),
    zh: "匯入檔格式錯誤：tables.sessions[0].title 超過每個值 2,000,000 字元的大小上限。",
    en: "The import file is not valid: tables.sessions[0].title exceeds the limit of 2,000,000 characters for one value.",
  },
  {
    name: "JSON nested too deep",
    change: (bundle) => (rowsOf(bundle, "work_events")[0]!.details_json = `${"[".repeat(101)}${"]".repeat(101)}`),
    zh: "匯入檔格式錯誤：tables.work_events[0].details_json 的巢狀層數不可超過 100 層。",
    en: "The import file is not valid: tables.work_events[0].details_json cannot be nested more than 100 levels deep.",
  },
  {
    name: "text that is not JSON",
    change: (bundle) => (rowsOf(bundle, "work_events")[0]!.details_json = "{"),
    zh: "匯入檔格式錯誤：tables.work_events[0].details_json 必須包含有效的 JSON。",
    en: "The import file is not valid: tables.work_events[0].details_json must contain valid JSON.",
  },
  {
    name: "a number for a text",
    change: (bundle) => (rowsOf(bundle, "sessions")[0]!.title = 7),
    zh: "匯入檔格式錯誤：tables.sessions[0].title 必須是文字或允許的空值。",
    en: "The import file is not valid: tables.sessions[0].title must be text, or empty where that is allowed.",
  },
  {
    name: "a fraction for a whole number",
    change: (bundle) => (rowsOf(bundle, "knowledge_page_versions")[0]!.version = 1.5),
    zh: "匯入檔格式錯誤：knowledge_page_versions.version 必須是有效的整數。",
    en: "The import file is not valid: knowledge_page_versions.version must be a valid whole number.",
  },
  {
    name: "a version vector that is none",
    change: (bundle) => (rowsOf(bundle, "sessions")[0]!.vv = "nonsense"),
    zh: "匯入檔格式錯誤：tables.sessions[0].vv 不是有效的版本。",
    en: "The import file is not valid: tables.sessions[0].vv is not a valid version.",
  },
  {
    name: "a relative project root",
    change: (bundle) => (rowsOf(bundle, "projects")[0]!.root_path = "somewhere/relative"),
    zh: "匯入檔格式錯誤：專案根路徑必須是絕對路徑。",
    en: "The import file is not valid: The project root path must be an absolute path.",
  },
  {
    name: "a project only the header names",
    change: (bundle) =>
      Object.assign(bundle, {
        scope: { projectIds: [...bundle.tables.projects.map(({ id }) => id), "synthetic-absent"] },
      }),
    zh: "匯入檔格式錯誤：檔頭列出的專案不在檔案內：synthetic-absent。",
    en: "The import file is not valid: The file does not hold these projects its header lists: synthetic-absent.",
  },
  {
    name: "a project the header does not name",
    change: (bundle) => {
      const [project] = rowsOf(bundle, "projects");
      const added = { ...project, id: "synthetic-unnamed", root_path: "/synthetic/unnamed" };
      rowsOf(bundle, "projects").push(added);
    },
    zh: "匯入檔格式錯誤：檔案內的專案沒有列在檔頭：synthetic-unnamed。",
    en: "The import file is not valid: The file's header does not list these projects the file holds: synthetic-unnamed.",
  },
];

describe.each(IMPORT_PATHS)("what an import refuses of a file, in each language (%s)", (path) => {
  it.each(FILES)("$name", ({ change, zh, en }) => {
    const bundle = exported();
    change(bundle);
    const said = refusal(() => ValidatedProjectDataImport.from(importInputThrough(path, bundle) as never));
    expect(said.zh.slice(0, zh.length)).toBe(zh);
    expect(said.en.slice(0, en.length)).toBe(en);
    expect(said.en).not.toMatch(CHINESE);
  });

  it("names the shape of every JSON column in both", () => {
    const whole = exported();
    let columns = 0;
    for (const [table, shapes] of Object.entries(IMPORTED_JSON_SHAPES)) {
      for (const [column, shape] of Object.entries(shapes as Record<string, unknown>)) {
        if (shape === "any JSON") continue;
        const bundle = structuredClone(whole);
        rowsOf(bundle, table)[0]![column] = "7";
        const said = refusal(() => ValidatedProjectDataImport.from(importInputThrough(path, bundle) as never));
        const start = `The import file is not valid: tables.${table}[0].${column} `;
        expect(said.zh).toMatch(
          new RegExp(`^匯入檔格式錯誤：tables\\.${table}\\[0\\]\\.${column} .*\\p{Script=Han}`, "u"),
        );
        expect(said.en.startsWith(start), said.en).toBe(true);
        expect(said.en).not.toMatch(CHINESE);
        columns += 1;
      }
    }
    expect(columns).toBeGreaterThan(20);
  });
});

describe("what an import and an export refuse of a choice, in each language", () => {
  it("names the projects to export", () => {
    const store = memoryStore();
    expect(refusal(() => store.exportProjectData({ projectIds: [] }))).toEqual({
      zh: "請至少選擇一個要匯出的專案。",
      en: "Select at least one project to export.",
    });
    expect(
      refusal(() => store.exportProjectData({ projectIds: Array.from({ length: 5_001 }, (_, n) => `p${n}`) })),
    ).toEqual({
      zh: "一次最多匯出 5,000 個專案。",
      en: "At most 5,000 projects can be exported at once.",
    });
    const absent = Array.from({ length: 30 }, (_, n) => `synthetic-${n}`);
    const said = refusal(() => store.exportProjectData({ projectIds: absent }));
    expect(said.zh).toMatch(/^找不到要匯出的專案：synthetic-0、/);
    expect(said.en).toMatch(/^Projects to export not found: synthetic-0, /);
    expect(said.en).not.toMatch(CHINESE);
  });

  it("names a project the file does not have, and options that are not valid", () => {
    const store = memoryStore();
    const bundle = exported();
    expect(refusal(() => store.previewProjectDataImport({ bundle, projectId: "synthetic-absent" }))).toEqual({
      zh: "所選專案不在匯入檔中。",
      en: "The selected project is not in the import file.",
    });
    const options = refusal(() => ValidatedProjectDataImport.from({ bundle }).withOptions({ strategy: 7 }));
    expect(options.zh).toMatch(/^匯入選項格式錯誤：/);
    expect(options.en).toMatch(/^The import options are not valid: /);
  });

  it("bounds each language by itself, and keeps one text where there is one", () => {
    const long = new ProjectDataTransferError("invalid_input", { "zh-TW": "字".repeat(9_000), "en-US": "short" });
    expect(long.message.length).toBeLessThan(9_000);
    expect(long.describe("en-US")).toBe("short");
    expect(new ProjectDataTransferError("invalid_input", "plain").describe("en-US")).toBe("plain");
  });
});
