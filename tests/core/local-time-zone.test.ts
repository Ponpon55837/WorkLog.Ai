import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalTimeZone, isTimeZone, localTimeZone, readingZone } from "../../packages/core/src/index.js";
import { viewerTimeZone } from "../../apps/web/src/utils/time-zone.js";

/** Values of TZ under which Node reports a fixed offset, a slashless name, nothing or `Etc/Unknown`. */
const HOSTS = ["GMT", "EST5EDT", "CST6CDT", "CST-8", "UTC0", "Factory", "garbage", "", "Asia/Taipei"];
const SLASHLESS = ["CET", "EET", "EST", "MST", "HST", "MET", "WET", "GB", "PRC", "ROC", "NZ-CHAT", "Zulu", "GMT0"];
const hostZone = process.env.TZ;

afterEach(() => {
  vi.restoreAllMocks();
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

/** Stands in for a host without a zone name: `TZ` alone cannot give one every offset. */
function namelessHost(january: number, july: number): void {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({} as Intl.ResolvedDateTimeFormatOptions);
  vi.spyOn(Date.prototype, "getTimezoneOffset").mockImplementation(function (this: Date) {
    return -(this.getMonth() === 0 ? january : july);
  });
}

describe("a host without a zone name", () => {
  it.each([
    ["a daylight saving change", -300, -240],
    ["a part hour", 330, 330],
    ["fifteen hours east", 900, 900],
    ["thirteen hours west", -780, -780],
  ])("reads %s as UTC", (_case, january, july) => {
    namelessHost(january, july);
    expect(localTimeZone()).toBe("UTC");
  });

  it.each([
    [480, "Etc/GMT-8"],
    [-300, "Etc/GMT+5"],
  ])("reads %i minutes east all year as %s", (offset, zone) => {
    namelessHost(offset, offset);
    expect(localTimeZone()).toBe(zone);
  });
});
