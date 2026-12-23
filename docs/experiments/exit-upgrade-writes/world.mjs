// The world a script writes into: a committed sample of an older release, prepared as a file that release left behind,
// and the real MCP (stdio) and REST (HTTP) processes of a build over it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { FLAGS, onExit, step } from "./report.mjs";
import { FAULT, recordTables } from "./watch.mjs";

export const NEW = fileURLToPath(new URL("../../../", import.meta.url));
const SAMPLES = join(NEW, "tests/fixtures/upgrade");
const MUTATE = new URL("./mutate.mjs", import.meta.url).href;
const WATCH = new URL("./watch.mjs", import.meta.url).href;

export const SAMPLE_VERSIONS = readdirSync(SAMPLES)
  .flatMap((name) => /^schema-(\d+)\.sqlite$/.exec(name)?.[1] ?? [])
  .map(Number)
  .sort((a, b) => a - b);

/** The samples of this run: all, or the ones in `--samples 31-38`. */
export const chosenSamples = () =>
  SAMPLE_VERSIONS.filter((version) => {
    const [from, to = from] = (FLAGS.samples ?? "0-9999").split("-").map(Number);
    return version >= from && version <= to;
  });

/** The built checkout of the release users come from; only the scripts that compare with it ask for it. */
export function oldBuild() {
  const given = FLAGS.old ?? process.env.WI_OLD_BUILD;
  const build = given && resolve(given);
  if (build && existsSync(join(build, "apps/mcp/dist/index.js"))) return build;
  throw new Error("Pass --old <a built checkout of v1.7.36> (README.md says how to make one).");
}

export const { LATEST_SCHEMA_VERSION: LATEST } = await import(
  pathToFileURL(join(NEW, "packages/storage/dist/index.js")).href
);

const fromMcp = createRequire(join(NEW, "apps/mcp/package.json"));
const { Client } = await import(pathToFileURL(fromMcp.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { StdioClientTransport } = await import(
  pathToFileURL(fromMcp.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href
);

const children = new Set();
/** A child that is still running when the script ends is killed. */
export function track(child) {
  children.add(child);
  child.once?.("exit", () => children.delete(child));
}
export function temporaryFolder() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "wi-upgrade-writes-")));
  onExit(() => rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));
  return folder;
}

export function withDatabase(file, work, options = {}) {
  const db = new DatabaseSync(file, { timeout: 5_000, ...options });
  try {
    return work(db);
  } finally {
    db.close();
  }
}

// ---- The file an older release left behind -------------------------------------------------------------------------

const TOKEN = "zebrafixturetoken";
/** The request `tests/fixtures/upgrade/seed.mjs` made each finished Session with; 31 stored no private block. */
export function seededRequest(name, index, version) {
  const secret = index === 0 && version > 31 ? " <private>zephyrquill secret plan</private>" : "";
  return {
    idempotencyKey: `${name}-session-${index}`,
    title: `Synthetic ${name} step ${index}`,
    summary: `Tuned the ${TOKEN} valve lease in ${name}, part ${index}.${secret}`,
    workSummary: {
      outcomes: [`Lease ${index} holds.`],
      scope: ["src/valve.ts"],
      decisions: [`Keep the lease under ${index + 2} minutes because the coil overheats.`],
      verification: ["pnpm test passed."],
      nextSteps: [`Check valve ${index} after rain.`, `Review zone ${index} wiring.`],
    },
    changedFiles: ["src/valve.ts", `src/zone-${index}.ts`],
    verification: { status: "passed" },
    git: { branch: "main", commitSha: `${name === "alpha" ? "a" : "b"}${index}`.repeat(4).padEnd(40, "c") },
    events: [
      { type: "execution", summary: `Ran valve tests ${index}`, details: { exitCode: 0 } },
      { type: "note", summary: `Chose a short lease ${index}` },
    ],
    handoffContent: `# Handoff\nThe ${TOKEN} valve ${index} sticks when cold.${secret}\nVisible tail`,
  };
}

const EMPTY_WORK = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
export const START_KEYS = ["start-same", "start-other", "start-meta"];
/** A start record as an Agent sends it. */
export const startRequest = (key) => ({
  idempotencyKey: key,
  title: `Begin ${key}`,
  summary: `Began ${key} on the valve.`,
  workSummary: EMPTY_WORK,
  changedFiles: [],
  verification: { status: "in_progress" },
});

/** Text corrections the older release stored under a key, with the texts they replaced beside them. */
export const OLD_SUMMARY = { idempotencyKey: "old-summary", summary: "The old lease was cut." };
export const oldWork = (version) => ({
  idempotencyKey: "old-work",
  workSummary: {
    ...seededRequest("beta", 2, version).workSummary,
    verification: ["pnpm test passed twice."],
  },
});

const HANDOFFS = ".openspec/handoffs";
const handoffText = (title, outcome) =>
  `# ${title}\n\nDate: 2026-11-0${title.length % 9 || 9}\nStatus: completed\n\n## Summary\n\n${outcome}\n\n## Verification\n\npnpm test passed.\n`;
export function writeHandoff(root, name, outcome) {
  mkdirSync(join(root, HANDOFFS), { recursive: true });
  writeFileSync(join(root, HANDOFFS, `${name}.md`), handoffText(`Valve ${name}`, outcome));
  return `${HANDOFFS}/${name}.md`;
}

const uuid = (text) =>
  createHash("sha256")
    .update(text)
    .digest("hex")
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");

/** Adds rows through SQL, naming the columns this schema has, so one description fits every sample. */
function insert(db, table, row) {
  const own = new Set(
    db
      .prepare(`PRAGMA table_info("${table}")`)
      .all()
      .map(({ name }) => name),
  );
  const names = Object.keys(row).filter((name) => own.has(name));
  db.prepare(`INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...names.map((name) => row[name]),
  );
}

/** The rows a release before prints stores for a request with nothing but its texts; run-compare.mjs holds it to that. */
function plantSession(db, projectId, { idempotencyKey, title, summary, verification }, at, own = {}, event = {}) {
  const id = uuid(`session ${idempotencyKey}`);
  const revision = db.prepare("SELECT data_revision AS top FROM change_revisions").get().top + 1;
  insert(db, "sessions", {
    id,
    project_id: projectId,
    idempotency_key: idempotencyKey,
    title,
    summary,
    work_summary_json: JSON.stringify(EMPTY_WORK),
    status: "finalized",
    execution_status: "completed",
    completed_at: at,
    created_at: at,
    changed_files_json: "[]",
    changed_files_provenance_json: "[]",
    changed_file_changes_json: "[]",
    verification_json: JSON.stringify(verification),
    updated_at: at,
    content_updated_at: at,
    changed_files_confirmed: 1,
    redaction_count: 0,
    receipt_revision: revision,
    ...own,
  });
  insert(db, "work_events", {
    id: uuid(`event ${idempotencyKey}`),
    session_id: id,
    type: "finalized",
    summary: "Session finalized after closing handoff.",
    occurred_at: at,
  });
  if (event.type)
    insert(db, "work_events", { id: uuid(`source ${idempotencyKey}`), session_id: id, occurred_at: at, ...event });
  return id;
}

/** An hour ago: a release empties the texts of a correction after seven days, and a fixed date would pass that. */
const CORRECTED_AT = new Date(Date.now() - 3_600_000).toISOString();

/** The rows a release before 1.8 stores for OLD_SUMMARY and oldWork; run-compare.mjs holds it to that. */
function plantCorrections(db, version, at) {
  const { id, summary } = db.prepare("SELECT id, summary FROM sessions WHERE idempotency_key = 'beta-session-2'").get();
  const { idempotencyKey, workSummary } = oldWork(version);
  const previous = db.prepare("SELECT work_summary_json AS text FROM sessions WHERE id = ?").get(id).text;
  const resulting = JSON.stringify(workSummary);
  const asSent = {
    ...workSummary,
    decisions: workSummary.decisions.map((text) => ({ text, origin: "unspecified" })),
  };
  const row = { session_id: id, mode: "replace", created_at: at };
  insert(db, "session_summary_updates", {
    ...row,
    id: uuid("old summary"),
    idempotency_key: OLD_SUMMARY.idempotencyKey,
    summary: OLD_SUMMARY.summary,
    previous_summary: summary,
    resulting_summary: OLD_SUMMARY.summary,
  });
  insert(db, "session_work_summary_updates", {
    ...row,
    id: uuid("old work"),
    idempotency_key: idempotencyKey,
    work_summary_json: JSON.stringify(asSent),
    previous_work_summary_json: previous,
    resulting_work_summary_json: resulting,
  });
  db.prepare("UPDATE sessions SET summary = ?, work_summary_json = ?, updated_at = ? WHERE id = ?").run(
    OLD_SUMMARY.summary,
    resulting,
    at,
    id,
  );
}

/**
 * A sample as its release left it on this machine: the projects in folders that exist, three start records still in
 * progress, one handoff already imported and two corrections made under a key. The samples hold none of these, and
 * only finished rows would be tested.
 */
export function prepareSample(version, { plant = true } = {}) {
  const folder = temporaryFolder();
  const file = join(folder, "work.sqlite");
  copyFileSync(join(SAMPLES, `schema-${version}.sqlite`), file);
  const roots = {};
  withDatabase(file, (db) => {
    for (const { id, name } of db.prepare("SELECT id, name FROM projects ORDER BY name").all()) {
      const short = name.replace("Synthetic ", "");
      roots[short] = join(folder, short);
      mkdirSync(roots[short]);
      db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(roots[short], id);
    }
    if (!plant) return;
    const { id } = db.prepare("SELECT id FROM projects WHERE name = 'Synthetic alpha'").get();
    START_KEYS.forEach((key, index) => plantSession(db, id, startRequest(key), `2026-12-03T0${index}:00:00.000Z`));
    const path = writeHandoff(roots.alpha, "imported", "The coil was replaced.");
    const hash = createHash("sha256").update(`${id}\n${path}`).digest("hex");
    const summary = `Historical handoff imported from ${path}.`;
    const verification = {
      status: "passed",
      summary: "Historical handoff reports a passed verification; no new check was executed by the importer.",
    };
    const at = "2026-11-05T00:00:00.000Z";
    const session = plantSession(
      db,
      id,
      { idempotencyKey: `handoff-import:v1:${hash}`, title: "Valve imported", summary, verification },
      at,
      { external_session_id: `handoff:${path}`, work_summary_json: "{}", changed_files_confirmed: 0 },
      { type: "closing", summary, details_json: JSON.stringify({ source: "handoff-import", sourcePath: path }) },
    );
    insert(db, "raw_snapshots", {
      id: uuid("handoff snapshot"),
      session_id: session,
      project_id: id,
      kind: "handoff",
      source_path: path,
      content: readFileSync(join(roots.alpha, path), "utf8"),
      captured_at: at,
    });
    plantCorrections(db, version, CORRECTED_AT);
  });
  return { version, folder, file, roots };
}

// ---- The processes ---------------------------------------------------------------------------------------------------

export const environment = (world) => ({
  PATH: process.env.PATH,
  HOME: world.folder,
  WORK_INTELLIGENCE_DB: world.file,
  WORK_INTELLIGENCE_CONFIG_DIR: join(world.folder, "config"),
  WORK_INTELLIGENCE_BACKUP: "off",
  WORK_INTELLIGENCE_BACKUP_DIR: join(world.folder, "backups"),
  ...(world.watchLog ? { WI_WATCH_LOG: world.watchLog } : {}),
});
/** `patch` starts a wrong version; a world with a `watchLog` gets the reader of watch.mjs. */
const nodeArguments = (patch, world) => [
  "--no-warnings",
  ...(patch ? ["--import", `${MUTATE}?patch=${patch}`] : []),
  ...(world.watchLog ? ["--import", WATCH] : []),
];

/** The MCP server as an Agent starts it. `call(tool, operation, arguments)` answers `{ ok, value }`. */
export async function openMcp(build, world, { patch } = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [...nodeArguments(patch, world), join(build, "apps/mcp/dist/index.js")],
    env: environment(world),
    stderr: "pipe",
  });
  let said = "";
  transport.stderr?.on("data", (data) => (said += data));
  const client = new Client({ name: "upgrade-writes", version: "1" });
  await step(`start MCP on schema ${world.version}`, () => client.connect(transport)).catch((error) => {
    throw new Error(`${error.message}\n${said}`);
  });
  const child = { pid: transport.pid };
  track(child);
  return {
    kind: "mcp",
    async call(tool, operation, input) {
      const answer = await step(`MCP ${operation} on schema ${world.version}`, () =>
        client.callTool({ name: tool, arguments: { operation, arguments: input } }),
      );
      const text = answer.content.map((part) => part.text).join("");
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        value = { text };
      }
      return { ok: answer.isError !== true, value };
    },
    async close() {
      await step("close MCP", () => client.close());
      children.delete(child);
    },
  };
}

const freePort = () =>
  new Promise((done, failed) => {
    const probe = createServer();
    probe.once("error", failed);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

/** The API server as `pnpm start:server` starts it. `call(method, path, body)` answers `{ ok, status, value }`. */
export async function openRest(build, world, { patch } = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [...nodeArguments(patch, world), join(build, "apps/server/dist/index.js")], {
    env: { ...environment(world), WORK_INTELLIGENCE_PORT: String(port) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  track(child);
  const ended = new Promise((done) => child.once("exit", done));
  let said = "";
  await step(`start REST on schema ${world.version}`, () =>
    Promise.race([
      new Promise((done) => {
        child.stderr.on("data", (data) => {
          said += data;
          if (said.includes("API listening on")) done();
        });
      }),
      ended.then((code) => {
        throw new Error(`The API ended with ${code}: ${said}`);
      }),
    ]),
  );
  return {
    kind: "rest",
    async call(method, path, body) {
      return step(`REST ${method} ${path} on schema ${world.version}`, async () => {
        const response = await globalThis.fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          ...(body === undefined
            ? {}
            : {
                headers: { "Content-Type": "application/json" },
                body: typeof body === "string" ? body : JSON.stringify(body),
              }),
        });
        const text = await response.text();
        return { ok: response.ok, status: response.status, text, value: text === "" ? null : JSON.parse(text) };
      });
    },
    async close() {
      child.kill("SIGTERM");
      await step("close REST", () => ended);
    },
  };
}

/**
 * Starts the API server on the file and lets it end itself after migration `version`, as if it were killed there.
 * `patch` can add a wrong version of the upgrade to that.
 */
export async function upgradeKilledAfter(world, version, patch) {
  const patches = ["stop-after-migration", ...(patch ? [patch] : [])].join(",");
  const child = spawn(process.execPath, [...nodeArguments(patches, world), join(NEW, "apps/server/dist/index.js")], {
    env: { ...environment(world), WORK_INTELLIGENCE_PORT: String(await freePort()), WI_STOP_AFTER: String(version) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  track(child);
  let said = "";
  child.stderr.on("data", (data) => (said += data));
  const [, signal] = await step(
    `kill schema ${world.version} after migration ${version}`,
    () => new Promise((done) => child.once("close", (...how) => done(how))),
  );
  if (signal !== "SIGKILL") throw new Error(`Schema ${world.version} was not killed after ${version}: ${said}`);
}

/** The last migration before the one that gives a Session the print of its request, and that one. */
export const [BEFORE_PRINTS, PRINTS] = (() => {
  const text = readFileSync(join(NEW, "packages/storage/dist/schema-migrations.js"), "utf8");
  const versions = [...text.matchAll(/^ {8}version: (\d+),\s+name: "([^"]+)"/gm)];
  const at = versions.findIndex(([, , name]) => name === "session-request-fingerprint");
  if (at < 1) throw new Error("No migration is named session-request-fingerprint.");
  return [Number(versions[at - 1][1]), Number(versions[at][1])];
})();

/**
 * A sample whose file stopped at the schema just before prints: the migrations up to there run one by one, each is
 * committed, and the process ends itself. So the only step left to the next start is the one that adds the print.
 */
export async function prepareBeforePrints(version = SAMPLE_VERSIONS.at(-1)) {
  const world = prepareSample(version);
  await upgradeKilledAfter(world, BEFORE_PRINTS, "migrations-commit-alone");
  const { at, print } = withDatabase(world.file, (db) => ({
    at: db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get().version,
    print: db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'request_fingerprint'").get(),
  }));
  if (at !== BEFORE_PRINTS || print) throw new Error(`The file stopped at schema ${at}, not before prints.`);
  return world;
}

onExit(() => {
  for (const { pid } of children) {
    try {
      if (pid) process.kill(pid, "SIGKILL");
    } catch {
      // It has ended already.
    }
  }
});

// ---- What the file holds ---------------------------------------------------------------------------------------------

const quoted = (name) => `"${name.replaceAll('"', '""')}"`;
const readers = new Map();
onExit(() => {
  for (const { db } of readers.values()) db.close();
});
/** One reader per file: opening a file reads its whole schema, which costs more than the rows of a sample. */
function readerOf(file) {
  if (!readers.has(file)) {
    const db = new DatabaseSync(file, { timeout: 5_000, readOnly: true });
    const tables = recordTables(db).map((table) => ({
      table,
      key: db
        .prepare(`PRAGMA table_info(${quoted(table)})`)
        .all()
        .filter(({ pk }) => pk > 0)
        .map(({ name }) => name),
      rows: db.prepare(`SELECT * FROM ${quoted(table)}`),
    }));
    readers.set(file, { db, tables });
  }
  return readers.get(file);
}

/**
 * Every row of every table: table -> primary key -> row. Two snapshots are equal exactly when the file's data is. The
 * tables are the ones the file had at its first snapshot, so take that after the upgrade.
 */
export function snapshot(file) {
  const { db, tables } = readerOf(file);
  db.exec("BEGIN");
  try {
    return new Map(
      tables.map(({ table, key, rows }) => [
        table,
        new Map(
          rows
            .all()
            .map((row, index) => [key.length > 0 ? JSON.stringify(key.map((name) => row[name])) : String(index), row]),
        ),
      ]),
    );
  } finally {
    db.exec("COMMIT");
  }
}

/** What changed: `{ table, op, key, row }` for an added or removed row, `{ table, op, key, from, to }` for a changed one. */
export function delta(before, after) {
  const changes = [];
  for (const table of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(table) ?? new Map();
    const now = after.get(table) ?? new Map();
    for (const [key, row] of now) {
      const was = old.get(key);
      if (!was) changes.push({ table, op: "added", key, row });
      else {
        const columns = Object.keys(row).filter((name) => row[name] !== was[name]);
        if (columns.length === 0) continue;
        const pick = (from) => Object.fromEntries(columns.map((name) => [name, from[name]]));
        changes.push({ table, op: "changed", key, from: pick(was), to: pick(row) });
      }
    }
    for (const [key, row] of old) if (!now.has(key)) changes.push({ table, op: "removed", key, row });
  }
  return changes;
}

/** Problems the engine sees: broken references, a damaged file, a search index that does not match its text. */
export function engineProblems(file) {
  return withDatabase(file, (db) => {
    const problems = [
      ...db.prepare("PRAGMA foreign_key_check").all(),
      ...db
        .prepare("PRAGMA integrity_check")
        .all()
        .filter((row) => row.integrity_check !== "ok"),
    ].map((row) => JSON.stringify(row));
    try {
      db.exec("INSERT INTO search_fts(search_fts) VALUES ('integrity-check')");
    } catch (error) {
      problems.push(`search_fts: ${error.message}`);
    }
    return problems;
  });
}

// ---- A write that fails at its k-th row ------------------------------------------------------------------------------

/**
 * Every row written adds one to `n`, and the k-th one fails its statement. The count is part of the transaction, so a
 * rollback takes it back: after a call, `n` is how many row writes were kept.
 */
export function installFaults(file) {
  withDatabase(file, (db) => {
    db.exec(`CREATE TABLE ${FAULT} (n INTEGER NOT NULL, k INTEGER NOT NULL); INSERT INTO ${FAULT} VALUES (0, 0)`);
    for (const table of recordTables(db))
      for (const operation of ["INSERT", "UPDATE", "DELETE"])
        db.exec(`CREATE TRIGGER ${quoted(`wi_fault_${table}_${operation}`)} AFTER ${operation} ON ${quoted(table)} BEGIN
          UPDATE ${FAULT} SET n = n + 1;
          SELECT RAISE(ABORT, 'injected fault') FROM ${FAULT} WHERE n = k;
        END`);
  });
}

/** Watches a file from a connection of its own: `committed()` is whether another connection changed it since `mark()`. */
export class Observer {
  #db;
  #version;

  constructor(file) {
    this.#db = new DatabaseSync(file, { timeout: 5_000 });
    this.mark();
    onExit(() => this.close());
  }

  #now() {
    return this.#db.prepare("PRAGMA data_version").get().data_version;
  }

  mark() {
    this.#version = this.#now();
  }

  committed() {
    return this.#now() !== this.#version;
  }

  failAt(k) {
    this.#db.prepare(`UPDATE ${FAULT} SET n = 0, k = ?`).run(k);
    this.mark();
  }

  close() {
    if (this.#db.isOpen) this.#db.close();
  }
}

// ---- One wording for two runs ------------------------------------------------------------------------------------------

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g;
const SEQUENCE = /^(receipt_revision|walk_seq|change_seq|reviewed_through_revision|data_revision|audit_revision)$/;

/** Names ids by their place in the file before the run, and tells a time of the run from one that was there. */
export function wording(world, start) {
  const names = new Map();
  const known = new Set();
  for (const [table, rows] of start) {
    let index = 0;
    for (const row of rows.values()) {
      if (typeof row.id === "string" && !names.has(row.id)) names.set(row.id, `${table}#${index}`);
      index += 1;
      for (const value of Object.values(row))
        if (typeof value === "string") for (const time of value.match(TIME) ?? []) known.add(time);
    }
  }
  const text = (value) =>
    value
      .replaceAll(world.folder, "<folder>")
      .replace(UUID, (id) => names.get(id) ?? "<new id>")
      .replace(TIME, (time) => (known.has(time) ? time : "<now>"))
      .replace(/sha256:[0-9a-f]{64}/g, "<print>")
      .replace(/\b[0-9a-f]{8}\.\d+\b/g, "<revision>");
  const say = (value, name = "") => {
    if (SEQUENCE.test(name) && typeof value === "number") return "<sequence>";
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map((entry) => say(entry));
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, say(entry, key)]));
    return value;
  };
  return say;
}

/** Changes in one wording and one order, without the tables an index or a counter is kept in. */
const DERIVED = /^(change_revisions|search_|related_work|schema_migrations|agent_read_audit)/;
export const comparable = (changes, say) =>
  changes
    .filter(({ table }) => !DERIVED.test(table))
    .map((change) => JSON.stringify(say(change)))
    .sort();
