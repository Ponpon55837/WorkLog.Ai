// What the restore-location scripts share: synthetic databases, locations judged by the product's own classifier,
// whole-tree snapshots, and the two product paths that restore (the desktop App's controller and the CLI).
//
// Imports the built product (`pnpm build` first). Taken from a dist subfile because the package does not export it:
//   packages/storage/dist/database-open.js (databaseName; exported as "./database-open")
//   apps/server/dist/desktop-child.js, apps/server/dist/cli.js (run as processes)
//   apps/desktop/src/main/{restore,storage-risk,local-copy,restore-to-local}.ts (bundled to the temp folder by the
//   repository's esbuild; Electron is a stub whose message box answers with the first button)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The checkout whose build is judged; another one can be named to judge a fix without moving these files. */
export const PRODUCT_ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."));
const CHILD_TIMEOUT_MS = 30_000;

const product = (path) => join(PRODUCT_ROOT, path);
const load = (path) => import(pathToFileURL(product(path)).href);

export const storage = await load("packages/storage/dist/index.js");
export const { databaseName } = await load("packages/storage/dist/database-open.js");
export const desktopCore = await load("packages/desktop-core/dist/index.js");
export const LATEST = storage.LATEST_SCHEMA_VERSION;
export const OLD = 46;

export const scratch = mkdtempSync(join(tmpdir(), "wi-restore-location-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const ELECTRON_STUB = "export const app = {}; export const dialog = { showMessageBox: async () => ({ response: 0 }) };";

/**
 * The App's modules, run as they are: TypeScript bundled to a temporary file, the workspace packages left external.
 * A module this checkout does not have (a product from before it) loads as an empty one.
 */
async function loadMain(name) {
  if (!existsSync(product(`apps/desktop/src/main/${name}.ts`))) return {};
  const esbuild = createRequire(product("package.json"))("esbuild");
  const outfile = join(scratch, `${name}.mjs`);
  await esbuild.build({
    entryPoints: [product(`apps/desktop/src/main/${name}.ts`)],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    logLevel: "error",
    plugins: [
      {
        name: "workspace-dist",
        setup(build) {
          build.onResolve({ filter: /^@work-intelligence\// }, ({ path }) => {
            const [, folder, ...rest] = path.split("/");
            const file = product(`packages/${folder}/dist/${rest.length ? rest.join("/") : "index"}.js`);
            return { path: pathToFileURL(file).href, external: true };
          });
          build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "stub" }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: ELECTRON_STUB }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

export const { createRestore } = await loadMain("restore");
export const { createStorageRiskService } = await loadMain("storage-risk");
const { createCopyAndSwitch } = await loadMain("local-copy");
const { createRestoreToLocal } = await loadMain("restore-to-local");

// ---- databases (synthetic only) ----

let worlds = 0;
/** An empty folder for one case, with a fake home whose cloud folder the product's macOS rule recognises. */
export function world() {
  worlds += 1;
  const root = join(scratch, `case-${worlds}`);
  const home = join(root, "home");
  const cloud = join(home, "Library", "CloudStorage", "Provider");
  const local = join(root, "local");
  const backups = join(root, "backups");
  for (const folder of [cloud, local, backups]) mkdirSync(folder, { recursive: true });
  // Not made: an App first set up on another database never made its own folder.
  return { root, home, cloud, local, backups, config: join(root, "config") };
}

/** A backup as the product writes one (`VACUUM INTO`) of the repository's schema-46 upgrade sample. */
export function oldDatabase(path) {
  const from = new DatabaseSync(product(`tests/fixtures/upgrade/schema-${OLD}.sqlite`), { readOnly: true });
  try {
    from.prepare("VACUUM INTO ?").run(path);
  } finally {
    from.close();
  }
  return path;
}

/** A database at this program's own version, holding one project of the given name. */
export function currentDatabase(path, project = "Apiary") {
  const live = `${path}.making`;
  const store = new storage.WorkIntelligenceStore(live, { backup: { directory: join(scratch, "unused-backups") } });
  try {
    store.addProject(project, join(scratch, project.toLowerCase()));
    store.exportTo(path);
  } finally {
    store.close();
  }
  for (const suffix of ["", "-wal", "-shm", ".name-lock"]) rmSync(`${live}${suffix}`, { force: true });
  return path;
}

/** A readable backup that says it was written by a later program. */
export function newerDatabase(path) {
  currentDatabase(path);
  const db = new DatabaseSync(path);
  try {
    db.prepare("UPDATE schema_migrations SET version = ? WHERE version = ?").run(LATEST + 1, LATEST);
  } finally {
    db.close();
  }
  return path;
}

/** The id a database gives itself: pages compare it, so a save against another database is never taken for current. */
export function databaseIdOf(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT database_id AS id FROM change_revisions").get().id;
  } finally {
    db.close();
  }
}

/** The version a file holds, read past the product; null when there is no file. */
export function versionOf(path) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    return db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

export function projectNames(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM projects ORDER BY name")
      .all()
      .map((row) => row.name);
  } finally {
    db.close();
  }
}

// ---- snapshots ----

/** Every name under `root`, with what it is and a hash of its bytes: "nothing changed" is equality of two of these. */
export function snapshot(root) {
  const lines = [];
  (function walk(folder) {
    for (const name of readdirSync(folder).sort()) {
      const path = join(folder, name);
      const at = relative(root, path);
      const info = lstatSync(path);
      if (info.isSymbolicLink()) lines.push(`${at} -> ${relative(root, readlinkSync(path))}`);
      else if (info.isDirectory()) {
        lines.push(`${at}/`);
        walk(path);
      } else {
        const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
        lines.push(`${at} ${info.size} sha256:${hash.slice(0, 16)}`);
      }
    }
  })(root);
  return lines;
}

/**
 * Lines only one side has; empty when the two snapshots are equal. Reading a backup already leaves an empty `.name-lock`
 * beside it (listing the backups does too), so that one kind of name is left out, in the backup folder only.
 */
export function difference(before, after) {
  const counts = (line) => !/^backups\/[^/]+\.name-lock 0 /.test(line);
  return [
    ...before.filter((line) => counts(line) && !after.includes(line)).map((line) => `- ${line}`),
    ...after.filter((line) => counts(line) && !before.includes(line)).map((line) => `+ ${line}`),
  ];
}

// ---- locations: only the product's classifier decides ----

/** The App's own service with the native classifier of this machine. */
export const nativeStorage = () => createStorageRiskService();
/** The App's own service with the product's macOS rules over the world's fake home (its cloud folder is `cloud`). */
export const macStorage = (home) =>
  createStorageRiskService({
    classifier: desktopCore.createStorageRiskClassifier({ platform: "darwin", homeDirectory: home }),
  });
/** The App's own service answering one verdict, for the rows of the policy table. */
export const fixedStorage = (risk) =>
  createStorageRiskService({ classifier: async () => ({ risk, evidence: ["fixed"], symlinked: false }) });

// ---- the App's path ----

const childEntry = `process.exitCode = await (await import(${JSON.stringify(
  pathToFileURL(product("apps/server/dist/desktop-child.js")).href,
)})).runDesktopChild();`;

/** The real supervisor: a real child process per request over the real protocol, on this Node instead of the bundled one. */
function realSupervisor(root) {
  const dependencies = desktopCore.createNodeBackendDependencies({ runtimeRoot: root });
  return new desktopCore.BackendSupervisor({
    dependencies: {
      ...dependencies,
      planLaunch: async (argv, env) => ({
        command: process.execPath,
        args: ["--input-type=module", "-e", childEntry, "--", ...argv],
        env,
      }),
    },
    workingDirectory: scratch,
  });
}

/** The App's own way out: its real copy runner, writer and switch; only the start of the service is a record. */
function wayOutOf({ at, state, supervisor, risk, events }) {
  let started;
  const backend = {
    start: async (kind, override) => {
      events.push(`start ${kind}`);
      started = override?.databasePath;
      return { ok: true };
    },
    presenter: () => ({ clear: () => undefined, present: () => undefined }),
    recovery: { cancel: () => undefined, handleFailure: () => undefined },
  };
  const shared = { state, backend, supervisor, log: () => undefined };
  const toLocal = createRestoreToLocal({
    ...shared,
    window: { window: () => null },
    storage: risk,
    prepareRuntime: async () => undefined,
    autoConfirm: false,
    journal: new desktopCore.OperationJournal(new desktopCore.InMemoryOperationJournalStore()),
    copyAndSwitch: createCopyAndSwitch({
      ...shared,
      paths: { settingsFile: "" },
      info: { snapshot: async () => ({}) },
      success: { opens: () => 0, finish: () => undefined },
      stopForCopy: async () => true,
    }),
  });
  return {
    started: () => started,
    toLocal: (backup) => {
      // The App's own data folder, read once and before the first await: other cases run in this process too.
      const kept = process.env.WORK_INTELLIGENCE_CONFIG_DIR;
      process.env.WORK_INTELLIGENCE_CONFIG_DIR = at.config;
      try {
        return toLocal(backup);
      } finally {
        if (kept === undefined) delete process.env.WORK_INTELLIGENCE_CONFIG_DIR;
        else process.env.WORK_INTELLIGENCE_CONFIG_DIR = kept;
      }
    },
  };
}

/**
 * Restores `source` over `databasePath` as the App does: the real controller, supervisor and child. Only what needs
 * Electron or a serving backend is stood in for: the dialogs answer yes, and stop/start only record that they ran.
 *
 * `storage` is the one name a fix has to accept: the App's `StorageRiskService`, as `createApproveMigration` and
 * `createCopyRunner` already take it. The product before the fix ignores it.
 *
 * `then` presses the button that a refusal offers, for the same backup: `left` is what that answered, `localPath` the
 * database the App was started on.
 */
export async function restoreInApp(request) {
  const { world: at, databasePath, source, storage: risk, whileConfirming, whileStopped, whileSent } = request;
  const events = [];
  const supervisor = realSupervisor(at.root);
  let serving = true;
  const store = new desktopCore.RestoreBackupStore({ clock: Date.now });
  const state = {
    busy: false,
    busyAction: null,
    locale: "zh-TW",
    owner: "EXTERNAL",
    databasePath: () => databasePath,
    backupDirectory: () => at.backups,
    updateSettings: async () => undefined,
    touch: () => undefined,
  };
  const wayOut = createRestoreToLocal ? wayOutOf({ at, state, supervisor, risk, events }) : undefined;
  const controller = createRestore({
    storage: risk,
    store,
    state,
    toLocal: wayOut?.toLocal,
    coordinator: { current: () => null },
    supervisor: {
      get running() {
        return serving ? { port: 1 } : undefined;
      },
      queryActivity: async () => ({ status: "known", busy: [], pendingImport: false }),
      inspectBackups: (request) => supervisor.inspectBackups(request),
      backupRoots: (...request) => supervisor.backupRoots(...request),
      compareBackup: (...request) => supervisor.compareBackup(...request),
      restoreDatabase: (request) => {
        events.push("child");
        whileSent?.();
        return supervisor.restoreDatabase(request);
      },
    },
    backend: {
      restoreWhileStopped: async (replace) => {
        events.push("stop");
        serving = false;
        try {
          whileStopped?.();
          await replace({ markMigrationStarted: async () => undefined });
          serving = true;
          return { ok: true };
        } catch {
          return { ok: false, code: "REPAIR_REQUIRED" };
        }
      },
      start: async () => {
        events.push("start");
        serving = true;
        return { ok: true };
      },
      presenter: () => ({ clear: () => undefined, present: () => undefined }),
      recovery: { cancel: () => undefined, handleFailure: () => undefined },
    },
    agentsRunning: async () => false,
    chooseFile: async () => source,
    confirm: async () => {
      events.push("confirm");
      whileConfirming?.();
      return true;
    },
    backupsChanged: () => undefined,
    log: () => undefined,
  });
  const picked = await controller.pick(1);
  // A newer backup is refused when it is picked; to reach the restore itself it is held as one that changed since.
  const backupId = picked.ok
    ? picked.backup.backupId
    : store.putPicked(1, {
        path: source,
        view: {
          label: "picked",
          fileName: basename(source),
          createdAt: null,
          bytes: 1,
          schemaVersion: null,
          problem: null,
        },
      });
  const result = await controller.run(1, backupId);
  const left = request.then === "way-out" ? await controller.runToLocal?.(1, backupId) : undefined;
  return { ok: result.ok, reason: result.ok ? null : result.reason, result, events, left, localPath: wayOut?.started() };
}

// ---- processes ----

/** Runs a Node program to its end, bounded; on the limit only this child is killed. */
export function runNode(args, { env = {}, cwd = scratch, input = "", timeoutMs = CHILD_TIMEOUT_MS, until } = {}) {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: "pipe" });
    let output = "";
    let stopped = false;
    const stop = () => {
      stopped = true;
      child.kill("SIGKILL");
    };
    const limit = setTimeout(() => {
      output += "\n[time limit]";
      stop();
    }, timeoutMs);
    const read = (chunk) => {
      output += chunk;
      if (!stopped && until?.(output)) stop();
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
    child.stdin.on("error", () => undefined);
    if (input !== null) child.stdin.end(input);
    child.on("error", failed);
    child.on("close", (code) => {
      clearTimeout(limit);
      done({ code, output });
    });
  });
}

/** The environment that keeps a product process inside the world. */
export const processEnvironment = (at, databasePath) => ({
  HOME: at.home,
  WORK_INTELLIGENCE_DB: databasePath,
  WORK_INTELLIGENCE_BACKUP_DIR: at.backups,
  WORK_INTELLIGENCE_CONFIG_DIR: at.config,
});

export function runCli(at, databasePath, args) {
  return runNode([product("apps/server/dist/cli.js"), ...args], { env: processEnvironment(at, databasePath) });
}

export const productFile = product;
