import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isDisplayLanguage, writeDisplayLanguage } from "../../plugins/work-intelligence/scripts/display-language.mjs";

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

it("accepts only the two tags", () => {
  expect(["zh-TW", "en-US", "en", "zh", "", undefined].filter(isDisplayLanguage)).toEqual(["zh-TW", "en-US"]);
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
