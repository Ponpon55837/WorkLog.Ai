import { describe, expect, it } from "vitest";
import enUS from "../../../apps/web/src/i18n/locales/en-US.json";
import zhTW from "../../../apps/web/src/i18n/locales/zh-TW.json";

describe("SQLite WAL-reset advice on the status page", () => {
  // Official Node.js builds with SQLite 3.51.3 start at 24.15.0; the doctor gives the same advice.
  for (const [locale, messages] of [
    ["zh-TW", zhTW],
    ["en-US", enUS],
  ] as const) {
    it(`${locale} points at Node.js 24.15.0 and names the system SQLite case`, () => {
      const body = messages.systemStatus.sqliteWalResetBody;
      expect(body).toContain("24.15.0");
      expect(body).toContain("3.51.3");
      expect(body).toContain("{version}");
      expect(body).not.toMatch(/Node\.js[^。.]*3\.50\.7/);
      expect(body).toMatch(/系統|system/);
    });
  }
});
