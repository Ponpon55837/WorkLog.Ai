import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { nextTick, watchEffect } from "vue";
import {
  catalogEntries,
  detectLocale,
  loadCatalog,
  locale,
  t,
  translatedOptions,
  translatedRecord,
} from "../../../apps/web/src/i18n/index.js";
import { verificationStatus } from "../../../apps/web/src/utils/status.js";

const SOURCES = import.meta.glob(["../../../apps/web/src/**/*.{ts,vue}", "!../../../apps/web/src/i18n/**"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const CATALOGS = import.meta.glob("../../../apps/web/src/i18n/locales/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;
const KEY = /^[a-z][A-Za-z]*(\.[A-Za-z0-9]+)+$/;
const DATA_MARKERS = new Set(["資料不足"]);

function collectStrings(code: string, found: string[]): void {
  let index = 0;
  while (index < code.length) {
    if (code.startsWith("//", index) && code[index - 1] !== ":") {
      const end = code.indexOf("\n", index);
      if (end < 0) return;
      index = end;
    } else if (code.startsWith("/*", index)) {
      index = code.indexOf("*/", index) + 2;
    } else if (code.startsWith("<!--", index)) {
      index = code.indexOf("-->", index) + 3;
    } else if (code[index] === '"' || code[index] === "'") {
      const quote = code[index];
      let end = index + 1;
      let text = "";
      while (end < code.length && code[end] !== quote && code[end] !== "\n") {
        if (code[end] === "\\") {
          text += code[end + 1];
          end += 2;
        } else {
          text += code[end];
          end += 1;
        }
      }
      if (code[end] === quote) {
        if (/['`]/.test(text) && /\bt\(/.test(text)) collectStrings(text, found);
        else found.push(text);
      }
      index = end + 1;
    } else {
      index += 1;
    }
  }
}

/** `JSON.parse` keeps only the last of two equal names, so the text itself is read. */
function duplicateKeys(json: string): string[] {
  const objects: Set<string>[] = [];
  const found: string[] = [];
  for (const [token, name, colon] of json.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}]/g)) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (name && colon) {
      const keys = objects.at(-1)!;
      const key = JSON.parse(name) as string;
      if (keys.has(key)) found.push(key);
      keys.add(key);
    }
  }
  return found;
}

function placeholders(text: string): string {
  return [...new Set(text.match(/\{\w+\}/g) ?? [])].sort().join();
}

beforeAll(() => loadCatalog("en-US"));

afterEach(() => {
  locale.value = "zh-TW";
});

describe("message catalogs", () => {
  const strings: string[] = [];
  for (const code of Object.values(SOURCES)) collectStrings(code, strings);
  const zhTW = catalogEntries("zh-TW");
  let enUS: Readonly<Record<string, string>> = {};

  beforeAll(async () => {
    await loadCatalog("en-US");
    enUS = catalogEntries("en-US");
  });

  it("reads the web sources", () => {
    expect(Object.keys(SOURCES).length).toBeGreaterThan(100);
  });

  it("gives zh-TW and en-US the same keys", () => {
    expect(Object.keys(enUS).filter((key) => !(key in zhTW))).toEqual([]);
    expect(Object.keys(zhTW).filter((key) => !(key in enUS))).toEqual([]);
  });

  it("names no key twice in one object", () => {
    expect(Object.keys(CATALOGS)).toHaveLength(2);
    for (const [path, json] of Object.entries(CATALOGS)) expect(duplicateKeys(json), path).toEqual([]);
  });

  it("keeps every {placeholder} in both languages and leaves no message empty", () => {
    const broken = Object.keys(zhTW).filter((key) => placeholders(zhTW[key]!) !== placeholders(enUS[key] ?? ""));
    expect(broken).toEqual([]);
    expect(Object.keys(zhTW).filter((key) => !zhTW[key] || !enUS[key])).toEqual([]);
  });

  it("keeps interface text out of the code: no Chinese literal outside the catalogs", () => {
    const hardCoded = strings.filter((text) => CJK.test(text) && !DATA_MARKERS.has(text));
    expect(hardCoded).toEqual([]);
  });

  it("has one English word for overturning a decision", () => {
    const overturning = Object.keys(zhTW).filter((key) => zhTW[key]!.includes("推翻"));
    expect(overturning.filter((key) => /reject/i.test(enUS[key]!))).toEqual([]);
  });

  it("has no keys the code no longer uses", () => {
    const used = new Set(strings.filter((text) => KEY.test(text)));
    expect(Object.keys(zhTW).filter((key) => !used.has(key))).toEqual([]);
  });
  // A key missing from the catalogs is a type error: t() only accepts MessageKey, so vue-tsc catches it.
});

describe("t()", () => {
  it("returns the current locale's text", () => {
    expect(t("common.refresh")).toBe("重新整理");
    locale.value = "en-US";
    expect(t("common.refresh")).toBe("Refresh");
  });

  it("fills placeholders", () => {
    expect(t("projects.locationOfUpdated", { name: "WorkLog" })).toBe("WorkLog 的位置已更新。");
    locale.value = "en-US";
    expect(t("projects.locationOfUpdated", { name: "WorkLog" })).toBe("Location of WorkLog updated.");
  });

  it("picks the singular English form for a count of one", () => {
    expect(t("dashboard.activityTotal", { count: 1 })).toBe("近 53 週記錄 1 個 Session");
    locale.value = "en-US";
    expect(t("dashboard.activityTotal", { count: 1 })).toBe("1 Session recorded in the past 53 weeks");
    expect(t("dashboard.activityTotal", { count: "1" })).toBe("1 Session recorded in the past 53 weeks");
    expect(t("dashboard.activityTotal", { count: 3 })).toBe("3 Sessions recorded in the past 53 weeks");
  });

  it("counts each number of an English message on its own", () => {
    locale.value = "en-US";
    expect(t("manage.backupCount", { count: 1, size: "2.0 MB" })).toBe("1 backup · 2.0 MB in total");
    expect(t("manage.agentsItemsToHandle", { count: 1 })).toBe("1 item needs attention.");
    expect(t("reports.sessionsEvents", { sessionCount: 1, eventCount: 1 })).toBe("1 work item · 1 event");
    expect(t("reports.sessionsEvents", { sessionCount: 2, eventCount: 1 })).toBe("2 work items · 1 event");
    expect(t("knowledge.trustContradicted", { confirmed: 2, contradicted: 1 })).toContain("2 times and wrong 1 time.");
  });

  // "Today" and "Yesterday" come with a capital, so an English message gives them a place of their own:
  // its start, a bracket, or what follows a colon.
  it.each([
    ["knowledge.changed", "when"],
    ["knowledge.staleRowWhy", "value"],
    ["attention.detail.staleChanged", "when"],
    ["attention.detail.staleReported", "when"],
    ["manage.lastBackupDone", "time"],
    ["manage.lastWorkStored", "time"],
    ["threads.lead", "time"],
    ["threads.fold", "day"],
    ["threads.foldSmooth", "day"],
    ["threads.foldWith", "day"],
  ] as const)("puts a named day where English takes one: %s", (key, name) => {
    locale.value = "en-US";
    for (const count of [1, 2]) expect(t(key, { count, [name]: "Today 11:52" })).toMatch(/(?:^|\(|: )Today 11:52/);
  });

  it("keeps the sentences of the status page apart in English", () => {
    locale.value = "en-US";
    for (const first of [t("manage.noWorkStored"), t("manage.lastWorkStored", { time: "11:52" })])
      for (const next of [t("manage.firstBackupTomorrow"), t("manage.lastBackupDone", { time: "11:52" })])
        expect(first + next).toMatch(/\. [A-Z]/);
  });

  it("counts work in English by the piece or the Session, never as “a work”", () => {
    const broken = Object.entries(catalogEntries("en-US")).filter(([, text]) =>
      /\ba work\b(?! (?:item|record|session|intelligence))/i.test(text),
    );
    expect(broken).toEqual([]);
    locale.value = "en-US";
    expect(t("manage.workCount", { n: 1 })).toBe("1 piece of work");
    expect(t("manage.deleteThisProjectCountHint", { n: 1 })).toContain("its 1 piece of work,");
  });

  it("gives words with two meanings their own keys", () => {
    locale.value = "en-US";
    expect(t("reports.unit.weeks")).toBe("weeks");
    expect(t("common.week")).toBe("Week");
  });

  it("keeps constant label maps in step with the locale", async () => {
    const labels = translatedRecord({ ok: "status.healthy" });
    const [option] = translatedOptions([{ value: "a", label: "showcase.all" }], "label");
    const seen: string[] = [];
    const stop = watchEffect(() => seen.push(verificationStatus.passed.label));
    expect(labels.ok).toBe(t("status.healthy"));
    locale.value = "en-US";
    await nextTick();
    expect(labels.ok).toBe("Healthy");
    expect(option?.label).toBe("All");
    expect(seen).toEqual(["通過", "Passed"]);
    stop();
  });
});

describe("detectLocale", () => {
  it("picks Chinese for any zh browser language and English otherwise", () => {
    expect(detectLocale(["zh-TW", "en"])).toBe("zh-TW");
    expect(detectLocale(["zh-CN"])).toBe("zh-TW");
    expect(detectLocale(["en-US", "zh-TW"])).toBe("en-US");
    expect(detectLocale(["ja"])).toBe("en-US");
    expect(detectLocale(undefined)).toBe("zh-TW");
    expect(detectLocale([])).toBe("zh-TW");
  });
});
