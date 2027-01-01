import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, posix, win32 } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { SUPPORTED_NODE_RANGE } from "../../packages/shared/src/index.js";
import {
  configuredNodeExecutable,
  createUserServicePlan,
  formatUserServicePreview,
  formatUserServiceStatus,
  getUserServiceStatus,
  getUserServiceStatusAsync,
  installUserServiceWithConfirmation,
  readUserServiceNode,
  userServiceNodeProblem,
  resolveUserServiceTarget,
  restartUserService,
  uninstallUserService,
  type UserServicePlatform,
} from "../../apps/server/src/user-service.js";
import { betweenPolls, letPass } from "../helpers/waits.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const RUNNER = fileURLToPath(new URL("../../scripts/service-runner.mjs", import.meta.url));

const temporaryDirectories: string[] = [];
const supportedPlatforms = ["darwin", "linux", "win32"] as const;

function temporaryDirectory(): string {
  const directory = makeTemporaryDirectory("work-intelligence-service-test-");
  temporaryDirectories.push(directory);
  return directory;
}

function managerFor(platform: UserServicePlatform): string {
  return platform === "darwin" ? "LaunchAgent" : platform === "linux" ? "systemd --user" : "Task Scheduler";
}

function temporaryRootForPlatform(platform: UserServicePlatform, root: string): string {
  const name = basename(root);
  if (platform === "win32") {
    return process.platform === "win32" ? root : win32.join("C:\\", "Temp", name);
  }
  return process.platform === "win32" ? posix.join("/tmp", name) : root;
}

function createPlan(platform: Exclude<UserServicePlatform, "unsupported">, root: string) {
  const win = platform === "win32";
  const targetRoot = temporaryRootForPlatform(platform, root);
  const pathJoin = win ? win32.join : posix.join;
  const homeDirectory = pathJoin(targetRoot, "home with spaces");
  const repositoryRoot = pathJoin(targetRoot, "repository with spaces");
  const databasePath = pathJoin(targetRoot, "database", "work-intelligence.sqlite");
  const backupDirectory = pathJoin(targetRoot, "database", "snapshots");
  const packageManagerExecutable = win ? "C:\\Program Files\\pnpm\\pnpm.cmd" : posix.join(targetRoot, "bin", "pnpm");
  const nodeExecutable = win ? "C:\\Program Files\\nodejs\\node.exe" : "/usr/bin/node";
  const environment: NodeJS.ProcessEnv = {
    HOME: homeDirectory,
    USERPROFILE: homeDirectory,
    LOCALAPPDATA: win ? win32.join(homeDirectory, "AppData", "Local") : undefined,
    XDG_CONFIG_HOME: win ? undefined : posix.join(homeDirectory, ".config"),
    XDG_STATE_HOME: win ? undefined : posix.join(homeDirectory, ".local", "state"),
    WORK_INTELLIGENCE_DB: databasePath,
    WORK_INTELLIGENCE_BACKUP_DIR: backupDirectory,
    PATH: process.env.PATH ?? delimiter,
  };
  return createUserServicePlan({
    language: "zh-TW",
    platform,
    homeDirectory,
    repositoryRoot,
    environment,
    nodeExecutable,
    packageManagerExecutable,
    userId: "S-1-5-21-1000",
    uid: 501,
  });
}

function makeStatusOptions(platform: Exclude<UserServicePlatform, "unsupported">, root: string) {
  const win = platform === "win32";
  const targetRoot = temporaryRootForPlatform(platform, root);
  const pathJoin = win ? win32.join : posix.join;
  const homeDirectory = pathJoin(targetRoot, "status home");
  return {
    platform,
    homeDirectory,
    repositoryRoot: pathJoin(targetRoot, "repository"),
    environment: {
      HOME: win ? undefined : homeDirectory,
      USERPROFILE: win ? homeDirectory : undefined,
      LOCALAPPDATA: win ? win32.join(homeDirectory, "AppData", "Local") : undefined,
      WORK_INTELLIGENCE_DB: pathJoin(targetRoot, "data", "database.sqlite"),
      WORK_INTELLIGENCE_BACKUP_DIR: pathJoin(targetRoot, "data", "backups"),
    },
  };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("user-level login service definitions", () => {
  it.each(supportedPlatforms)("generates a %s service for the shared Work Intelligence database", (platform) => {
    const root = temporaryDirectory();
    const targetRoot = temporaryRootForPlatform(platform, root);
    const plan = createPlan(platform, root);
    const contents = plan.files[0]?.contents ?? "";
    const preview = formatUserServicePreview(plan, "zh-TW");

    expect(plan.manager).toBe(managerFor(platform));
    expect(plan.configPath).toContain(
      platform === "win32" ? win32.join(targetRoot, "home with spaces") : posix.join(targetRoot, "home with spaces"),
    );
    expect(plan.databasePath).toContain("work-intelligence.sqlite");
    expect(plan.backupDirectory).toMatch(/snapshots$/);
    expect(plan.logPath).toMatch(/server\.log$/);
    expect(contents).toContain(plan.databasePath);
    expect(contents).toContain(plan.backupDirectory);
    expect(preview).toContain("執行命令：node scripts/start.mjs（正式模式，由 service runner 啟動）");
    expect(preview).not.toContain("pnpm start");
    expect(preview).toContain(plan.logPath);

    if (platform === "darwin") {
      expect(contents).toContain("<key>RunAtLoad</key>");
      // Always restarted: the runner stays up and waits when the server refuses its Node.js (exit 78), so nothing loops.
      expect(contents).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
      expect(contents).toContain("<key>ProgramArguments</key>");
    } else if (platform === "linux") {
      expect(contents).toContain("WantedBy=default.target");
      expect(contents).toContain("Restart=on-failure");
      // 78: the Node.js gate's refusal is permanent, so systemd must not retry it every 5 seconds.
      expect(contents).toContain("RestartPreventExitStatus=78");
      expect(contents).toContain("ExecStart=");
    } else {
      expect(contents).toContain("<LogonTrigger>");
      expect(contents).toContain("<LogonType>InteractiveToken</LogonType>");
      expect(contents).toContain("<RunLevel>LeastPrivilege</RunLevel>");
      expect(contents).toContain('<Task version="1.4"');
    }
  });

  it("uses the repository data path by default and resolves relative backup paths beside that database", () => {
    const plan = createUserServicePlan({
      language: "zh-TW",
      platform: "linux",
      homeDirectory: "/home/tester",
      repositoryRoot: "/workspace/WorkLog.Ai",
      environment: { HOME: "/home/tester", WORK_INTELLIGENCE_BACKUP_DIR: "snapshots" },
      nodeExecutable: "/usr/bin/node",
      packageManagerExecutable: "/usr/bin/pnpm",
    });

    expect(plan.databasePath).toBe("/workspace/WorkLog.Ai/data/work-intelligence.sqlite");
    expect(plan.backupDirectory).toBe("/workspace/WorkLog.Ai/data/snapshots");
  });

  it("resolves a relative database setting from the repository root and rejects a drive-relative one", () => {
    const base = {
      platform: "win32" as const,
      homeDirectory: "C:\\fixture\\home",
      repositoryRoot: "C:\\fixture\\repo",
      configFileExists: () => false,
      runCommand: () => JSON.stringify({ state: "Missing" }),
    };
    const status = getUserServiceStatus({
      ...base,
      environment: { USERPROFILE: base.homeDirectory, WORK_INTELLIGENCE_DB: "custom\\synthetic.sqlite" },
    });
    expect(status.databasePath).toBe("C:\\fixture\\repo\\custom\\synthetic.sqlite");
    expect(() =>
      getUserServiceStatus({
        ...base,
        environment: { USERPROFILE: base.homeDirectory, WORK_INTELLIGENCE_DB: "C:fixture\\synthetic.sqlite" },
      }),
    ).toThrow("磁碟相對路徑");
  });

  it("escapes XML paths and describes every file before asking for confirmation", async () => {
    const root = temporaryDirectory();
    const targetRoot = temporaryRootForPlatform("darwin", root);
    const plan = createUserServicePlan({
      language: "zh-TW",
      platform: "darwin",
      homeDirectory: `${targetRoot}/R&D`,
      repositoryRoot: `${targetRoot}/Work & Intelligence`,
      environment: { HOME: `${targetRoot}/R&D`, WORK_INTELLIGENCE_DB: `${targetRoot}/db.sqlite` },
      nodeExecutable: "/usr/bin/node",
      packageManagerExecutable: "/usr/local/bin/pnpm",
    });
    const order: string[] = [];
    const installed = await installUserServiceWithConfirmation(
      plan,
      (preview) => {
        order.push("preview");
        expect(preview).toContain("<string>");
      },
      async () => {
        order.push("confirm");
        return false;
      },
      "zh-TW",
      () => {
        throw new Error("A declined installation must not call the service manager.");
      },
    );

    expect(plan.files[0]?.contents).toContain("R&amp;D");
    expect(plan.files[0]?.contents).toContain("Work &amp; Intelligence");
    expect(order).toEqual(["preview", "confirm"]);
    expect(installed).toBe(false);
    expect(existsSync(plan.configPath)).toBe(false);
    expect(existsSync(dirname(plan.configPath))).toBe(false);
    expect(existsSync(plan.backupDirectory)).toBe(false);
  });

  it("writes only the temporary service config after confirmation and preserves data on uninstall", async () => {
    const root = temporaryDirectory();
    const plan = createPlan(process.platform as Exclude<UserServicePlatform, "unsupported">, root);
    const managerCalls: Array<{ command: string; args: string[] }> = [];
    const runCommand = (command: string, args: string[]) => {
      managerCalls.push({ command, args });
      return "";
    };
    const installed = await installUserServiceWithConfirmation(
      plan,
      () => undefined,
      async () => true,
      "zh-TW",
      runCommand,
    );

    expect(installed).toBe(true);
    expect(existsSync(plan.configPath)).toBe(true);
    // Task Scheduler only imports UTF-16 XML, so Windows writes UTF-16LE with a BOM.
    const expectedConfig =
      plan.platform === "win32" ? `${String.fromCharCode(0xfeff)}${plan.files[0]?.contents}` : plan.files[0]?.contents;
    expect(readFileSync(plan.configPath, plan.platform === "win32" ? "utf16le" : "utf8")).toBe(expectedConfig);
    expect(managerCalls.length).toBeGreaterThan(0);
    expect(existsSync(plan.databasePath)).toBe(false);

    mkdirSync(dirname(plan.databasePath), { recursive: true });
    mkdirSync(plan.backupDirectory, { recursive: true });
    mkdirSync(dirname(plan.logPath), { recursive: true });
    writeFileSync(plan.databasePath, "synthetic database");
    writeFileSync(join(plan.backupDirectory, "backup.sqlite"), "synthetic backup");
    writeFileSync(plan.logPath, "synthetic log");
    uninstallUserService(plan, runCommand);

    expect(existsSync(plan.configPath)).toBe(false);
    expect(readFileSync(plan.databasePath, "utf8")).toBe("synthetic database");
    expect(readFileSync(join(plan.backupDirectory, "backup.sqlite"), "utf8")).toBe("synthetic backup");
    expect(readFileSync(plan.logPath, "utf8")).toBe("synthetic log");
  });
});

describe("systemd unit quoting", () => {
  function linuxPlan(repositoryRoot: string, nodeExecutable: string, homeDirectory = "/home/tester") {
    return createUserServicePlan({
      language: "zh-TW",
      platform: "linux",
      homeDirectory,
      repositoryRoot,
      environment: { HOME: homeDirectory, WORK_INTELLIGENCE_DB: `${repositoryRoot}/data $HOME/db 100%.sqlite` },
      nodeExecutable,
      packageManagerExecutable: "/usr/bin/pnpm",
    });
  }

  function unitLine(contents: string, key: string): string {
    return contents.split("\n").find((line) => line.startsWith(`${key}=`)) ?? "";
  }

  it("writes WorkingDirectory unquoted, keeps $ in the executable and doubles $ only in the later arguments", () => {
    const contents = linuxPlan("/srv/work $HOME 100%/repo", "/opt/node $HOME 100%/bin/node").files[0]?.contents ?? "";

    // A quoted WorkingDirectory is read as a relative path and the unit fails to load.
    expect(unitLine(contents, "WorkingDirectory")).toBe("WorkingDirectory=/srv/work $HOME 100%%/repo");
    expect(unitLine(contents, "ExecStart")).toBe(
      [
        'ExecStart="/opt/node $HOME 100%%/bin/node"',
        '"/srv/work $$HOME 100%%/repo/scripts/service-runner.mjs"',
        '"/srv/work $$HOME 100%%/repo"',
        '"/srv/work $$HOME 100%%/repo/data $$HOME/db 100%%.sqlite"',
        '"/srv/work $$HOME 100%%/repo/data $$HOME/backups"',
        '"/usr/bin/pnpm"',
        '"/home/tester/.local/state/work-intelligence/logs/server.log"',
      ].join(" "),
    );
  });

  it("escapes backslashes and double quotes in the later arguments", () => {
    const contents = linuxPlan('/srv/say "hi" \\ there', "/usr/bin/node").files[0]?.contents ?? "";
    expect(unitLine(contents, "WorkingDirectory")).toBe('WorkingDirectory=/srv/say "hi" \\ there');
    expect(unitLine(contents, "ExecStart")).toContain('"/srv/say \\"hi\\" \\\\ there"');
  });

  it.each([
    ["a working directory ending in a backslash", "/srv/repo\\", "/usr/bin/node", "工作目錄"],
    ["a working directory with trailing whitespace", "/srv/repo ", "/usr/bin/node", "工作目錄"],
    ["a working directory with a leading tab", "\t/srv/repo", "/usr/bin/node", "工作目錄"],
    ["a working directory with a line break", "/srv/re\npo", "/usr/bin/node", "工作目錄"],
    ["a Node path with a double quote", "/srv/repo", '/opt/node "24"/bin/node', "Node 路徑"],
    ["a Node path with a single quote", "/srv/repo", "/opt/node '24'/bin/node", "Node 路徑"],
    ["a Node path with a backslash", "/srv/repo", "/opt/node\\24/bin/node", "Node 路徑"],
    ["a Node path with a control character", "/srv/repo", "/opt/node\t24/bin/node", "Node 路徑"],
  ])("refuses %s before writing any file", (_case, repositoryRoot, nodeExecutable, message) => {
    const homeDirectory = temporaryDirectory();
    expect(() => linuxPlan(repositoryRoot, nodeExecutable, homeDirectory)).toThrow(message);
    expect(existsSync(join(homeDirectory, ".config"))).toBe(false);
  });

  it("keeps non-ASCII spaces at either end of the working directory, which systemd does not trim", () => {
    const contents = linuxPlan("/srv/repo\u00a0", "/usr/bin/node").files[0]?.contents ?? "";
    expect(unitLine(contents, "WorkingDirectory")).toBe("WorkingDirectory=/srv/repo\u00a0");
    expect(unitLine(linuxPlan("/srv/repo\u3000", "/usr/bin/node").files[0]?.contents ?? "", "WorkingDirectory")).toBe(
      "WorkingDirectory=/srv/repo\u3000",
    );
  });

  it("refuses an argument with a line break", () => {
    const homeDirectory = temporaryDirectory();
    expect(() =>
      createUserServicePlan({
        language: "zh-TW",
        platform: "linux",
        homeDirectory,
        repositoryRoot: "/srv/repo",
        environment: { HOME: homeDirectory, WORK_INTELLIGENCE_DB: "/srv/data\n/db.sqlite" },
        nodeExecutable: "/usr/bin/node",
        packageManagerExecutable: "/usr/bin/pnpm",
      }),
    ).toThrow("換行");
    expect(existsSync(join(homeDirectory, ".config"))).toBe(false);
  });

  // Required on Linux CI so the real parser keeps checking the unit; other platforms have no systemd.
  const analyze =
    process.platform === "linux" ? spawnSync("systemd-analyze", ["--version"], { encoding: "utf8" }) : null;
  const analyzeAvailable = analyze !== null && analyze.status === 0;
  it.runIf(process.platform === "linux" && (analyzeAvailable || Boolean(process.env.CI)))(
    "passes systemd-analyze verify with spaces, $ and % in every path",
    () => {
      expect(analyzeAvailable, "systemd-analyze is required on Linux CI").toBe(true);
      const root = join(temporaryDirectory(), "work $HOME 100%");
      const repositoryRoot = join(root, "repository with spaces");
      const nodeExecutable = join(root, "node $USER 100%", "node");
      mkdirSync(repositoryRoot, { recursive: true });
      mkdirSync(dirname(nodeExecutable), { recursive: true });
      writeFileSync(nodeExecutable, "#!/bin/sh\nexit 0\n");
      chmodSync(nodeExecutable, 0o755);
      const plan = linuxPlan(repositoryRoot, nodeExecutable, join(root, "home"));
      const unitPath = join(root, "work-intelligence.service");
      writeFileSync(unitPath, plan.files[0]?.contents ?? "");

      const result = spawnSync("systemd-analyze", ["verify", unitPath], { encoding: "utf8" });
      const output = `${result.stdout}\n${result.stderr}`;
      const unitErrors = output.split("\n").filter((line) => line.includes("work-intelligence.service"));
      expect(unitErrors, output).toEqual([]);
      expect(result.status, output).toBe(0);
    },
  );
});

describe("Task Scheduler paths", () => {
  function windowsPlan(repositoryRoot: string, databasePath = "D:\\data\\work-intelligence.sqlite") {
    const homeDirectory = "C:\\Users\\tester";
    return createUserServicePlan({
      language: "zh-TW",
      platform: "win32",
      homeDirectory,
      repositoryRoot,
      environment: {
        USERPROFILE: homeDirectory,
        LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
        WORK_INTELLIGENCE_DB: databasePath,
      },
      nodeExecutable: "C:\\Program Files\\nodejs\\node.exe",
      packageManagerExecutable: "C:\\Program Files\\pnpm\\pnpm.cmd",
      userId: "S-1-5-21-1000",
    });
  }

  function taskElement(contents: string, name: string): string {
    const value = new RegExp(`<${name}>(.*)</${name}>`).exec(contents)?.[1] ?? "";
    return value
      .replaceAll("&quot;", '"')
      .replaceAll("&apos;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
  }

  it.each([
    ["a %NAME% pair in the repository path", "D:\\work\\%OS%\\repo", undefined, ["repo 路徑", "%OS%"]],
    ["a %NAME% pair in the database path", "D:\\repo", "D:\\data\\db %TEMP%.sqlite", ["資料庫路徑", "%TEMP%"]],
    ["an empty %% pair", "D:\\work\\a%%b\\repo", undefined, ["repo 路徑", "%%"]],
    [
      "$(Arg0) in the repository path",
      "D:\\work\\$(Arg0)\\repo",
      undefined,
      ["repo 路徑", "$(Arg0) 在工作以參數啟動時會被工作排程器替換"],
    ],
    [
      "$(Arg1) in the database path",
      "D:\\repo",
      "D:\\data\\db $(Arg1).sqlite",
      ["資料庫路徑", "$(Arg1) 在工作以參數啟動時"],
    ],
    [
      "$(ARG12) in another letter case",
      "D:\\work\\$(ARG12)\\repo",
      undefined,
      ["repo 路徑", "$(ARG12) 可能被工作排程器當成參數變數"],
    ],
    ["a control character", "D:\\work\\a\tb\\repo", undefined, ["repo 路徑", "U+0009"]],
    ["$( Arg0 ) with spaces inside", "D:\\work\\$( Arg0 )\\repo", undefined, ["repo 路徑", "$( Arg0 ) 可能被"]],
    [
      "$(  arg 1) with spaces and lower case",
      "D:\\work\\$(  arg 1)\\repo",
      undefined,
      ["repo 路徑", "$(  arg 1) 可能被"],
    ],
    ["U+FFFE, which XML cannot hold", "D:\\work\\a\ufffeb\\repo", undefined, ["repo 路徑", "U+FFFE"]],
    ["U+FFFF, which XML cannot hold", "D:\\work\\a\uffffb\\repo", undefined, ["repo 路徑", "U+FFFF"]],
    ["a lone high surrogate", "D:\\work\\a\ud800b\\repo", undefined, ["repo 路徑", "U+D800"]],
    ["a lone low surrogate", "D:\\work\\a\udc00b\\repo", undefined, ["repo 路徑", "U+DC00"]],
  ])("refuses %s before writing anything", (_case, repositoryRoot, databasePath, messages) => {
    const attempt = () => windowsPlan(repositoryRoot, databasePath);
    expect(attempt).toThrow("無法為 Windows 工作排程器寫入服務設定");
    for (const message of messages) expect(attempt).toThrow(message);
  });

  it("writes spaces, &, ^, !, parentheses, a lone %, $ and a paired surrogate unchanged", () => {
    const repositoryRoot = "D:\\a 100%\\R&D (x) ^y !z 'q \u2019s $(x) \u{1f600}";
    const contents = windowsPlan(repositoryRoot).files[0]?.contents ?? "";
    expect(taskElement(contents, "Arguments")).toContain(`"${repositoryRoot}"`);
    expect(taskElement(contents, "WorkingDirectory")).toBe(repositoryRoot);
  });

  it("writes a $( with no closing parenthesis or with other words unchanged", () => {
    for (const repositoryRoot of ["D:\\$(argentina\\repo", "D:\\$(arguments)\\repo"]) {
      const contents = windowsPlan(repositoryRoot).files[0]?.contents ?? "";
      expect(taskElement(contents, "WorkingDirectory")).toBe(repositoryRoot);
    }
  });

  it("allows one % in each of two paths when a path separator lies between them", () => {
    const contents = windowsPlan("D:\\repo 50%", "D:\\data 100%\\work-intelligence.sqlite").files[0]?.contents ?? "";
    expect(taskElement(contents, "Arguments")).toContain('"D:\\data 100%\\work-intelligence.sqlite"');
  });
});

describe("login service restart", () => {
  // Writes the unit at its real POSIX path under the temporary home, so it runs where that path is a POSIX path.
  it.skipIf(process.platform === "win32").each([
    ["a working directory with trailing whitespace", "/srv/repo ", "/usr/bin/node"],
    ["a Node path with a single quote", "/srv/repo", "/home/u/O'Neil/node/bin/node"],
  ])(
    "restarts and uninstalls a Linux unit even with %s, without generating unit contents",
    (_case, repositoryRoot, nodeExecutable) => {
      const homeDirectory = temporaryDirectory();
      const options = {
        platform: "linux" as const,
        homeDirectory,
        repositoryRoot,
        environment: { HOME: homeDirectory },
        nodeExecutable,
        packageManagerExecutable: "/usr/bin/pnpm",
      };
      expect(() => createUserServicePlan({ ...options, language: "zh-TW" })).toThrow("無法為 systemd 寫入");
      const target = resolveUserServiceTarget({ ...options, language: "zh-TW" });
      mkdirSync(dirname(target.configPath), { recursive: true });
      writeFileSync(target.configPath, '[Service]\nWorkingDirectory="/srv/repo"\n');
      const commands: string[] = [];
      const runCommand = (command: string, args: string[]) => {
        commands.push(`${command} ${args.join(" ")}`);
        return "";
      };

      restartUserService(target, runCommand);
      uninstallUserService(target, runCommand);

      expect(existsSync(target.configPath)).toBe(false);
      expect(commands).toEqual([
        "systemctl --user restart work-intelligence.service",
        "systemctl --user disable --now work-intelligence.service",
        "systemctl --user daemon-reload",
      ]);
    },
  );

  it.each([
    ["darwin", ["launchctl kickstart -k"]],
    ["linux", ["systemctl --user restart work-intelligence.service"]],
  ] as const)("restarts the %s service in place", (platform, expected) => {
    const plan = createPlan(platform, temporaryDirectory());
    const commands: string[] = [];
    restartUserService(plan, (command, args) => {
      commands.push(`${command} ${args.join(" ")}`);
      return "";
    });

    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain(expected[0]);
  });

  it("ends the Windows task, kills the runner trees it leaves behind and starts the task again", () => {
    const plan = createPlan("win32", temporaryDirectory());
    const commands: Array<{ command: string; args: string[] }> = [];
    restartUserService(plan, (command, args) => {
      commands.push({ command, args });
      return command === "powershell.exe" ? "14744\r\n\r\n61324\r\n" : "";
    });

    expect(commands.map(({ command, args }) => `${command} ${args.slice(0, 2).join(" ")}`)).toEqual([
      "schtasks.exe /End /TN",
      "powershell.exe -NoProfile -NonInteractive",
      "taskkill.exe /PID 14744",
      "taskkill.exe /PID 61324",
      "schtasks.exe /Run /TN",
    ]);
    expect(commands[1]?.args.at(-1)).toContain(
      win32.join(plan.repositoryRoot, "scripts", "service-runner.mjs").toLowerCase(),
    );
    expect(commands[2]?.args).toEqual(["/PID", "14744", "/T", "/F"]);
  });

  it("still starts the Windows task when the task or a runner is already gone", () => {
    const plan = createPlan("win32", temporaryDirectory());
    const commands: string[] = [];
    restartUserService(plan, (command, args) => {
      commands.push(`${command} ${args[0]}`);
      if (command !== "schtasks.exe" || args[0] !== "/Run") throw new Error("not running");
      return "";
    });

    expect(commands).toEqual(["schtasks.exe /End", "powershell.exe -NoProfile", "schtasks.exe /Run"]);
  });
});

describe("read-only login service status", () => {
  it.each(supportedPlatforms)("uses the asynchronous injected %s runner and shared parsing", async (platform) => {
    const options = makeStatusOptions(platform, temporaryDirectory());
    const output =
      platform === "darwin"
        ? "state = running"
        : platform === "linux"
          ? "LoadState=loaded\nActiveState=active\nUnitFileState=enabled\n"
          : JSON.stringify({ state: "Running", enabled: true });
    const status = await getUserServiceStatusAsync({
      ...options,
      configFileExists: () => true,
      runCommand: async () => output,
    });
    expect(status).toMatchObject({ state: "running", enabled: true, running: true });
    const failed = await getUserServiceStatusAsync({
      ...options,
      configFileExists: () => true,
      runCommand: async () => {
        throw new Error("unavailable");
      },
    });
    expect(failed.state).toBe("unavailable");
  });
  it.each(supportedPlatforms)("reports the %s manager state without installing a service", (platform) => {
    const root = temporaryDirectory();
    const options = makeStatusOptions(platform, root);
    const commands: string[] = [];
    const runCommand = (command: string, args: string[]): string => {
      commands.push(`${command} ${args.join(" ")}`);
      if (platform === "darwin") return "state = running\npid = 456\n";
      if (platform === "linux") return "LoadState=loaded\nActiveState=active\nUnitFileState=enabled\n";
      return JSON.stringify({ state: "Running", enabled: true });
    };
    const status = getUserServiceStatus({
      ...options,
      configFileExists: () => true,
      runCommand,
      uid: 501,
    });

    expect(status).toMatchObject({ state: "running", enabled: true, running: true });
    expect(status.manager).toBe(managerFor(platform));
    expect(status.databasePath).toBe(options.environment.WORK_INTELLIGENCE_DB);
    expect(status.backupDirectory).toBe(options.environment.WORK_INTELLIGENCE_BACKUP_DIR);
    expect(commands.length).toBe(1);
    if (platform === "win32") expect(commands[0]).toContain(String.raw`-TaskPath '\'`);
  });

  it.each(["bad-setting", "error"])(
    "reports a Linux unit systemd cannot load (LoadState=%s) as invalid, not as a stopped service",
    (loadState) => {
      const options = makeStatusOptions("linux", temporaryDirectory());
      const status = getUserServiceStatus({
        ...options,
        configFileExists: () => true,
        runCommand: () => `LoadState=${loadState}\nActiveState=inactive\nUnitFileState=bad\n`,
      });
      expect(status).toMatchObject({ state: "invalid", running: false, enabled: false });
      expect(formatUserServiceStatus(status, undefined, "zh-TW")).toContain("pnpm service:install");
    },
  );

  it("reports an absent macOS or Linux config as not installed without calling the manager", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const root = temporaryDirectory();
      const targetRoot = temporaryRootForPlatform(platform, root);
      const status = getUserServiceStatus({
        platform,
        homeDirectory: posix.join(targetRoot, "home"),
        repositoryRoot: posix.join(targetRoot, "repository"),
        environment: { HOME: posix.join(targetRoot, "home") },
        runCommand: () => {
          throw new Error("No manager command should run when the service config is absent.");
        },
      });
      expect(status).toMatchObject({ state: "not_installed", enabled: false, running: false });
    }
  });

  it("reports unsupported operating systems without probing a manager", () => {
    const status = getUserServiceStatus({
      platform: "unsupported",
      homeDirectory: "/tmp/work-intelligence-unsupported",
      repositoryRoot: "/workspace/WorkLog.Ai",
      environment: { HOME: "/tmp/work-intelligence-unsupported" },
      runCommand: () => {
        throw new Error("Unsupported platforms must not run an OS service manager.");
      },
    });

    expect(status).toMatchObject({
      supported: false,
      state: "unsupported",
      manager: null,
      configPath: null,
      logPath: "/tmp/work-intelligence-unsupported/.work-intelligence/logs/server.log",
    });
  });
});

describe("the Node.js a login service runs on", () => {
  it.each([
    ["darwin", "/opt/R&D <node>/bin/node"],
    ["linux", "/opt/node 24 $HOME $$ 100%/bin/node"],
    ["win32", "C:\\Program Files\\node js\\node.exe"],
    ["win32", "C:\\nodejs\\node.exe"],
  ] as const)(
    "reads back from a %s configuration the executable it was written with: %s",
    (platform, nodeExecutable) => {
      const root = temporaryDirectory();
      const plan = createUserServicePlan({
        language: "zh-TW",
        platform,
        homeDirectory: platform === "win32" ? "C:\\fixture\\home" : posix.join(root, "home"),
        repositoryRoot: platform === "win32" ? "C:\\fixture\\repo with spaces" : posix.join(root, "repo with spaces"),
        environment: {
          WORK_INTELLIGENCE_DB: platform === "win32" ? "C:\\fixture\\db.sqlite" : posix.join(root, "db.sqlite"),
        },
        nodeExecutable,
        packageManagerExecutable: platform === "win32" ? "C:\\pnpm\\pnpm.cmd" : "/usr/bin/pnpm",
        userId: "S-1-5-21-1000",
        uid: 501,
      });
      expect(configuredNodeExecutable(plan.platform, plan.files[0]?.contents ?? "")).toBe(nodeExecutable);
    },
  );

  it.runIf(process.platform !== "win32")(
    "asks the Node.js the installed configuration names and judges it with the one range",
    () => {
      const root = temporaryDirectory();
      const options = {
        platform: "linux" as const,
        homeDirectory: posix.join(root, "home"),
        repositoryRoot: posix.join(root, "repo"),
        environment: { HOME: posix.join(root, "home"), WORK_INTELLIGENCE_DB: posix.join(root, "db.sqlite") },
      };
      expect(readUserServiceNode(options)).toBeUndefined();
      const plan = createUserServicePlan({
        language: "zh-TW",
        ...options,
        nodeExecutable: "/opt/node-24.22.3/bin/node",
        packageManagerExecutable: "/usr/bin/pnpm",
      });
      mkdirSync(dirname(plan.configPath), { recursive: true });
      writeFileSync(plan.configPath, plan.files[0]?.contents ?? "");
      const asked: string[][] = [];
      const old = readUserServiceNode({
        ...options,
        runCommand: (command, args) => {
          asked.push([command, ...args]);
          return "v24.22.3\n";
        },
      });
      expect(asked).toEqual([["/opt/node-24.22.3/bin/node", "--version"]]);
      expect(old).toEqual({ executable: "/opt/node-24.22.3/bin/node", version: "24.22.3", supported: false });
      expect(userServiceNodeProblem(old, "pnpm service:install", "zh-TW")).toContain(">=24.24.0 <25 || >=26.15.1");
      const gone = readUserServiceNode({
        ...options,
        runCommand: () => {
          throw new Error("ENOENT");
        },
      });
      expect(gone).toMatchObject({ version: null, supported: false });
      expect(userServiceNodeProblem(gone, "pnpm service:install", "zh-TW")).toContain("無法執行");
      for (const version of ["26.14.0", "25.9.0", "22.23.5", "26.15.1-pre"]) {
        expect(readUserServiceNode({ ...options, runCommand: () => `v${version}\n` })?.supported, version).toBe(false);
      }
      for (const version of ["24.24.0", "26.15.1"]) {
        const current = readUserServiceNode({ ...options, runCommand: () => `v${version}\n` });
        expect(current?.supported, version).toBe(true);
        expect(userServiceNodeProblem(current, "pnpm service:install", "zh-TW")).toBeUndefined();
      }
    },
  );

  it("adds the Node.js and the problem to the status text", () => {
    const status = getUserServiceStatus({
      platform: "unsupported",
      homeDirectory: "/tmp/work-intelligence-unsupported",
      repositoryRoot: "/workspace/WorkLog.Ai",
      environment: { HOME: "/tmp/work-intelligence-unsupported" },
    });
    const text = formatUserServiceStatus(
      status,
      {
        executable: "/opt/n/bin/node",
        version: "26.14.0",
        supported: false,
      },
      "zh-TW",
    );
    expect(text).toContain("Node.js：/opt/n/bin/node（26.14.0）");
    expect(text).toContain("注意：");
    expect(formatUserServiceStatus(status, undefined, "zh-TW")).not.toContain("注意：");
  });

  // Signals cannot be caught on Windows, where the scheduler ends the runner's process tree instead (as in
  // tests/scripts/service-runner.test.ts, which covers the same wait with a stand-in start.mjs).
  it.skipIf(process.platform === "win32")(
    "on a Node.js out of range, the real start.mjs refuses before any data, and the runner says so once and waits",
    async () => {
      const root = temporaryDirectory();
      const logPath = join(root, "logs", "server.log");
      const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
      // NODE_OPTIONS reaches the runner and the server it starts.
      const olderNode =
        "--import=data:text/javascript,Object.defineProperty(process.versions,%22node%22,{value:%2224.22.2%22})";
      const runner = spawn(
        process.execPath,
        [RUNNER, repositoryRoot, join(root, "data", "db.sqlite"), join(root, "backups"), process.execPath, logPath],
        { cwd: root, stdio: "ignore", env: { ...process.env, NODE_OPTIONS: olderNode } },
      );
      const exited = new Promise<number | null>((resolve) => runner.once("exit", (code) => resolve(code)));
      const readLog = (): string => (existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
      try {
        const deadline = Date.now() + 20_000;
        while (!readLog().includes("Not restarting") && runner.exitCode === null && Date.now() < deadline) {
          await betweenPolls(50);
        }
        const stillRunning = letPass(1_000, "an exit a service manager would restart on would have come").then(
          () => "running",
        );
        expect(await Promise.race([exited, stillRunning]), readLog()).toBe("running");
        runner.kill("SIGTERM");
        expect(await exited).toBe(0);
      } finally {
        runner.kill("SIGKILL");
      }
      const log = readLog();
      expect(log.match(/需要 Node\.js /g), log).toHaveLength(1);
      expect(log).toContain(`需要 Node.js ${SUPPORTED_NODE_RANGE}，目前是 24.22.2`);
      expect(log.match(/Not restarting/g)).toHaveLength(1);
      expect(existsSync(join(root, "data"))).toBe(false);
      expect(existsSync(join(root, "backups"))).toBe(false);
    },
    30_000,
  );
});
