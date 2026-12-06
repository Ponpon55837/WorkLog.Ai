import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, describe, expect, it } from "vitest";
import { createUserServicePlan } from "../../apps/server/src/user-service.js";
import { windowsSystemTool } from "../../packages/shared/src/windows-system-tool.js";

// Task Scheduler itself reads the Task XML that `pnpm service:install` writes: what it expands is what the refusal
// rules in renderWindowsTask rest on. Windows CI must run this, as Linux CI must run systemd-analyze verify.
const MARKER = "WIMARKER693";
const WAIT_MS = 30_000;
const root = process.platform === "win32" ? realpathSync.native(mkdtempSync(join(tmpdir(), "wi-task-"))) : "";

interface RunnerRecord {
  argv: string[];
  cwd: string;
}

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function schtasks(args: string[]): string {
  return execFileSync(windowsSystemTool("schtasks.exe"), args, { encoding: "utf8", windowsHide: true });
}

/** A checkout whose scripts/service-runner.mjs only records the argv and cwd Task Scheduler gave it. */
function fakeCheckout(repositoryRoot: string, outputPath: string): void {
  mkdirSync(join(repositoryRoot, "scripts"), { recursive: true });
  writeFileSync(
    join(repositoryRoot, "scripts", "service-runner.mjs"),
    [
      'import { renameSync, writeFileSync } from "node:fs";',
      `const output = ${JSON.stringify(outputPath)};`,
      "writeFileSync(`${output}.tmp`, JSON.stringify({ argv: process.argv.slice(1), cwd: process.cwd() }));",
      "renameSync(`${output}.tmp`, output);",
      "",
    ].join("\n"),
  );
}

/**
 * The plan's own Task XML with only the trigger and principal swapped: CI has no interactive logon, so the task runs as
 * SYSTEM on demand. The Exec action, the part under test, is kept as written.
 */
function taskXml(repositoryRoot: string): string {
  const plan = createUserServicePlan({
    platform: "win32",
    homeDirectory: join(root, "home"),
    repositoryRoot,
    environment: {
      USERPROFILE: join(root, "home"),
      LOCALAPPDATA: join(root, "local"),
      WORK_INTELLIGENCE_DB: join(repositoryRoot, "data", "work-intelligence.sqlite"),
    },
    nodeExecutable: process.execPath,
    packageManagerExecutable: "C:\\pnpm\\pnpm.cmd",
    userId: "S-1-5-18",
  });
  return (plan.files[0]?.contents ?? "")
    .replace(/<Triggers>[\s\S]*?<\/Triggers>/, "<Triggers />")
    .replace("<LogonType>InteractiveToken</LogonType>", "<LogonType>ServiceAccount</LogonType>");
}

async function runTask(xml: string, outputPath: string): Promise<RunnerRecord> {
  const name = `\\WorkLogAi-test-693-${process.pid}-${Math.random().toString(36).slice(2)}`;
  const xmlPath = join(root, `${name.slice(1)}.xml`);
  writeFileSync(xmlPath, String.fromCharCode(0xfeff) + xml, { encoding: "utf16le" });
  schtasks(["/Create", "/TN", name, "/XML", xmlPath, "/F"]);
  try {
    schtasks(["/Run", "/TN", name]);
    const deadline = Date.now() + WAIT_MS;
    while (!existsSync(outputPath) && Date.now() < deadline) await new Promise((done) => setTimeout(done, 250));
    if (!existsSync(outputPath)) {
      const query = schtasks(["/Query", "/TN", name, "/V", "/FO", "LIST"]);
      throw new Error(`The scheduled task did not start the runner within ${WAIT_MS} ms.\n${query}\n${xml}`);
    }
    return JSON.parse(readFileSync(outputPath, "utf8")) as RunnerRecord;
  } finally {
    schtasks(["/Delete", "/TN", name, "/F"]);
  }
}

describe.runIf(process.platform === "win32" && Boolean(process.env.CI))("Windows Task Scheduler expansion", () => {
  it.each([
    ["spaces", "a b"],
    ["&, parentheses, @, ^ and !", "R&D (x) @y ^z !q"],
    ["a lone % in two folders with a separator between", "100% done\\50% x"],
    ["straight and typographic apostrophes", "'r \u2019s"],
    ["non-ASCII", "中文 資料夾"],
  ])(
    "passes a path with %s through unchanged",
    async (_case, folder) => {
      const repositoryRoot = join(root, folder);
      const outputPath = join(root, `out-${Math.random().toString(36).slice(2)}.json`);
      fakeCheckout(repositoryRoot, outputPath);
      const record = await runTask(taskXml(repositoryRoot), outputPath);
      expect(record.cwd).toBe(repositoryRoot);
      expect(record.argv.slice(0, 3)).toEqual([
        join(repositoryRoot, "scripts", "service-runner.mjs"),
        repositoryRoot,
        join(repositoryRoot, "data", "work-intelligence.sqlite"),
      ]);
    },
    WAIT_MS * 2,
  );

  it.each([
    ["expands %OS%, which is why paired % is refused", "x%OS%y", "xWindows_NTy"],
    ["replaces $(Arg0), which is why it is refused", "x$(Arg0)y", "xy"],
    ["keeps an undefined %NAME% as written", "x%WI_UNDEFINED_693%y", "x%WI_UNDEFINED_693%y"],
  ])(
    "%s",
    async (_case, written, expected) => {
      const outputPath = join(root, `out-${Math.random().toString(36).slice(2)}.json`);
      // Both folders exist, so the runner starts whichever one Task Scheduler resolves to.
      for (const folder of new Set([written, expected])) fakeCheckout(join(root, folder), outputPath);
      const xml = taskXml(join(root, MARKER)).replaceAll(MARKER, () => written);
      const record = await runTask(xml, outputPath);
      expect(
        record.argv[1],
        `Task Scheduler turned ${written} into ${record.argv[1]}; the refusal rules assume ${expected}`,
      ).toBe(join(root, expected));
      expect(record.cwd).toBe(join(root, expected));
    },
    WAIT_MS * 2,
  );
});
