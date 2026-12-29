import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "../helpers/process-limit.js";

const START = Date.UTC(2026, 11, 27, 16, 50, 19);
const PROCESS_ID = process.pid + 1;
/** How long the product waits for the system's answer. */
const LOOKUP_LIMIT_MS = 5_000;

let answer: (script: string) => string = () => "";
const run = (_command: string, args: readonly string[]): string => answer(args.at(-1)!).trim();

/** What Windows PowerShell prints of a start: a number as it is, a date in the calendar of the user's region. */
function powerShell(locale: string): (script: string) => string {
  return (script) => {
    if (script.endsWith(".ToUnixTimeSeconds()")) return `${START / 1000}\r\n`;
    const date = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(START);
    const part = (type: string) => date.find((each) => each.type === type)!.value;
    return `${part("year")}-${part("month")}-${part("day")} 16:50:19\r\n`;
  };
}

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(() => {
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  vi.resetModules();
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
});

describe("when a process started", () => {
  it.each(["en-US", "th-TH", "ar-SA-u-ca-islamic-umalqura", "fa-IR"])(
    "is the same on a Windows of %s",
    async (locale) => {
      answer = powerShell(locale.replace("-u-ca-islamic-umalqura", ""));
      const { isProcessFrom } = await import("../../packages/shared/src/process-start.js");
      expect(isProcessFrom(PROCESS_ID, START / 1000, run)).toBe(true);
      expect(isProcessFrom(PROCESS_ID, START / 1000 - 60, run)).toBe(false);
    },
  );

  it("tells another process only when the system tells another start", async () => {
    const { isProcessFrom, UNKNOWN_START } = await import("../../packages/shared/src/process-start.js");
    answer = () => {
      throw new Error("There is no such process, or it is not ours to ask about.");
    };
    expect(isProcessFrom(PROCESS_ID, START / 1000, run)).toBe(true);
    answer = () => "not a start";
    expect(isProcessFrom(PROCESS_ID, START / 1000, run)).toBe(true);
    answer = powerShell("en-US");
    expect(isProcessFrom(PROCESS_ID, UNKNOWN_START, run)).toBe(true);
  });

  // Linux has the `ps` that macOS is asked with, so what the system really prints is read there too. A busy machine may
  // not answer within the limit of the question, and only then may another start pass for this one.
  it("is what the system says of a running process, or unknown when it does not say in time", commands(2), async () => {
    Object.defineProperty(process, "platform", {
      ...platform,
      value: platform.value === "win32" ? "win32" : "darwin",
    });
    const { isProcessFrom } = await import("../../packages/shared/src/process-start.js");
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"], { stdio: "ignore" });
    try {
      await once(child, "spawn");
      const startedAt = Date.now() / 1000;
      expect(isProcessFrom(child.pid!, startedAt)).toBe(true);
      const asked = performance.now();
      const unanswered = isProcessFrom(child.pid!, startedAt - 60);
      if (unanswered) expect(performance.now() - asked).toBeGreaterThan(LOOKUP_LIMIT_MS * 0.9);
    } finally {
      child.kill();
    }
  });
});
