import { execFileSync } from "node:child_process";
import { copyFileSync, rmSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_WINDOWS_SYSTEM_ROOT,
  powerShellSingleQuoted,
  windowsCommandShell,
  windowsPowerShell,
  windowsSystem32Directory,
  windowsSystemRoot,
  windowsSystemTool,
} from "../../packages/shared/src/windows-system-tool.js";
import { currentUserSid } from "../../scripts/desktop-runtime-spike/secure-directory.mjs";
import { execBounded } from "../helpers/bounded-process.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const REAL_SID = /^S-1-5-21(?:-\d+)+$/;
const WHOAMI_ARGUMENTS = ["/user", "/fo", "csv", "/nh"];
/** Only a process that hangs is stopped here: twice the longest cold start of 172 on the Windows runners, 65.8 s. */
const POWERSHELL_HANG_MS = 132_000;
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A directory that holds a fake `whoami.exe` (a copy of node.exe, which rejects `/user` as Git's coreutils one does). */
function directoryWithFakeWhoami(): string {
  const directory = makeTemporaryDirectory("wi-fake-whoami-");
  directories.push(directory);
  copyFileSync(process.execPath, path.join(directory, "whoami.exe"));
  return directory;
}

describe("windowsSystemRoot", () => {
  it("uses SystemRoot when it is an absolute Windows path", () => {
    expect(windowsSystemRoot({ SystemRoot: "D:\\Windows" })).toBe("D:\\Windows");
  });

  it("reads the variable name case-insensitively, as a plain object does not", () => {
    expect(windowsSystemRoot({ SYSTEMROOT: "E:\\Win" })).toBe("E:\\Win");
    expect(windowsSystemRoot({ systemroot: "E:\\Win" })).toBe("E:\\Win");
  });

  it.each([{}, { SystemRoot: "" }, { SystemRoot: undefined }, { SystemRoot: "Windows" }, { SystemRoot: "\\Windows" }])(
    "falls back to C:\\Windows for %j",
    (env) => {
      expect(windowsSystemRoot(env)).toBe(DEFAULT_WINDOWS_SYSTEM_ROOT);
    },
  );

  it("ignores windir and PATH, which a caller may control", () => {
    expect(windowsSystemRoot({ windir: "D:\\Other", Path: "C:\\Git\\usr\\bin" })).toBe("C:\\Windows");
  });
});

describe("windowsSystemTool", () => {
  const env = { SystemRoot: "D:\\Windows" };

  it("returns an absolute Windows path under System32, whatever the host platform", () => {
    expect(windowsSystemTool("whoami.exe", env)).toBe("D:\\Windows\\System32\\whoami.exe");
    expect(path.win32.isAbsolute(windowsSystemTool("icacls.exe", env))).toBe(true);
    expect(windowsSystem32Directory(env)).toBe("D:\\Windows\\System32");
  });

  it("tolerates a trailing separator in SystemRoot", () => {
    expect(windowsSystemTool("schtasks.exe", { SystemRoot: "D:\\Windows\\" })).toBe(
      "D:\\Windows\\System32\\schtasks.exe",
    );
  });

  it("uses the default root without SystemRoot", () => {
    expect(windowsSystemTool("taskkill.exe", {})).toBe("C:\\Windows\\System32\\taskkill.exe");
  });

  it.each(["", "..\\evil.exe", "C:\\Git\\usr\\bin\\whoami.exe", "a/b.exe", ".hidden", "who ami.exe"])(
    "refuses %j, which is not a plain file name",
    (name) => {
      expect(() => windowsSystemTool(name, env)).toThrow(RangeError);
    },
  );

  it("finds PowerShell 5.1 under System32\\WindowsPowerShell\\v1.0", () => {
    expect(windowsPowerShell(env)).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  it("always names System32\\cmd.exe and ignores ComSpec", () => {
    expect(windowsCommandShell({ ...env, ComSpec: "C:\\Git\\usr\\bin\\cmd.exe" })).toBe(
      "D:\\Windows\\System32\\cmd.exe",
    );
    expect(windowsCommandShell({})).toBe("C:\\Windows\\System32\\cmd.exe");
  });
});

describe.skipIf(process.platform !== "win32")("on Windows with a look-alike whoami.exe first on PATH", () => {
  it("a bare name runs the look-alike, the resolved path runs the real tool", () => {
    const fake = directoryWithFakeWhoami();
    const env = { ...process.env, PATH: `${fake};${process.env.PATH ?? ""}` };
    expect(() => execFileSync("whoami.exe", WHOAMI_ARGUMENTS, { env, encoding: "utf8", stdio: "pipe" })).toThrow();
    const output = execFileSync(windowsSystemTool("whoami.exe", env), WHOAMI_ARGUMENTS, { env, encoding: "utf8" });
    expect(output.trim()).toMatch(/,"S-1-5-21(?:-\d+)+"$/);
  });

  it("the spike helper reads the real SID", () => {
    const fake = directoryWithFakeWhoami();
    const original = process.env.PATH;
    process.env.PATH = `${fake};${original ?? ""}`;
    try {
      expect(currentUserSid()).toMatch(REAL_SID);
    } finally {
      process.env.PATH = original;
    }
  });
});

/** PowerShell ends a single-quoted string at U+0027 and at the typographic U+2018, U+2019, U+201A and U+201B. */
const QUOTES = ["'", "\u2018", "\u2019", "\u201a", "\u201b"];

/** The value of a script that is one single-quoted string, as PowerShell's tokenizer reads it; undefined for any other. */
function decodedString(script: string): string | undefined {
  if (!QUOTES.includes(script.charAt(0))) return undefined;
  let value = "";
  for (let index = 1; index < script.length; index += 1) {
    if (QUOTES.includes(script.charAt(index))) {
      // Two quotes in a row, of any two kinds, are one character: the second.
      index += 1;
      if (index === script.length) return value;
      if (!QUOTES.includes(script.charAt(index))) return undefined;
    }
    value += script.charAt(index);
  }
  return undefined;
}

/** Every string of up to `length` characters of `alphabet`, the empty one first. */
function everyString(alphabet: readonly string[], length: number): string[] {
  const strings = [""];
  let longest = strings;
  for (let size = 1; size <= length; size += 1) {
    longest = longest.flatMap((value) => alphabet.map((character) => value + character));
    strings.push(...longest);
  }
  return strings;
}

describe("powerShellSingleQuoted", () => {
  // It ends with each two of the five in a row, which is where the tokenizer could differ from `decodedString`.
  const QUOTED_INPUT = `C:\\Users\\John\u2019s ‘a’ ‚b‛ it's $x \`y %OS% 中文 (1) & ! ${QUOTES.flatMap((first) => QUOTES.map((second) => first + second)).join(" ")}`;

  it("doubles each of the five single-quote characters and nothing else", () => {
    expect(powerShellSingleQuoted("a'b")).toBe("'a''b'");
    expect(powerShellSingleQuoted("John\u2019s")).toBe("'John\u2019\u2019s'");
    expect(powerShellSingleQuoted("\u2018\u201a\u201b")).toBe("'\u2018\u2018\u201a\u201a\u201b\u201b'");
    expect(powerShellSingleQuoted('$x `y %OS% "z"')).toBe("'$x `y %OS% \"z\"'");
    expect(powerShellSingleQuoted("")).toBe("''");
  });

  it("is read back as the same value, for every string of up to four characters of twelve", () => {
    const values = everyString([...QUOTES, '"', "`", "$", "\\", " ", "\n", "a"], 4);
    expect(values).toHaveLength(1 + 12 + 12 ** 2 + 12 ** 3 + 12 ** 4);
    expect(values.filter((value) => decodedString(powerShellSingleQuoted(value)) !== value)).toEqual([]);
  });

  it.runIf(process.platform === "win32")(
    "round-trips through the real Windows PowerShell unchanged",
    { timeout: POWERSHELL_HANG_MS },
    () => {
      const script = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write(${powerShellSingleQuoted(QUOTED_INPUT)})`;
      const output = execBounded(
        windowsPowerShell(),
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
        { timeoutMs: POWERSHELL_HANG_MS, windowsHide: true },
      );
      expect(output).toBe(QUOTED_INPUT);
    },
  );
});
