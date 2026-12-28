import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, describe, expect, it } from "vitest";
import { createUserServicePlan } from "../../apps/server/src/user-service.js";
import {
  powerShellSingleQuoted,
  windowsPowerShell,
  windowsSystemTool,
} from "../../packages/shared/src/windows-system-tool.js";
import { betweenPolls } from "../helpers/waits.js";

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

function planXml(repositoryRoot: string, userId: string): string {
  const plan = createUserServicePlan({
    language: "zh-TW",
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
    userId,
  });
  return plan.files[0]?.contents ?? "";
}

/**
 * The plan's own Task XML with only the trigger and principal swapped: CI has no interactive logon, so the task runs as
 * SYSTEM on demand. Task Scheduler's schema has no LogonType for SYSTEM; the well-known SID alone names it. The Exec
 * action, the part under test, is kept as written.
 */
function taskXml(repositoryRoot: string): string {
  const xml = planXml(repositoryRoot, "S-1-5-18");
  const principal = [
    "<Principals>",
    '    <Principal id="Author">',
    "      <UserId>S-1-5-18</UserId>",
    "      <RunLevel>HighestAvailable</RunLevel>",
    "    </Principal>",
    "  </Principals>",
  ].join("\n");
  const swapped = xml
    .replace(/<Triggers>[\s\S]*?<\/Triggers>/, "<Triggers />")
    .replace(/<Principals>[\s\S]*?<\/Principals>/, principal);
  if (swapped === xml || !swapped.includes("<Triggers />") || !swapped.includes(principal)) {
    throw new Error(`The test could not swap the trigger and principal of the plan's Task XML:\n${xml}`);
  }
  return swapped;
}

function taskName(): string {
  return `\\WorkLogAi-test-693-${process.pid}-${Math.random().toString(36).slice(2)}`;
}

function registerTask(name: string, xml: string): void {
  const xmlPath = join(root, `${name.slice(1)}.xml`);
  writeFileSync(xmlPath, String.fromCharCode(0xfeff) + xml, { encoding: "utf16le" });
  schtasks(["/Create", "/TN", name, "/XML", xmlPath, "/F"]);
}

/**
 * schtasks /Run starts the task with no parameters; the logon trigger passes none either, which is inferred, not measured.
 * Only the Task Scheduler API can pass parameters, which `$(Arg0)`…`$(Arg32)` stand for.
 */
function startTask(name: string, parameter: string | undefined): void {
  if (parameter === undefined) {
    schtasks(["/Run", "/TN", name]);
    return;
  }
  const script = [
    "$service = New-Object -ComObject Schedule.Service",
    "$service.Connect()",
    `[void]$service.GetFolder('\\').GetTask(${powerShellSingleQuoted(name.slice(1))}).Run(${powerShellSingleQuoted(parameter)})`,
  ].join("; ");
  execFileSync(windowsPowerShell(), ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    windowsHide: true,
  });
}

async function runTask(xml: string, outputPath: string, parameter?: string): Promise<RunnerRecord> {
  const name = taskName();
  registerTask(name, xml);
  try {
    startTask(name, parameter);
    const deadline = Date.now() + WAIT_MS;
    while (!existsSync(outputPath) && Date.now() < deadline) await betweenPolls(250);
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
  it("registers the plan's Task XML as written, logon trigger and current-user principal included", () => {
    const userId = /S-1-[0-9-]+/.exec(
      execFileSync(windowsSystemTool("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8" }),
    )?.[0];
    expect(userId).toBeDefined();
    const name = taskName();
    registerTask(name, planXml(join(root, "as written"), userId ?? ""));
    schtasks(["/Delete", "/TN", name, "/F"]);
  });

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
    ["expands %OS%, which is why paired % is refused", "x%OS%y", undefined, "xWindows_NTy"],
    ["keeps an undefined %NAME% as written", "x%WI_UNDEFINED_693%y", undefined, "x%WI_UNDEFINED_693%y"],
    ["keeps $(Arg0) as written when started by schtasks /Run without parameters", "x$(Arg0)y", undefined, "x$(Arg0)y"],
    ["replaces $(Arg0) when started with a parameter, which is why it is refused", "x$(Arg0)y", "zz", "xzzy"],
    [
      "keeps $(ARG0) as written even with a parameter (one sample of another letter case)",
      "x$(ARG0)y",
      "zz",
      "x$(ARG0)y",
    ],
  ])(
    "%s",
    async (_case, written, parameter, expected) => {
      const outputPath = join(root, `out-${Math.random().toString(36).slice(2)}.json`);
      // Both folders exist, so the runner starts whichever one Task Scheduler resolves to.
      for (const folder of new Set([written, expected])) fakeCheckout(join(root, folder), outputPath);
      const xml = taskXml(join(root, MARKER)).replaceAll(MARKER, () => written);
      const record = await runTask(xml, outputPath, parameter);
      expect(
        record.argv[1],
        `Task Scheduler turned ${written} into ${record.argv[1]}; the refusal rules assume ${expected}`,
      ).toBe(join(root, expected));
      expect(record.cwd).toBe(join(root, expected));
    },
    WAIT_MS * 2,
  );
});
