import { describe, expect, it } from "vitest";
import {
  checkText,
  maintenanceMessages,
  maintenanceSuccessText,
} from "../../packages/desktop-core/src/shell/maintenance-i18n.js";
import { restoreMessages, runSuccessText } from "../../packages/desktop-core/src/shell/restore-i18n.js";

const LOCALES = ["zh-TW", "en"] as const;
const AT = "2026-09-25T01:00:00.000Z";
const restored = { ok: true as const, projects: 1, sessions: 2 };

describe("the restore and check messages name rows that point nowhere (#665)", () => {
  it.each(LOCALES)("says how many after a restore in %s, and nothing for none", (locale) => {
    const messages = restoreMessages(locale);
    const plain = runSuccessText(messages, restored);
    const counted = runSuccessText(messages, { ...restored, foreignKeyViolations: 3 });
    expect(counted).toBe(`${plain} ${messages.doneViolations.replace("{count}", "3")}`);
    expect(runSuccessText(messages, { ...restored, foreignKeyViolations: 0 })).toBe(plain);
  });

  it.each(LOCALES)("says how many after an integrity check in %s, and nothing for none", (locale) => {
    const messages = maintenanceMessages(locale);
    const added = ` ${messages.checkViolations.replace("{count}", "4")}`;
    const done = maintenanceSuccessText(messages, { ok: true, mode: "check" });
    expect(maintenanceSuccessText(messages, { ok: true, mode: "check", foreignKeyViolations: 4 })).toBe(done + added);
    const line = checkText(messages, locale, { ok: true, at: AT });
    expect(checkText(messages, locale, { ok: true, at: AT, foreignKeyViolations: 4 })).toBe(line + added);
  });
});
