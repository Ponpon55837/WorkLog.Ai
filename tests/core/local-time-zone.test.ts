import { afterEach, describe, expect, it } from "vitest";
import { canonicalTimeZone, isTimeZone, readingZone } from "../../packages/core/src/index.js";
import { localTimeZone } from "../../packages/shared/src/index.js";
import { viewerTimeZone } from "../../apps/web/src/utils/time-zone.js";

/** Values of TZ under which Node reports a fixed offset, a slashless name, nothing or `Etc/Unknown`. */
const HOSTS = ["GMT", "EST5EDT", "CST6CDT", "CST-8", "UTC0", "Factory", "garbage", "", "Asia/Taipei"];
const SLASHLESS = ["CET", "EET", "EST", "MST", "HST", "MET", "WET", "GB", "PRC", "ROC", "NZ-CHAT", "Zulu", "GMT0"];
const hostZone = process.env.TZ;

afterEach(() => {
  if (hostZone === undefined) delete process.env.TZ;
  else process.env.TZ = hostZone;
});

describe("the local time zone", () => {
  it.each(HOSTS)("is a name its own check accepts when TZ is %j", (tz) => {
    process.env.TZ = tz;
    for (const zone of [localTimeZone(), viewerTimeZone(), readingZone(undefined)]) {
      expect(isTimeZone(zone)).toBe(true);
    }
  });

  it("accepts every zone name the runtime knows, and its canonical spelling", () => {
    for (const name of [...Intl.supportedValuesOf("timeZone"), ...SLASHLESS]) {
      expect([name, isTimeZone(name)]).toEqual([name, true]);
      expect([name, isTimeZone(canonicalTimeZone(name))]).toEqual([name, true]);
    }
  });

  it("still refuses fixed offsets", () => {
    for (const offset of ["+08:00", "+0800", "-05:00", "+00:00", "Etc/Unknown"]) {
      expect([offset, isTimeZone(offset)]).toEqual([offset, false]);
    }
  });
});
