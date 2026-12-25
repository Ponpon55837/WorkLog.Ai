import { error as consoleError, log as consoleLog } from "node:console";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runPnpm } from "./run-pnpm.mjs";
import { processLanguage } from "../plugins/work-intelligence/scripts/display-language.mjs";
import { satisfiesNodeRange, unsupportedNodeMessage } from "../plugins/work-intelligence/scripts/node-range.mjs";

// The logic of `pnpm bootstrap` (scripts/bootstrap.mjs starts it). Node built-ins only: it can run before `pnpm install`.

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Both languages hold the same keys; tests/server/bootstrap-language.test.ts checks that and prints every branch.
export const BOOTSTRAP_TEXT = {
  "zh-TW": {
    serviceRestartReminder: () => "更新後請執行 pnpm service:restart 重啟服務，讓新版生效。",
    serviceReinstallReminder: () =>
      "登入自動啟動服務的設定無法被服務管理器載入（Linux 上 1.7.30 以前寫入的設定就是這樣），pnpm service:restart 修不好；請執行 pnpm service:install 重新寫入。",
    usage: () =>
      [
        "用法：pnpm bootstrap [--yes] [--skip-agents] [--service] [--help]",
        "",
        "  --yes          不詢問，直接執行安裝與建置（非互動終端必須帶這個旗標才會執行）",
        "  --skip-agents  略過連接 Agent（pnpm setup:agents）",
        "  --service      執行登入自動啟動設定（pnpm service:install，仍會顯示預覽並要求確認）",
        "  --help         顯示這段說明",
        "",
        "可重複執行；git pull 之後再跑一次，就等於更新後同步。",
      ].join("\n"),
    nextSteps: () =>
      [
        "完成。接下來：",
        "  1. 啟動：pnpm start（若已安裝登入自動啟動服務，Dashboard 網址為 http://127.0.0.1:3210；更新後請執行 pnpm service:restart 重啟服務，讓新版生效）",
        "  2. 開啟 http://127.0.0.1:3210 →「專案」→「加入專案」→ 設為「記錄中」（或執行 pnpm track <資料夾>）",
        "  3. 第一次連接 Agent：開新對話或重啟 Agent 載入 MCP；Codex 需在 /hooks 信任 hook",
        "     之後更新不必重新連線：已連線的 MCP 會自動切換到新版；只有 Agent 回報 restartRequired 時才重新連線一次",
      ].join("\n"),
    unknownFlags: (flags) => `不認得的旗標：${flags}`,
    unsupportedNode: (refusal) => `Node.js 版本不支援。${refusal}`,
    upgradeNode: () => "升級 Node.js 後，再重新執行 pnpm bootstrap。",
    pnpmMismatch: (installed, required) => `pnpm 版本不符：目前 ${installed ?? "無法取得"}，需要 ${required} 以上。`,
    updatePnpm: () => "請執行 corepack enable 或 npm install -g pnpm 更新，再重新執行 pnpm bootstrap。",
    plan: (skipAgents, service) =>
      [
        "pnpm bootstrap 會依序執行：",
        "  ① 安裝依賴（pnpm install）— 只寫入此 repo",
        "  ② 建置（pnpm build）— 只寫入此 repo",
        skipAgents
          ? "  ③ 連接 Agent（pnpm setup:agents）— 已用 --skip-agents 略過"
          : "  ③ 連接 Agent（pnpm setup:agents）— 會寫入全域 Agent 設定，另外顯示預覽並要求輸入 yes",
        service
          ? "  ④ 登入自動啟動（pnpm service:install）— 會寫入服務設定，另外顯示預覽並要求確認"
          : "  ④ 登入自動啟動（pnpm service:install，選用）— 會寫入服務設定，另外顯示預覽並要求確認",
        "  ⑤ 診斷（pnpm check）— 唯讀",
      ].join("\n"),
    planOnly: () => "非互動終端：只顯示計畫。要直接執行請加上 --yes。",
    askSteps: () => "要執行 ①② 嗎？[Y/n] ",
    cancelled: () => "已取消，沒有執行任何步驟。",
    stepInstall: () => "① 安裝依賴",
    stepBuild: () => "② 建置",
    stepAgents: () => "③ 連接 Agent",
    stepHeading: (label, command) => `\n== ${label}（pnpm ${command}）==`,
    agentsKept: () =>
      "③ 連接 Agent：有項目因衝突保留未動，上方「保留未動」各行列出是哪一項和原因；其他項目已處理。繼續下一步。",
    agentsKeptReminder: () => "③ 連接 Agent 仍有保留未動的項目：處理原因後執行 pnpm setup:agents。",
    stepFailed: (label) => `${label} 失敗。請依上方訊息修正後，重新執行 pnpm bootstrap。`,
    serviceInstalled: () => "\n登入自動啟動服務已安裝，不再詢問是否設定。",
    askReinstall: () => "要現在重新寫入登入自動啟動服務嗎？[Y/n] ",
    askService: () => "要設定登入自動啟動嗎？[y/N] ",
    serviceHeading: () => "\n== ④ 登入自動啟動（pnpm service:install）==",
    serviceFailed: () => "④ 登入自動啟動 失敗。請依上方訊息修正後，重新執行 pnpm bootstrap。",
    doctorHeading: () => "\n== ⑤ 診斷（pnpm check）==",
    doctorFindings: () => "診斷回報了需要處理的項目（不影響 bootstrap 結果）；請依上方建議修正。",
  },
  "en-US": {
    serviceRestartReminder: () =>
      "After updating, run pnpm service:restart to restart the service so the new version takes effect.",
    serviceReinstallReminder: () =>
      "The service manager cannot load the configuration of the login service (this is so for configurations written on Linux by 1.7.30 and earlier), and pnpm service:restart does not fix it; run pnpm service:install to write it again.",
    usage: () =>
      [
        "Usage: pnpm bootstrap [--yes] [--skip-agents] [--service] [--help]",
        "",
        "  --yes          install and build without asking (required to run in a non-interactive terminal)",
        "  --skip-agents  skip connecting Agents (pnpm setup:agents)",
        "  --service      set up start at login (pnpm service:install; it still shows a preview and asks to confirm)",
        "  --help         show this help",
        "",
        "Safe to run again; running it after git pull is how you sync after an update.",
      ].join("\n"),
    nextSteps: () =>
      [
        "Done. Next:",
        "  1. Start: pnpm start (if the start-at-login service is installed, the Dashboard is at http://127.0.0.1:3210; after updating, run pnpm service:restart to restart the service so the new version takes effect)",
        "  2. Open http://127.0.0.1:3210 → Projects → Add project → set it to Tracked (or run pnpm track <folder>)",
        "  3. Connecting an Agent for the first time: start a new conversation or restart the Agent to load the MCP; Codex needs the hooks trusted in /hooks",
        "     Later updates need no reconnecting: a connected MCP switches to the new version by itself; reconnect once only when the Agent reports restartRequired",
      ].join("\n"),
    unknownFlags: (flags) => `Unrecognized flag: ${flags}`,
    unsupportedNode: (refusal) => `This Node.js version is not supported. ${refusal}`,
    upgradeNode: () => "Upgrade Node.js, then run pnpm bootstrap again.",
    pnpmMismatch: (installed, required) =>
      `The pnpm version does not match: found ${installed ?? "none that can be read"}, ${required} or later is required.`,
    updatePnpm: () => "Update with corepack enable or npm install -g pnpm, then run pnpm bootstrap again.",
    plan: (skipAgents, service) =>
      [
        "pnpm bootstrap runs these in order:",
        "  ① Install dependencies (pnpm install): writes only to this repo",
        "  ② Build (pnpm build): writes only to this repo",
        skipAgents
          ? "  ③ Connect Agents (pnpm setup:agents): skipped by --skip-agents"
          : "  ③ Connect Agents (pnpm setup:agents): writes to the global Agent configuration; it shows its own preview and asks you to type yes",
        service
          ? "  ④ Start at login (pnpm service:install): writes the service configuration; it shows its own preview and asks to confirm"
          : "  ④ Start at login (pnpm service:install, optional): writes the service configuration; it shows its own preview and asks to confirm",
        "  ⑤ Diagnose (pnpm check): read-only",
      ].join("\n"),
    planOnly: () => "Non-interactive terminal: only the plan is shown. Add --yes to run it.",
    askSteps: () => "Run ① and ②? [Y/n] ",
    cancelled: () => "Cancelled; no step was run.",
    stepInstall: () => "① Install dependencies",
    stepBuild: () => "② Build",
    stepAgents: () => "③ Connect Agents",
    stepHeading: (label, command) => `\n== ${label} (pnpm ${command}) ==`,
    agentsKept: () =>
      "③ Connect Agents: some items are left untouched because of conflicts; the “Left untouched” lines above name them and why. The others are done. Going on.",
    agentsKeptReminder: () =>
      "③ Connect Agents still has items left untouched: resolve the reasons, then run pnpm setup:agents.",
    stepFailed: (label) => `${label} failed. Fix it as the messages above say, then run pnpm bootstrap again.`,
    serviceInstalled: () => "\nThe start-at-login service is installed; you will not be asked to set it up again.",
    askReinstall: () => "Write the start-at-login service again now? [Y/n] ",
    askService: () => "Set up start at login? [y/N] ",
    serviceHeading: () => "\n== ④ Start at login (pnpm service:install) ==",
    serviceFailed: () => "④ Start at login failed. Fix it as the messages above say, then run pnpm bootstrap again.",
    doctorHeading: () => "\n== ⑤ Diagnose (pnpm check) ==",
    doctorFindings: () =>
      "The diagnosis reported items to deal with (this does not affect the bootstrap result); fix them as suggested above.",
  },
};

const FLAGS = new Set(["--yes", "--skip-agents", "--service", "--help"]);

function readEngines() {
  try {
    const manifest = JSON.parse(readFileSync(resolve(repositoryRoot, "package.json"), "utf8"));
    return manifest?.engines ?? {};
  } catch {
    return {};
  }
}

function readRequiredPnpm(engines) {
  return /^>=\s*(\S+)$/.exec(String(engines.pnpm ?? "").trim())?.[1];
}

function readPnpmVersion() {
  const result = runPnpm(["--version"], { cwd: repositoryRoot, encoding: "utf8" });
  return result.status === 0 && typeof result.stdout === "string" ? result.stdout.trim() : undefined;
}

export function parseBootstrapArguments(argv) {
  const unknown = argv.filter((argument) => !FLAGS.has(argument));
  return {
    unknown,
    yes: argv.includes("--yes"),
    skipAgents: argv.includes("--skip-agents"),
    service: argv.includes("--service"),
    help: argv.includes("--help"),
  };
}

/** The login service state from the built server; any failure counts as "not_installed", which falls back to asking. */
async function readServiceState() {
  try {
    const module = await import(pathToFileURL(resolve(repositoryRoot, "apps/server/dist/user-service.js")).href);
    return module.getUserServiceStatus({ repositoryRoot }).state;
  } catch {
    return "not_installed";
  }
}

export function defaultBootstrapDependencies() {
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const engines = readEngines();
  return {
    nodeVersion: process.versions.node,
    requiredNode: engines.node,
    pnpmVersion: readPnpmVersion,
    requiredPnpm: readRequiredPnpm(engines),
    interactive,
    language: processLanguage(),
    serviceState: readServiceState,
    log: (message) => consoleLog(message),
    error: (message) => consoleError(message),
    async ask(question) {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try {
        return (await terminal.question(question)).trim().toLowerCase();
      } finally {
        terminal.close();
      }
    },
    runStep(args) {
      const result = runPnpm(args, { cwd: repositoryRoot, stdio: "inherit" });
      return typeof result.status === "number" ? result.status : 1;
    },
  };
}

export async function runBootstrap(argv, dependencies = defaultBootstrapDependencies()) {
  const options = parseBootstrapArguments(argv);
  const { log, error } = dependencies;
  const text = BOOTSTRAP_TEXT[dependencies.language];

  if (options.unknown.length > 0) {
    error(text.unknownFlags(options.unknown.join(" ")));
    error(text.usage());
    return 2;
  }
  if (options.help) {
    log(text.usage());
    return 0;
  }

  const refusal = unsupportedNodeMessage(dependencies.requiredNode, dependencies.nodeVersion, dependencies.language);
  if (refusal) {
    error(text.unsupportedNode(refusal));
    error(text.upgradeNode());
    return 1;
  }
  const requiredPnpm = dependencies.requiredPnpm;
  const installedPnpm = dependencies.pnpmVersion();
  if (requiredPnpm && !satisfiesNodeRange(`>=${requiredPnpm}`, installedPnpm)) {
    error(text.pnpmMismatch(installedPnpm, requiredPnpm));
    error(text.updatePnpm());
    return 1;
  }

  log(text.plan(options.skipAgents, options.service));

  if (!options.yes) {
    if (!dependencies.interactive) {
      log(text.planOnly());
      return 0;
    }
    const answer = await dependencies.ask(text.askSteps());
    if (answer === "n" || answer === "no") {
      log(text.cancelled());
      return 0;
    }
  }

  const steps = [
    { label: text.stepInstall(), args: ["install"] },
    { label: text.stepBuild(), args: ["build"] },
  ];
  if (!options.skipAgents) steps.push({ label: text.stepAgents(), args: ["setup:agents"] });

  let runService = options.service;
  let agentsKept = false;
  for (const step of steps) {
    log(text.stepHeading(step.label, step.args.join(" ")));
    const status = dependencies.runStep(step.args);
    // setup:agents ends with 2 when it left units alone and did the rest, which is no reason to stop here.
    if (status === 2 && step.args[0] === "setup:agents") {
      agentsKept = true;
      log(text.agentsKept());
    } else if (status !== 0) {
      error(text.stepFailed(step.label));
      return 1;
    }
  }

  if (!runService) {
    const serviceState = await dependencies.serviceState();
    if (serviceState === "running" || serviceState === "stopped") {
      // service:restart stops the old server (on Windows its whole runner tree) and starts the rebuilt one.
      log(text.serviceInstalled());
      log(text.serviceRestartReminder());
    } else if (serviceState === "invalid") {
      // restart never rewrites the config, so only service:install repairs one the service manager cannot load.
      log(`\n${text.serviceReinstallReminder()}`);
      if (dependencies.interactive) {
        const answer = await dependencies.ask(text.askReinstall());
        runService = answer !== "n" && answer !== "no";
      }
    } else if (dependencies.interactive) {
      const answer = await dependencies.ask(text.askService());
      runService = answer === "y" || answer === "yes";
    }
  }
  if (runService) {
    log(text.serviceHeading());
    if (dependencies.runStep(["service:install"]) !== 0) {
      error(text.serviceFailed());
      return 1;
    }
  }

  log(text.doctorHeading());
  if (dependencies.runStep(["check"]) !== 0) {
    log(text.doctorFindings());
  }

  log(`\n${text.nextSteps()}`);
  if (agentsKept) log(`\n${text.agentsKeptReminder()}`);
  return 0;
}
