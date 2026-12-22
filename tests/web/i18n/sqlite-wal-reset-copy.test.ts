import { describe, expect, it } from "vitest";
import enUS from "../../../apps/web/src/i18n/locales/en-US.json";
import zhTW from "../../../apps/web/src/i18n/locales/zh-TW.json";
import rootPackage from "../../../package.json";

const MINIMUM_NODE_VERSION = /^>=\s*(\d+\.\d+\.\d+)/.exec(rootPackage.engines.node)![1]!;

describe("SQLite WAL-reset advice on the status page", () => {
  // The supported minimum bundles a fixed SQLite, so the advice names it.
  for (const [locale, messages] of [
    ["zh-TW", zhTW],
    ["en-US", enUS],
  ] as const) {
    it(`${locale} points at the minimum Node.js and names the system SQLite case`, () => {
      const body = messages.systemStatus.sqliteWalResetBody;
      expect(body).toContain(MINIMUM_NODE_VERSION);
      expect(body).toContain("3.51.3");
      expect(body).toContain("{version}");
      expect(body).not.toMatch(/Node\.js[^。.]*3\.50\.7/);
      expect(body).toMatch(/系統|system/);
      // Above the minimum only a Node.js linked to another SQLite shows this, so the version is not called bundled.
      expect(body).not.toMatch(/內建 SQLite \{version\}|bundled SQLite \{version\}/);
    });
  }
});
