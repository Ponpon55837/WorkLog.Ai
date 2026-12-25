// The preview's stand-in for the main process: every RepairApi method, answered from synthetic data.
// The page above it is the product's own renderer, bundled as it is. Nothing here reads a file or the network.
import { buildRepairState } from "@core/shell/repair-state";
import { buildStorageRiskView } from "@core/shell/storage-risk-view";
import { formatMessage } from "@core/shell/i18n";
import { setupMessages } from "@core/shell/setup-i18n";
import { restoreMessages, formatBackupSize } from "@core/shell/restore-i18n";
import { maintenanceMessages } from "@core/shell/maintenance-i18n";
import { portMessages } from "@core/shell/port-i18n";
import { validatePortChange } from "@core/shell/port-policy";
import { backupDirectoryMessages } from "@core/shell/backup-directory-i18n";

const { scenario, locale: wantedLocale, tab: wantedTab, compare, quick } = window.PREVIEW_OPTIONS;
const HOME = "/home/synthetic";
const DATABASE = `${HOME}/.work-intelligence/data/work-intelligence.sqlite`;
const NOW = Date.now();
const at = (minutesAgo) => new Date(NOW - minutesAgo * 60_000).toISOString();
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const wait = (ms) => new Promise((done) => setTimeout(done, quick ? 0 : ms));
const zh = () => locale === "zh-TW";
const pick = (zhText, enText) => (zh() ? zhText : enText);
/** A window of the operating system or a browser tab, which the main process opens: the outer page plays it. */
const ask = (options) => window.parent.previewHost.ask({ locale, ...options });
const tell = (message, detail) => ask({ title: "Work Intelligence", message, detail, ok: pick("知道了", "OK") });
const pickFile = async (title, name) => ask({ title, message: name, ok: pick("選擇", "Choose"), cancel: pick("取消", "Cancel") });

let locale = wantedLocale;
let preference = "system";
let nextId = 1000;
const listeners = { tab: () => undefined, update: () => undefined };

const LABELS = ["automatic", "automatic", "manual", "automatic", "migration", "maintenance", "import", "deletion"];
function backups(count) {
  return Array.from({ length: count }, (_, index) => ({
    backupId: id((nextId += 1)),
    label: LABELS[index % LABELS.length],
    fileName: `work-intelligence-${at(95 + index * 1440).slice(0, 10).replaceAll("-", "")}-${String(count - index).padStart(4, "0")}.sqlite`,
    createdAt: at(95 + index * 1440),
    bytes: 186_000_000 - index * 640_000,
    schemaVersion: 58 - Math.floor(index / 60),
    projects: 12,
    sessions: 1840 - index * 6,
    problem: null,
  })).map((backup, index) =>
    index === 5
      ? { ...backup, backupId: undefined, schemaVersion: null, projects: null, sessions: null, problem: "corrupt" }
      : backup,
  );
}

const candidate = (n, extra = {}) => ({
  id: `c${n}`,
  path: `${HOME}/Projects/sample-${String(n).padStart(3, "0")}/data/work-intelligence.sqlite`,
  status: "ok",
  ...extra,
});
const risk = (kind, needsMigration = false) =>
  buildStorageRiskView({ risk: kind, locale, chosenByUser: false, needsMigration });

const NOTES = () =>
  pick(
    "新增\n- 專案頁可以依最近活動排序。\n- 備份清單顯示專案與 Session 數量。\n\n修正\n- 切換語言後，系統匣選單會立刻更新。\n- 改善大型資料庫的啟動時間。",
    "Added\n- Projects can be sorted by recent activity.\n- The backup list shows project and session counts.\n\nFixed\n- The tray menu follows a language change at once.\n- Large databases start faster.",
  );

const world = {
  owner: "MANAGED",
  backend: "running",
  databasePath: DATABASE,
  databaseStatus: "ok",
  candidates: () => [],
  recentErrors: [],
  lastBackup: { status: "known", at: at(95) },
  port: { port: 3210, activePort: 3210, focus: false, handoffHeld: false },
  update: { currentVersion: "1.7.36", checking: false, result: { kind: "up-to-date", current: "1.7.36" } },
  loginItem: { supported: true, desired: true, system: "enabled" },
  maintenance: {
    reclaimableBytes: 34_000_000,
    databaseBytes: 186_000_000,
    suggest: false,
    last: { status: "completed", at: at(9000) },
    check: { ok: true, at: at(9000) },
  },
  backupDirectory: { display: "~/.work-intelligence/backups" },
  operation: null,
};
let list = backups(8);
let setup = null;

const failed = {
  owner: "NEEDS_REPAIR",
  backend: "stopped",
  databaseStatus: "missing",
  recentErrors: [
    { code: "SERVER_START_TIMEOUT", at: at(12) },
    { code: "DB_MISSING", at: at(2) },
  ],
  candidates: () => [
    candidate(1),
    candidate(2, { status: "ok", needsMigration: true }),
    candidate(3, { path: "/mnt/shared/work-intelligence.sqlite", storageRisk: risk("network"), canConfirm: false }),
    candidate(4, { status: "needs-recovery", unfinishedChange: "allowed" }),
  ],
};
const legacy = {
  kind: "found",
  platform: "linux",
  definitionPath: `${HOME}/.config/systemd/user/work-intelligence.service`,
  definitionSource: "file",
  recognised: true,
  repositoryRoot: `${HOME}/Projects/sample`,
  databasePath: DATABASE,
  definitionDigest: "synthetic",
  port: 3210,
  running: "running",
  enabled: "enabled",
};
const source = (n, extra = {}) => ({
  id: `s${n}`,
  display: `~/Projects/sample-${String(n).padStart(3, "0")}/data/work-intelligence.sqlite`,
  status: "ok",
  kinds: [n % 2 ? "checkout-default" : "legacy-service"],
  projectCount: 3 + (n % 5),
  projectNames: ["alpha", "beta", "gamma"],
  canUse: true,
  needsMigration: n % 3 === 2,
  legacyConflict: false,
  ...extra,
});
const newSetup = (sources) => ({
  phase: "ready",
  screen: sources.length === 0 ? "new" : "choose",
  ...(sources.length === 0 ? {} : { reason: "multiple-distinct" }),
  defaults: {
    databaseDisplay: "~/.work-intelligence/data/work-intelligence.sqlite",
    url: "http://127.0.0.1:3210",
    backupDisplay: "~/.work-intelligence/backups",
    launchAtLogin: true,
    legacyConflict: false,
  },
  sources,
  legacy: null,
  canUseDefaults: true,
  busy: false,
});
const unset = { owner: "UNCONFIGURED", backend: "stopped", databasePath: null, databaseStatus: "unknown", port: null };

const SCENARIOS = {
  normal: () => undefined,
  starting: () => Object.assign(world, { owner: "STARTING", backend: "starting", busy: true, operation: "restart" }),
  failed: () => Object.assign(world, failed),
  update: () => {
    world.update = {
      currentVersion: "1.7.36",
      checking: false,
      result: {
        kind: "newer",
        current: "1.7.36",
        version: "1.8.0",
        publishedAt: at(2880),
        notes: NOTES(),
        notesTruncated: false,
        asset: { platform: "windows" },
      },
    };
  },
  list200: () => (list = backups(200)),
  failed200: () => {
    Object.assign(world, failed, {
      candidates: () => Array.from({ length: 200 }, (_, index) => candidate(index + 1)),
      recentErrors: Array.from({ length: 200 }, (_, index) => ({ code: "DB_MISSING", at: at(200 - index) })),
    });
    list = backups(200);
  },
  migrate: () =>
    Object.assign(world, {
      owner: "NEEDS_REPAIR",
      backend: "stopped",
      databaseStatus: "needs-migration",
      recentErrors: [{ code: "SCHEMA_UPDATE_NOT_APPROVED", at: at(1) }],
    }),
  recovery: () =>
    Object.assign(world, {
      owner: "NEEDS_REPAIR",
      backend: "stopped",
      databaseStatus: "needs-recovery",
      databaseUnfinishedChange: "allowed",
      recentErrors: [{ code: "DB_NEEDS_RECOVERY", at: at(1) }],
    }),
  risk: () =>
    Object.assign(world, {
      owner: "NEEDS_REPAIR",
      backend: "stopped",
      databaseStatus: "needs-migration",
      databaseMigrationBlocked: true,
      databaseStorageRisk: risk("cloud-sync", true),
      databasePath: `${HOME}/CloudFolder/work-intelligence.sqlite`,
      recentErrors: [{ code: "SCHEMA_UPDATE_NOT_APPROVED", at: at(1) }],
      candidates: () => [
        candidate(1, { path: "/media/usb/work-intelligence.sqlite", storageRisk: risk("removable") }),
      ],
    }),
  port: () =>
    Object.assign(world, {
      owner: "NEEDS_REPAIR",
      backend: "stopped",
      recentErrors: [{ code: "PORT_OCCUPIED_BY_OTHER", at: at(1) }],
      port: { port: 4310, activePort: null, focus: false, handoffHeld: false },
      fallback: { kind: "port-failed", wantedPort: 4310, triedPort: 3210, code: "PORT_OCCUPIED_BY_OTHER" },
    }),
  legacy: () =>
    Object.assign(world, {
      owner: "EXTERNAL",
      backend: "stopped",
      legacyService: legacy,
      legacyBlocked: true,
      legacyPortInUse: false,
    }),
  notices: () =>
    Object.assign(world, {
      fallback: {
        kind: "port-restored",
        wantedPort: 4310,
        usedPort: 3210,
        code: "PORT_OCCUPIED_BY_OTHER",
        runtimeVersion: "1.7.36",
        sameDatabase: true,
      },
      recoveryNotices: [
        { id: "n1", notice: { kind: "port-kept", operation: "change-port", port: 3210, attemptedPort: 4310 } },
        { id: "n2", notice: { kind: "agent-interrupted", operation: "apply-agent", port: null, attemptedPort: null } },
      ],
    }),
  recovered: () => Object.assign(world, { recovered: { projectCount: 12 } }),
  agents: () => undefined,
  empty: () => {
    list = [];
    world.lastBackup = { status: "none" };
  },
  setup: () => {
    Object.assign(world, unset, { needsSetup: true });
    setup = newSetup([]);
  },
  setupChoose: () => {
    Object.assign(world, unset, { needsSetup: true });
    setup = newSetup([
      source(1),
      source(2),
      source(3, { canUse: false, status: "needs-recovery", unfinishedChange: "allowed", projectCount: undefined }),
      source(4, { display: "/mnt/shared/work-intelligence.sqlite", canUse: false, storageRisk: risk("network") }),
    ]);
  },
  setupKeep: () => {
    Object.assign(world, unset, { needsSetup: true });
    setup = { ...newSetup([source(1)]), screen: "existing", reason: undefined, recommendedId: "s1" };
  },
  setup200: () => {
    Object.assign(world, unset, { needsSetup: true });
    setup = newSetup(Array.from({ length: 200 }, (_, index) => source(index + 1)));
  },
};
SCENARIOS[scenario]();

const systemLocale = () => wantedLocale;
function repairState() {
  return buildRepairState({
    platform: "linux",
    homeDirectory: HOME,
    busy: false,
    ...world,
    locale,
    language: { preference, systemLocale: systemLocale() },
    candidates: world.candidates(),
    retryOperationId: id(1),
  });
}

const card = (agent, extra = {}) => ({
  id: agent,
  state: "observed-connected",
  nextStep: "none",
  mcp: "desktop-managed",
  hooks: "desktop-managed",
  hookState: "installed",
  hookSource: "app",
  detected: true,
  checkoutMissing: false,
  adoptable: false,
  ...extra,
});
const NOT_SET = { state: "not-configured", nextStep: "set-up-agent", mcp: "none", hooks: "none", hookState: "missing" };
const agents = {
  cards:
    scenario === "agents"
      ? [
          card("codex", {
            state: "externally-managed",
            mcp: "manual",
            hooks: "manual",
            hookSource: "checkout",
            adoptable: true,
            checkoutDisplay: "~/Projects/sample",
            otherDatabase: { display: "~/Projects/sample/data/work-intelligence.sqlite", fromCheckoutDefault: true },
          }),
          card("claude-code", { ...NOT_SET, state: "conflict", nextStep: "resolve-conflict", mcp: "unknown", detected: false }),
        ]
      : [card("codex"), card("claude-code", NOT_SET)],
  selfTest: { outcome: "not-run" },
  preview: null,
  undoAvailable: false,
  result: null,
};
let beforeApply = null;
const agentsState = () => ({ locale, launcherReady: true, busy: false, ...agents });
const agentsOk = () => ({ ok: true, state: agentsState() });
const AGENT_FILES = {
  codex: ["~/.codex/config.toml", ["[mcp_servers.work-intelligence]", 'command = "work-intelligence"', 'args = ["mcp"]']],
  "claude-code": ["~/.claude.json", ['"work-intelligence": {', '  "command": "work-intelligence",', '  "args": ["mcp"]', "}"]],
};
function planFor(ids, mode, adopt) {
  const type = mode === "install" ? "add" : "remove";
  return {
    id: id((nextId += 1)),
    mode,
    adopt,
    conflicts: [],
    actions: [],
    files: ids.map((agent) => ({
      display: AGENT_FILES[agent][0],
      label: pick("MCP 設定", "MCP settings"),
      change: "update",
      tooLarge: false,
      hunks: [
        {
          oldStart: 12,
          newStart: 12,
          lines: [
            { type: "context", text: "" },
            ...AGENT_FILES[agent][1].map((text) => ({ type, text })),
            { type: "context", text: "" },
          ],
        },
      ],
    })),
  };
}

const size = (backup) => formatBackupSize(backup.bytes);
const time = (backup) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(backup.createdAt));
let pickedBackup = null;

/** #568, not in the product yet: the running row says it compares and its button cancels. Drawn by the preview only. */
async function compareStep() {
  const row = [...document.querySelectorAll(".backup")].find((item) => item.contains(document.activeElement)) ??
    [...document.querySelectorAll(".backup")].find((item) => {
      const label = item.querySelector("button")?.textContent;
      return label === restoreMessages(locale).restoring;
    });
  const control = row?.querySelector("button");
  if (!control) return true;
  const line = row.children[1];
  line.textContent = pick("正在比較這份備份和目前的資料…", "Comparing this backup with your current data…");
  line.setAttribute("role", "status");
  control.textContent = pick("取消", "Cancel");
  control.disabled = false;
  control.focus();
  return new Promise((done) => {
    const timer = setTimeout(() => done(true), 4000);
    control.addEventListener(
      "click",
      (event) => {
        event.stopImmediatePropagation();
        clearTimeout(timer);
        done(false);
      },
      { capture: true, once: true },
    );
  });
}
const compareLines = (backup) =>
  zh()
    ? `只在目前資料庫的工作記錄：${1846 - backup.sessions} 筆（還原後不會保留）\n只在備份的工作記錄：3 筆（還原後會回來）\n驗證或作廢狀態會改變的工作記錄：5 筆\n以上包含所有專案，只比較工作記錄是否存在，以及驗證與作廢狀態。數字都是 0 時，正文與其他資料仍可能不同。\n\n`
    : `Work records only in the current database: ${1846 - backup.sessions} (not kept after restoring)\nWork records only in the backup: 3 (they come back)\nWork records whose verification or void state changes: 5\nThis covers every project and compares only whether a record exists and its verification and void state. Even if all three are 0, texts and other data may differ.\n\n`;

const healthy = { owner: "MANAGED", backend: "running", databaseStatus: "ok", recentErrors: [], candidates: () => [] };
function heal(recovered = { projectCount: 12 }) {
  Object.assign(world, healthy, {
    recovered,
    databasePath: world.databasePath ?? DATABASE,
    databaseStorageRisk: undefined,
    databaseUnfinishedChange: undefined,
    databaseMigrationBlocked: false,
    fallback: null,
    legacyBlocked: false,
    port: { port: 3210, activePort: 3210, focus: false, handoffHeld: false },
  });
  // Main clears the "recovered" card on its own after a moment.
  setTimeout(() => {
    world.recovered = null;
    listeners.update();
  }, 6000);
}
const repaired = async () => {
  await wait(900);
  heal();
  return { ok: true, state: repairState() };
};
const cancelled = { ok: false, reason: "cancelled" };

function finishSetup() {
  Object.assign(world, { needsSetup: false, owner: "MANAGED", backend: "running", databasePath: DATABASE, databaseStatus: "ok" });
  world.port = { port: 3210, activePort: 3210, focus: false, handoffHeld: false };
  setup = { ...setup, phase: "done" };
  return { ok: true, state: setupState() };
}
const setupState = () => ({ locale, ...(setup ?? newSetup([])) });
const setupDone = async () => {
  await wait(900);
  return finishSetup();
};

function diagnosticsText() {
  return `${JSON.stringify(
    {
      synthetic: true,
      app: { version: "1.7.36", platform: "linux" },
      service: { owner: world.owner, backend: world.backend },
      database: { status: world.databaseStatus, path: "<path-1>" },
      recentOutput: Array.from({ length: 40 }, (_, index) => `[shell] synthetic line ${index + 1}`),
    },
    null,
    2,
  )}\n`;
}

window.workIntelligenceRepair = {
  getState: async () => repairState(),
  getTab: async () => {
    const { tabs } = repairState().shell;
    const fallback = world.needsSetup ? "setup" : "status";
    return { tab: tabs.includes(wantedTab) ? wantedTab : fallback, tabs };
  },
  rememberTab: async (tab) => {
    window.parent.previewHost.tab(tab);
    return { ok: true };
  },
  onSelectTab: (listener) => (listeners.tab = listener),
  onUpdateChanged: (listener) => (listeners.update = listener),
  acknowledgeRecovery: async (notice) => {
    world.recoveryNotices = world.recoveryNotices.filter((entry) => entry.id !== notice);
    return { ok: true };
  },
  retryStart: async () => {
    if (scenario !== "starting" && world.databaseStatus !== "ok") {
      await wait(900);
      return { ok: false, reason: "failed", errorCode: world.recentErrors.at(-1)?.code };
    }
    return repaired();
  },
  approveMigration: repaired,
  startAnyway: repaired,
  confirmDatabase: repaired,
  copyToLocal: repaired,
  undoUnfinishedChange: repaired,
  chooseDatabase: async () => {
    if (!(await pickFile(pick("選擇資料庫", "Choose a database"), "sample-900/data/work-intelligence.sqlite"))) return cancelled;
    const before = world.candidates;
    world.candidates = () => [candidate(900), ...before()];
    return { ok: true, state: repairState() };
  },
  openFolder: async (target) => {
    await tell(pick("會在檔案管理員開啟資料夾", "The folder opens in the file manager"), target);
    return { ok: true };
  },
  openSystemSettings: async () => {
    await tell(pick("會開啟系統設定", "System settings open"));
    return { ok: true };
  },
  legacyRecheck: async () => ({ ok: true }),
  previewDiagnostics: async () => {
    await wait(300);
    return {
      ok: true,
      previewId: id((nextId += 1)),
      text: diagnosticsText(),
      report: {
        categories: { paths: 6, authCodes: 0, tokens: 1, emails: 2 },
        maskedInScan: 0,
        omittedOutputLines: 12,
        truncatedBytes: 0,
      },
    };
  },
  saveDiagnostics: async () =>
    (await pickFile(pick("儲存診斷檔", "Save the diagnostics file"), "work-intelligence-diagnostics.json"))
      ? { ok: true }
      : cancelled,

  setupGetState: async () => setupState(),
  setupUseDefaults: setupDone,
  setupUseSource: setupDone,
  setupCopyToLocal: setupDone,
  setupUndoUnfinishedChange: async (sourceId) => {
    setup.sources = setup.sources.map((entry) =>
      entry.id === sourceId ? { ...entry, unfinishedChange: undefined, status: "ok", canUse: true } : entry,
    );
    return { ok: true, state: setupState() };
  },
  setupChooseFile: async () => {
    if (!(await pickFile(pick("選擇資料庫", "Choose a database"), "sample-900/data/work-intelligence.sqlite"))) return cancelled;
    setup = newSetup([source(900), ...setup.sources]);
    return { ok: true, state: setupState() };
  },
  setupLater: async () => {
    await tell(pick("視窗會關閉，App 留在系統匣", "The window closes; the App stays in the tray"));
    return { ok: true };
  },
  showAgents: async () => {
    listeners.tab("agent");
    return { ok: true };
  },

  agentsGetState: async () => agentsState(),
  agentsPreview: async (adopt, ids) => {
    await wait(500);
    agents.result = null;
    const chosen = ids ?? ["codex", "claude-code"];
    agents.preview = planFor(chosen, "install", adopt);
    if (scenario === "agents" && !adopt) {
      agents.preview.conflicts = [
        pick("~/.codex/config.toml 已有手動加入的 work-intelligence 登記", "~/.codex/config.toml already has a manual work-intelligence entry"),
      ];
    }
    return agentsOk();
  },
  agentsRemovePreview: async () => {
    await wait(500);
    agents.result = null;
    agents.preview = planFor(agents.cards.filter((entry) => entry.mcp !== "none").map((entry) => entry.id), "uninstall", false);
    return agentsOk();
  },
  agentsApply: async () => {
    await wait(900);
    const { mode, files } = agents.preview;
    beforeApply = agents.cards;
    const touched = Object.keys(AGENT_FILES).filter((agent) => files.some((file) => file.display === AGENT_FILES[agent][0]));
    agents.cards = agents.cards.map((entry) =>
      !touched.includes(entry.id) ? entry : card(entry.id, mode === "install" ? { state: "configured-unverified", nextStep: "open-agent" } : NOT_SET),
    );
    agents.preview = null;
    agents.undoAvailable = true;
    agents.result = { kind: mode === "install" ? "applied" : "removed", changed: files.length };
    return agentsOk();
  },
  agentsDiscard: async () => {
    agents.preview = null;
    return agentsOk();
  },
  agentsUndo: async () => {
    await wait(500);
    if (beforeApply) agents.cards = beforeApply;
    agents.undoAvailable = false;
    agents.result = { kind: "undone" };
    return agentsOk();
  },
  agentsSelfTest: async () => {
    await wait(900);
    agents.selfTest = { outcome: "ok", elapsedMs: 412 };
    return agentsOk();
  },
  agentsUseCheckoutDatabase: async (agent) => {
    agents.cards = agents.cards.map((entry) => (entry.id === agent ? { ...entry, otherDatabase: undefined } : entry));
    return agentsOk();
  },

  legacyDisablePreview: async () => ({
    ok: true,
    preview: {
      previewId: id((nextId += 1)),
      running: true,
      hardStop: false,
      busy: false,
      sameDatabase: true,
      steps: [
        formatMessage(setupMessages(locale).legacyDisableStepText.stopService, { name: "work-intelligence" }),
        setupMessages(locale).legacyDisableStepText.checkStopped,
        formatMessage(setupMessages(locale).legacyDisableStepText.deleteFile, {
          path: "~/.config/systemd/user/work-intelligence.service",
        }),
      ],
    },
  }),
  legacyDisableConfirm: async () => {
    const text = setupMessages(locale);
    if (!(await ask({ title: "Work Intelligence", message: text.legacyDisableDialog, ok: text.legacyDisableConfirm, cancel: text.legacyDisableCancel })))
      return cancelled;
    await wait(900);
    world.legacyService = null;
    world.legacyBlocked = false;
    return { ok: true, offerStart: true };
  },
  legacyStartNow: async () => {
    await repaired();
    return { ok: true };
  },

  portChange: async (value) => {
    const port = Number(value);
    const text = portMessages(locale);
    const verdict = validatePortChange(value, world.port?.port ?? null);
    if (verdict.kind === "invalid") return { ok: false, reason: "invalid", problem: verdict.problem };
    if (verdict.kind === "same") return { ok: true, changed: false, port };
    const message = formatMessage(text.confirmMessage, { from: String(world.port?.port ?? ""), to: String(port) });
    if (!(await ask({ title: "Work Intelligence", message, detail: text.confirmDetail, ok: text.confirmButton, cancel: pick("取消", "Cancel") })))
      return cancelled;
    await wait(900);
    if (scenario === "port") heal(null);
    world.port = { port, activePort: port, focus: false, handoffHeld: false };
    return { ok: true, changed: true, port };
  },
  setLaunchAtLogin: async (enable) => {
    world.loginItem = { supported: true, desired: enable, system: enable ? "enabled" : "disabled" };
    return { ok: true, section: world.loginItem };
  },
  setLanguage: async (next) => {
    preference = next;
    locale = next === "system" ? systemLocale() : next;
    return { ok: true };
  },
  checkForUpdates: async () => {
    world.update = { ...world.update, checking: true };
    listeners.update();
    await wait(900);
    const result = world.update.result ?? { kind: "up-to-date", current: "1.7.36" };
    world.update = { ...world.update, checking: false, result };
    return result;
  },
  openUpdateLink: async () => {
    await tell(pick("會在瀏覽器開啟下載頁", "The download page opens in the browser"));
    return { ok: true };
  },
  runMaintenance: async (mode) => {
    const text = maintenanceMessages(locale);
    if (mode === "maintain") {
      if (!(await ask({ title: text.confirmTitle, message: text.confirmMessage, detail: text.confirmDetail, ok: text.confirmButton, cancel: text.cancelButton })))
        return { ok: false, mode, reason: "cancelled", dataIntact: true, backendRunning: true };
    }
    world.operation = "maintenance";
    listeners.update();
    await wait(1200);
    world.operation = null;
    world.maintenance = { ...world.maintenance, reclaimableBytes: 0, check: { ok: true, at: new Date().toISOString() } };
    return mode === "maintain"
      ? { ok: true, mode, backupFileName: "work-intelligence-before-maintenance.sqlite", reclaimedBytes: 34_000_000 }
      : { ok: true, mode };
  },
  chooseBackupDirectory: async () => {
    const text = backupDirectoryMessages(locale);
    if (!(await pickFile(text.folderTitle, "~/Backups/work-intelligence"))) return cancelled;
    world.backupDirectory = { display: "~/Backups/work-intelligence" };
    return { ok: true, display: world.backupDirectory.display, existingBackupsStayed: true };
  },

  restoreList: async () => {
    await wait(120);
    return {
      ok: true,
      backups: list,
      directoryReadable: true,
      agentsRunning: scenario === "normal" || scenario === "list200",
      noDatabase: false,
    };
  },
  restorePick: async () => {
    if (!(await pickFile(restoreMessages(locale).pickTitle, "picked-backup.sqlite"))) return cancelled;
    pickedBackup = { ...backups(1)[0], label: "picked", fileName: "picked-backup.sqlite" };
    return { ok: true, backup: pickedBackup };
  },
  restoreRun: async (backupId) => {
    const text = restoreMessages(locale);
    const backup = pickedBackup?.backupId === backupId ? pickedBackup : list.find((entry) => entry.backupId === backupId);
    const stopped = { ok: false, reason: "cancelled", dataIntact: true, backendRunning: world.backend === "running" };
    if (compare && !(await compareStep())) return stopped;
    const facts = { time: time(backup), size: size(backup), database: "~/.work-intelligence/data/work-intelligence.sqlite" };
    const template = world.databaseStatus === "missing" ? text.confirmDetailNoDatabase : text.confirmDetail;
    const detail = `${compare ? compareLines(backup) : ""}${formatMessage(template, facts)}`;
    if (!(await ask({ title: text.confirmTitle, message: text.confirmMessage, detail, ok: text.confirmButton, cancel: text.cancelButton })))
      return stopped;
    world.operation = "restore";
    listeners.update();
    await wait(1200);
    world.operation = null;
    const safety = "work-intelligence-before-restore.sqlite";
    if (world.owner === "NEEDS_REPAIR") heal();
    list = [{ ...backups(1)[0], fileName: safety, createdAt: new Date().toISOString() }, ...list];
    return { ok: true, safetyBackup: safety, projects: backup.projects, sessions: backup.sessions };
  },
  restoreToLocal: async () => ({ ok: true, message: restoreMessages(locale).toLocalDone }),
};
if (setup) setup.defaults.launchAtLogin = true;
