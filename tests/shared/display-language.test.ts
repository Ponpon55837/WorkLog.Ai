import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isDisplayLanguage,
  readDisplayLanguage,
  writeDisplayLanguage,
} from "../../plugins/work-intelligence/scripts/display-language.mjs";
import { execBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";

let directory: string;
let file: string;
let environment: Record<string, string>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "wi-display-language-"));
  file = join(directory, "display-language.json");
  environment = { WORK_INTELLIGENCE_CONFIG_DIR: directory };
});

afterEach(() => {
  chmodSync(directory, 0o700);
  rmSync(directory, { recursive: true, force: true });
});

const posix = process.platform !== "win32";
// A user who can write anywhere (root) sees no refusal from the mode bits.
const root = process.getuid?.() === 0;

describe("reading the display language", () => {
  it.each(["zh-TW", "en-US"] as const)("reads %s", (language) => {
    writeFileSync(file, JSON.stringify({ language }));
    expect(readDisplayLanguage(environment)).toBe(language);
  });

  it("accepts a file of exactly 1 KB and refuses a longer one", () => {
    const text = JSON.stringify({ language: "en-US" });
    writeFileSync(file, text.padEnd(1024, " "));
    expect(readDisplayLanguage(environment)).toBe("en-US");
    writeFileSync(file, text.padEnd(1025, " "));
    expect(readDisplayLanguage(environment)).toBeUndefined();
  });

  it.each([
    ["an empty file", ""],
    ["not JSON", "{ language"],
    ["null", "null"],
    ["another language", '{"language":"en"}'],
    ["no language", "{}"],
  ])("reads %s as nothing", (_name, text) => {
    writeFileSync(file, text);
    expect(readDisplayLanguage(environment)).toBeUndefined();
  });

  it("reads a missing file and a folder as nothing", () => {
    expect(readDisplayLanguage(environment)).toBeUndefined();
    mkdirSync(file);
    expect(readDisplayLanguage(environment)).toBeUndefined();
  });

  // In a process of its own, under a time limit: a blocking open of a FIFO would hang the test's own thread.
  it.skipIf(!posix)("answers at once for a FIFO in the file's place", commands(2), () => {
    execBounded("mkfifo", [file]);
    const module = new URL("../../plugins/work-intelligence/scripts/display-language.mjs", import.meta.url).href;
    const code = `import { readDisplayLanguage } from ${JSON.stringify(module)}; console.log(String(readDisplayLanguage()));`;
    const output = execBounded(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, ...environment },
    });
    expect(output.trim()).toBe("undefined");
  });

  it("accepts only the two tags", () => {
    expect(["zh-TW", "en-US", "en", "zh", "", undefined].filter(isDisplayLanguage)).toEqual(["zh-TW", "en-US"]);
  });
});

describe("writing the display language", () => {
  it("leaves the file alone when it already says so, and replaces it when it does not", () => {
    expect(writeDisplayLanguage("zh-TW", environment)).toBe(true);
    const first = statSync(file, { bigint: true });
    expect(writeDisplayLanguage("zh-TW", environment)).toBe(true);
    const same = statSync(file, { bigint: true });
    expect([same.ino, same.mtimeNs]).toEqual([first.ino, first.mtimeNs]);
    expect(writeDisplayLanguage("en-US", environment)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe('{"language":"en-US"}\n');
    expect(readdirSync(directory)).toEqual(["display-language.json"]);
  });

  it.skipIf(!posix)("writes a file only its owner can read", () => {
    writeDisplayLanguage("en-US", environment);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("answers false, without throwing or leaving a temporary file, when the value cannot be stored", () => {
    mkdirSync(join(file, "occupied"), { recursive: true });
    expect(writeDisplayLanguage("en-US", environment)).toBe(false);
    expect(readdirSync(directory)).toEqual(["display-language.json"]);
  });

  it.skipIf(!posix || root)("answers false for a config directory that refuses writes", () => {
    chmodSync(directory, 0o500);
    expect(writeDisplayLanguage("en-US", environment)).toBe(false);
  });
});

describe("the language of a process without a request", () => {
  const module = new URL("../../plugins/work-intelligence/scripts/display-language.mjs", import.meta.url).href;
  const code = `import { processLanguage, systemLanguage } from ${JSON.stringify(module)}; console.log(systemLanguage(), processLanguage());`;
  // Intl reads the locale when the process starts, so each one is a process of its own.
  const read = (LANG: string): string =>
    execBounded(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, ...environment, LANG, LC_ALL: LANG, LC_MESSAGES: LANG },
    }).trim();

  it.skipIf(!posix)("is the recorded one, else the system's", commands(3), () => {
    expect(read("en_US.UTF-8")).toBe("en-US en-US");
    expect(read("zh_TW.UTF-8")).toBe("zh-TW zh-TW");
    writeDisplayLanguage("zh-TW", environment);
    expect(read("en_US.UTF-8")).toBe("en-US zh-TW");
  });
});
