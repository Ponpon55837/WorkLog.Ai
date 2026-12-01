import { describe, expect, it } from "vitest";
import {
  inFirefoxBackgroundTask,
  isExternalBrowser,
  protectedProcessIds,
} from "../../apps/desktop/tests/packaged-smoke/browser-process.js";

const FIREFOX = "C:\\Program Files\\Mozilla Firefox\\firefox.exe";
const DASHBOARD_PORT = 43_210;

function firefox(args: string) {
  return { executable: FIREFOX, commandLine: `"${FIREFOX}" ${args}` };
}

describe("which processes the packaged smoke counts as an external browser", () => {
  it("ignores the Firefox Default Browser Agent that the Windows Task Scheduler runs", () => {
    expect(isExternalBrowser(firefox("--backgroundtask defaultagent do-task 0123456789ABCDEF"), DASHBOARD_PORT)).toBe(
      false,
    );
  });

  it("counts Firefox opened for a URL", () => {
    expect(isExternalBrowser(firefox(`-osint -url http://127.0.0.1:${DASHBOARD_PORT}/`), DASHBOARD_PORT)).toBe(true);
    expect(isExternalBrowser(firefox("https://example.test/"), DASHBOARD_PORT)).toBe(true);
  });

  it("counts a Firefox background task whose command line names the Dashboard", () => {
    expect(
      isExternalBrowser(firefox(`--backgroundtask open http://127.0.0.1:${DASHBOARD_PORT}/`), DASHBOARD_PORT),
    ).toBe(true);
    expect(
      isExternalBrowser(firefox(`--backgroundtask open http://localhost:${DASHBOARD_PORT}/`), DASHBOARD_PORT),
    ).toBe(true);
  });

  it("matches the background-task flag only as a whole argument and only for Firefox", () => {
    expect(isExternalBrowser(firefox("--backgroundtasks defaultagent"), DASHBOARD_PORT)).toBe(true);
    expect(
      isExternalBrowser(
        { executable: undefined, commandLine: "/usr/bin/google-chrome --backgroundtask defaultagent" },
        DASHBOARD_PORT,
      ),
    ).toBe(true);
    expect(isExternalBrowser({ executable: undefined, commandLine: "/usr/bin/firefox --backgroundtask x" })).toBe(
      false,
    );
  });

  it("is not a browser when the executable is none of the browsers", () => {
    expect(isExternalBrowser({ executable: "C:\\Windows\\System32\\conhost.exe", commandLine: "conhost.exe" })).toBe(
      false,
    );
  });
});

describe("children of a Firefox background task", () => {
  const T = Date.parse("2026-11-17T13:26:30Z");
  function ffProc(pid: number, ppid: number, args: string, startedAt?: number) {
    return { pid, ppid, ...firefox(args), startedAt };
  }
  const agent = ffProc(1452, 900, "--backgroundtask defaultagent do-task 0123456789ABCDEF", T);
  const content = ffProc(1232, 1452, "-contentproc -parentBuildID 20261101 -childID 1 tab", T + 6_000);

  it("excludes a -contentproc child whose nearest browser ancestor is a background task", () => {
    expect(isExternalBrowser(content, DASHBOARD_PORT)).toBe(true);
    expect(inFirefoxBackgroundTask(content, [agent, content], DASHBOARD_PORT)).toBe(true);
  });

  it("walks past non-browser processes between the child and the background task", () => {
    const helper = {
      pid: 1300,
      ppid: 1452,
      executable: "C:\\Windows\\System32\\conhost.exe",
      commandLine: "conhost.exe 0x4",
      startedAt: T + 1_000,
    };
    const grandchild = ffProc(1400, 1300, "-contentproc -childID 2 tab", T + 2_000);
    expect(inFirefoxBackgroundTask(grandchild, [agent, helper, grandchild], DASHBOARD_PORT)).toBe(true);
  });

  it("counts a child of a background task that names the Dashboard", () => {
    const opener = ffProc(1452, 900, `--backgroundtask open http://127.0.0.1:${DASHBOARD_PORT}/`, T);
    expect(inFirefoxBackgroundTask(content, [opener, content], DASHBOARD_PORT)).toBe(false);
  });

  it("counts a child of a normal Firefox main process, even one already running", () => {
    const main = ffProc(1452, 900, "-osint -url https://example.test/", T - 3_600_000);
    expect(inFirefoxBackgroundTask(content, [main, content], DASHBOARD_PORT)).toBe(false);
  });

  it("does not attribute a child to a parent created after it (a reused pid)", () => {
    const reused = ffProc(1452, 900, "--backgroundtask defaultagent do-task 0123456789ABCDEF", T + 60_000);
    expect(inFirefoxBackgroundTask(content, [reused, content], DASHBOARD_PORT)).toBe(false);
  });

  it("does not attribute a child to a reused pid further up, past an ancestor whose start time is unknown", () => {
    const helper = {
      pid: 1300,
      ppid: 1452,
      executable: "C:\\Windows\\System32\\conhost.exe",
      commandLine: "conhost.exe 0x4",
    };
    const child = ffProc(1232, 1300, "-contentproc -childID 1 tab", T + 6_000);
    const reused = ffProc(1452, 900, "--backgroundtask defaultagent do-task 0123456789ABCDEF", T + 60_000);
    expect(inFirefoxBackgroundTask(child, [reused, helper, child], DASHBOARD_PORT)).toBe(false);
  });

  it("stops at a missing parent or a parent-pid cycle", () => {
    expect(inFirefoxBackgroundTask(content, [content], DASHBOARD_PORT)).toBe(false);
    const a = { pid: 10, ppid: 11, executable: "a.exe", commandLine: "a.exe" };
    const b = { pid: 11, ppid: 10, executable: "b.exe", commandLine: "b.exe" };
    const child = ffProc(12, 10, "-contentproc");
    expect(inFirefoxBackgroundTask(child, [a, b, child])).toBe(false);
  });
});

describe("which processes a packaged-smoke cleanup must not end", () => {
  const RUN = 1_000_000;
  const OWN = 500;
  const SANDBOX = "C:\\Users\\runner\\AppData\\Local\\Temp\\wi smoke abc";
  const PORT = 43_210;
  const markers = { sandboxRoot: SANDBOX, dashboardPort: PORT };

  function proc(pid: number, startedAt: number | undefined, commandLine = "other.exe", ppid = 1) {
    return { pid, ppid, startedAt, commandLine };
  }

  it("keeps a process older than the run that does not name it", () => {
    const { kept, olderThanRun } = protectedProcessIds([proc(10, RUN - 5)], OWN, RUN, markers, true);
    expect(kept.has(10)).toBe(true);
    expect(olderThanRun.get(10)).toEqual({ startedAt: RUN - 5, runStartedAt: RUN });
  });

  it("does not keep an older-looking process whose command line has the sandbox path", () => {
    const edge = proc(11, RUN - 5, `crashpad-handler --user-data-dir=${SANDBOX}\\Edge`);
    expect(protectedProcessIds([edge], OWN, RUN, markers, true).kept.has(11)).toBe(false);
  });

  it("does not keep an older-looking process that names the Dashboard port", () => {
    const edge = proc(12, RUN - 5, `msedge.exe --single-argument http://127.0.0.1:${PORT}/`);
    expect(protectedProcessIds([edge], OWN, RUN, markers, true).kept.has(12)).toBe(false);
    const other = proc(13, RUN - 5, `msedge.exe http://127.0.0.1:${PORT + 1}/`);
    expect(protectedProcessIds([other], OWN, RUN, markers, true).kept.has(13)).toBe(true);
  });

  it("matches a Windows sandbox path case-insensitively and with either slash style", () => {
    const lower = proc(14, RUN - 5, `x.exe ${SANDBOX.toLowerCase()}\\a`);
    const forward = proc(15, RUN - 5, `x.exe ${SANDBOX.replaceAll("\\", "/")}/a`);
    const { kept } = protectedProcessIds([lower, forward], OWN, RUN, markers, true);
    expect(kept.has(14)).toBe(false);
    expect(kept.has(15)).toBe(false);
    expect(protectedProcessIds([lower], OWN, RUN, markers, false).kept.has(14)).toBe(true);
  });

  it("keeps pid 0, 4, its own pid and its ancestors even when they name the run", () => {
    const processes = [
      proc(OWN, RUN + 5, `node ${SANDBOX}`, 400),
      proc(400, RUN - 50, `cmd.exe ${SANDBOX}`, 300),
      proc(300, RUN - 90, `runner.exe 127.0.0.1:${PORT}`, 1),
      proc(0, undefined, SANDBOX),
      proc(4, RUN - 1, SANDBOX),
    ];
    const { kept } = protectedProcessIds(processes, OWN, RUN, markers, true);
    for (const pid of [0, 4, OWN, 400, 300]) expect(kept.has(pid)).toBe(true);
  });

  it("does not keep a process that reuses the pid of a dead ancestor", () => {
    const processes = [
      proc(OWN, RUN + 5, "node", 400),
      proc(400, RUN + 5_000, `msedge.exe --single-argument http://127.0.0.1:${PORT}/`),
    ];
    expect(protectedProcessIds(processes, OWN, RUN, markers, true).kept.has(400)).toBe(false);
  });

  it("stops the ancestor walk at a reused pid above a genuine ancestor", () => {
    const processes = [
      proc(OWN, RUN + 5, "node", 400),
      proc(400, RUN - 50, "cmd.exe", 300),
      proc(300, RUN + 5_000, "msedge.exe", 1),
    ];
    const { kept } = protectedProcessIds(processes, OWN, RUN, markers, true);
    expect(kept.has(400)).toBe(true);
    expect(kept.has(300)).toBe(false);
  });

  it("compares an ancestor with the earliest creation time on the walk, across an unknown start", () => {
    const processes = [
      proc(OWN, RUN + 5, "node", 400),
      proc(400, undefined, "cmd.exe", 300),
      proc(300, RUN + 5_000, "msedge.exe", 1),
    ];
    const { kept } = protectedProcessIds(processes, OWN, RUN, markers, true);
    expect(kept.has(400)).toBe(true);
    expect(kept.has(300)).toBe(false);
  });

  it("keeps a genuine ancestor chain across an ancestor with an unknown start", () => {
    const processes = [
      proc(OWN, RUN + 5, "node", 400),
      proc(400, undefined, "cmd.exe", 300),
      proc(300, RUN - 90, "runner.exe", 1),
    ];
    const { kept } = protectedProcessIds(processes, OWN, RUN, markers, true);
    expect(kept.has(400)).toBe(true);
    expect(kept.has(300)).toBe(true);
  });

  it("keeps an ancestor whose start, rounded to whole seconds, reads slightly after its child", () => {
    const processes = [proc(OWN, RUN + 5, "node", 400), proc(400, RUN + 800, "runner.exe", 1)];
    expect(protectedProcessIds(processes, OWN, RUN, markers, true).kept.has(400)).toBe(true);
  });

  it("does not keep a process created after the run started or with an unknown start", () => {
    const { kept } = protectedProcessIds([proc(20, RUN), proc(21, RUN + 1), proc(22, undefined)], OWN, RUN, {}, true);
    expect([20, 21, 22].some((pid) => kept.has(pid))).toBe(false);
  });
});
