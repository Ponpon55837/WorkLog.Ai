import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const MODULE = pathToFileURL(resolve(import.meta.dirname, "../../packages/core/src/day-boundaries.ts")).href;
/** Either side of midnight in every offset below, in both halves of a year. */
const INSTANTS = ["2026-01-01T03:30:00.000Z", "2026-07-01T19:00:00.000Z", "2026-07-01T23:59:59.000Z"];

/** A `TZ` value and the zone a host set to it reads as. */
const HOSTS: Array<[string, string]> = [
  ["CST-8", "Etc/GMT-8"],
  ["JST-9", "Etc/GMT-9"],
  ["UTC+8", "Etc/GMT+8"],
  ["EST5", "Etc/GMT+5"],
  ["GMT+8", "Etc/GMT+8"],
  ["UTC-14", "Etc/GMT-14"],
  ["UTC+12", "Etc/GMT+12"],
  ["GMT", "UTC"],
  ["", "UTC"],
  ["Foo", "UTC"],
  ["EST5EDT", "EST5EDT"],
  ["Asia/Taipei", "Asia/Taipei"],
];

interface Reading {
  zone: string;
  days: Array<{ fromZone: string; fromDate: string; startFromZone: string; startFromDate: string }>;
}

/** Reads the zone and its days in a process of its own, since `TZ` is read when a process starts. */
function readHost(tz: string): Reading {
  const script = `
    const zones = await import(${JSON.stringify(MODULE)});
    const zone = zones.localTimeZone();
    const pad = (value) => String(value).padStart(2, "0");
    const days = ${JSON.stringify(INSTANTS)}.map((instant) => {
      const local = new Date(instant);
      const fromDate = [local.getFullYear(), pad(local.getMonth() + 1), pad(local.getDate())].join("-");
      const fromZone = zones.calendarDateIn(zone, instant);
      return {
        fromZone,
        fromDate,
        startFromZone: zones.dayStartIn(zone, fromZone),
        startFromDate: new Date(local.getFullYear(), local.getMonth(), local.getDate()).toISOString(),
      };
    });
    process.stdout.write(JSON.stringify({ zone, days }));
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, TZ: tz },
    encoding: "utf8",
  });
  return JSON.parse(output) as Reading;
}

// Windows reads `TZ` by its own rules, so these values name other offsets there.
describe.skipIf(process.platform === "win32")("the local time zone against the host's own dates", () => {
  it.each(HOSTS)("reads TZ=%j as %s with the same today and day start as Date", (tz, expected) => {
    const { zone, days } = readHost(tz);
    expect(zone).toBe(expected);
    for (const day of days) {
      expect(day.fromZone).toBe(day.fromDate);
      expect(day.startFromZone).toBe(day.startFromDate);
    }
  });
});
