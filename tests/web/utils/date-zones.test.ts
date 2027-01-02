/// <reference types="node" />
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, it } from "vitest";

const probe = join(dirname(fileURLToPath(import.meta.url)), "helpers/calendar-probe.mjs");
const run = promisify(execFile);

// Zones whose clocks never change, change overnight (London) and skip midnight itself (Santiago, Cairo).
describe.concurrent.each(["GMT", "Europe/London", "America/Santiago", "Africa/Cairo", "Asia/Taipei"])(
  "calendar days in %s",
  (zone) => {
    it("counts one day back to yesterday and draws every day of a period", { timeout: 30_000 }, async ({ expect }) => {
      const { stdout } = await run(process.execPath, [probe], { env: { ...process.env, TZ: zone } });
      expect(JSON.parse(stdout)).toEqual({ yesterday: [], timeline: [] });
    });
  },
);
