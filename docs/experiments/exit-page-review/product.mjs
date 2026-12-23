// The built product behind the interface sequences.mjs runs (`pnpm build` first; WI_PRODUCT_ROOT names another
// checkout). Agent operations on a page go through the MCP server, the rest through the store the Web UI uses. Nothing
// here reads a progress column: facts() reads Sessions, links and the page's sections; status() is the page list.
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workerData } from "node:worker_threads";
import { randomOf } from "./sequences.mjs";

const SLUG = "architecture";

const ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "../../.."));
const load = (path) => import(pathToFileURL(join(ROOT, path)).href);
const storage = await load("packages/storage/dist/index.js");
const { createWorkIntelligenceMcpServer } = await load("apps/mcp/dist/server.js");
const sdk = createRequire(join(ROOT, "apps/mcp/package.json"));
const esm = (name) => import(pathToFileURL(sdk.resolve(name).replace("/cjs/", "/esm/")).href);
const { Client } = await esm("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await esm("@modelcontextprotocol/sdk/inMemory.js");

/** A worker keeps its files inside its parent's folder, so the parent's exit removes them even after a time-out. */
export const scratch = mkdtempSync(join(workerData?.scratch ?? tmpdir(), "wi-exit-page-review-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
const folder = (name) => {
  const path = join(scratch, `${(folders += 1)}`, name);
  mkdirSync(path, { recursive: true });
  return path;
};

// Orders fall back to ids, so a run repeats exactly only when the ids do.
let random = randomOf(1);
const hex = (digits) => Array.from({ length: digits }, () => Math.floor(random() * 16).toString(16)).join("");
crypto.randomUUID = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
syncBuiltinESMExports();
mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1, 8) });

const plainRows = (statement, ...values) => statement.all(...values).map((row) => ({ ...row }));

class ProductMachine {
  #keys = 0;

  constructor(path, projectId, root) {
    Object.assign(this, { path, projectId, root });
    this.store = new storage.WorkIntelligenceStore(path);
    this.db = this.store.db;
  }

  async connect() {
    const server = createWorkIntelligenceMcpServer(this.store, "0.0.0", storage.LATEST_SCHEMA_VERSION);
    this.client = new Client({ name: "synthetic-agent", version: "1.0.0" });
    const [near, far] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(far), this.client.connect(near)]);
  }

  async call(dispatcher, operation, args) {
    const answer = await this.client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    if (answer.isError) throw new Error(`${operation} answered ${answer.content[0].text}`);
    return JSON.parse(answer.content[0].text);
  }

  key() {
    return `key-${(this.#keys += 1)}-${hex(8)}`;
  }

  async close() {
    await this.client?.close();
    this.store.close();
  }
}

let pair;
/** Two machines that track one project; b got it from a file of a. Built once, and copied for every run. */
function template() {
  if (pair) return pair;
  const paths = { a: join(folder("template"), "a.db"), b: join(folder("template"), "b.db") };
  const roots = { a: folder("harbor"), b: folder("harbor") };
  const a = new storage.WorkIntelligenceStore(paths.a);
  const { id } = a.addProject("Harbor", roots.a);
  a.updateProject(id, { status: "tracked" });
  const b = new storage.WorkIntelligenceStore(paths.b);
  b.importProjectData({ bundle: globalThis.structuredClone(a.exportProjectData({ type: "project", projectId: id })) });
  b.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(roots.b, id);
  b.updateProject(id, { status: "tracked" });
  for (const store of [a, b]) {
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
  }
  pair = { paths, roots, projectId: id };
  return pair;
}

export class ProductWorld {
  #labels = new Map();
  #ids = new Map();

  static async open(seed) {
    random = randomOf(seed);
    mock.timers.setTime(Date.UTC(2030, 0, 1, 8));
    const { paths, roots, projectId } = template();
    const world = new ProductWorld();
    world.machines = {};
    world.directory = folder("run");
    for (const on of ["a", "b"]) {
      const path = join(world.directory, `${on}.db`);
      copyFileSync(paths[on], path);
      world.machines[on] = new ProductMachine(path, projectId, roots[on]);
      await world.machines[on].connect();
    }
    return world;
  }

  #label = (id) => this.#labels.get(id) ?? id;

  async facts(on) {
    const { db, projectId, store } = this.machines[on];
    const rows = plainRows(
      db.prepare(
        `SELECT id, changed_files_json AS files, changed_files_confirmed AS confirmed, voided_at AS voided
         FROM sessions WHERE project_id = ? ORDER BY completed_at, id`,
      ),
      projectId,
    );
    const sessions = new Map(
      rows.map(({ id, files, confirmed, voided }) => {
        const list = JSON.parse(files);
        const known = confirmed === 1 || list.length > 0;
        return [this.#label(id), { shown: voided === null, files: known ? list : null }];
      }),
    );
    const links = plainRows(
      db.prepare("SELECT session_id AS l, related_session_id AS r FROM session_links WHERE removed_at IS NULL"),
    ).map(({ l, r }) => [this.#label(l), this.#label(r)]);
    const page = store.listKnowledgePages({ projectId }).items.find((item) => item.slug === SLUG);
    return {
      sessions,
      links,
      page: page && {
        version: page.version,
        sections: page.sections.map(({ heading, content, sourceSessionIds }) => ({
          heading,
          content,
          sources: sourceSessionIds.map(this.#label),
        })),
      },
    };
  }

  /** What the page says of itself, and what a read would list now (nobody is shown it, so it is not in the ledger). */
  async status(on) {
    const { store, projectId, root } = this.machines[on];
    const page = store.listKnowledgePages({ projectId }).items.find((item) => item.slug === SLUG);
    if (!page?.version) return { version: 0, fresh: false, newCount: 0, late: [], news: [] };
    const read = this.#review(on, () => store.getKnowledgePageContext({ projectRoot: root, slug: SLUG }));
    return {
      version: page.version,
      fresh: page.status === "fresh",
      newCount: page.newSessionCount,
      late: this.#withReason(read, "late"),
      news: this.#withReason(read, "new"),
      claimed: page.checkedThrough && this.#label(page.checkedThrough.sessionId),
    };
  }

  /** A pending update request turns the read into a full one, without reasons; this looks past the request. */
  #review(on, read) {
    const { db } = this.machines[on];
    db.exec("SAVEPOINT look");
    try {
      db.prepare("UPDATE knowledge_pages SET update_requested_at = NULL WHERE slug = ?").run(SLUG);
      return read();
    } finally {
      db.exec("ROLLBACK TO look; RELEASE look");
    }
  }

  #withReason(read, reason) {
    return read.sessions.filter(({ reasons }) => reasons.includes(reason)).map(({ id }) => this.#label(id));
  }

  #listed(read) {
    const entries = [...read.sessions, ...(read.unmappedSessions ?? [])];
    const isNew = ({ reasons }) => reasons === undefined || reasons.some((reason) => reason !== "source_changed");
    const newest = entries.filter(({ reasons }) => reasons?.includes("new")).at(-1);
    const through = read.checkedThroughCandidate ?? (read.mode === "full" ? read.sessions[0]?.id : newest?.id);
    return {
      listed: entries.map(({ id }) => this.#label(id)),
      asNew: read.mode === "full" ? [] : entries.filter(isNew).map(({ id }) => this.#label(id)),
      // Only late Sessions listed: the tool asks for the credential alone.
      through: through ? this.#label(through) : null,
    };
  }

  async act(on, op, input) {
    const machine = this.machines[on];
    mock.timers.setTime(input.now);
    return this[`_${op}`](machine, input);
  }

  async _session(machine, { label, files, related, maintains, at }) {
    const input = {
      projectRoot: machine.root,
      idempotencyKey: machine.key(),
      title: `Fictional ${label}.`,
      summary: `Fictional ${label}.`,
      ...(files === null ? {} : { changedFiles: files }),
      ...(related.length > 0 ? { relatedSessionIds: related.map((other) => this.#ids.get(other)) } : {}),
      ...(maintains ? { maintainedKnowledgePages: [SLUG] } : { completedAt: new Date(at).toISOString() }),
      verification: { status: "passed" },
    };
    const result = machine.store.finalizeSession(input);
    if (result.outcome !== "finalized") throw new Error(`finalize answered ${JSON.stringify(result)}`);
    this.#ids.set(label, result.session.id);
    this.#labels.set(result.session.id, label);
    return {};
  }

  async _files(machine, { label, files }) {
    const input = { sessionId: this.#ids.get(label), changedFiles: files };
    const result = machine.store.updateSessionMetadata(input);
    if (result.outcome === "not_found") throw new Error("The Session to change is gone.");
    return {};
  }

  async _link(machine, { left, right, linked }) {
    machine.store.linkSessions({
      sessionId: this.#ids.get(left),
      relatedSessionId: this.#ids.get(right),
      relation: "related",
      linked,
    });
    return {};
  }

  async _void(machine, { label, voided }) {
    machine.store.setSessionVoid({ sessionId: this.#ids.get(label), voided, ...(voided && { reason: "Synthetic." }) });
    return {};
  }

  async _delete(machine, input) {
    const { voided } = machine.db
      .prepare("SELECT voided_at AS voided FROM sessions WHERE id = ?")
      .get(this.#ids.get(input.label));
    if (voided === null) await this._void(machine, { ...input, voided: true });
    machine.store.deleteSession(this.#ids.get(input.label));
    return {};
  }

  async _request(machine) {
    return this.#answer(
      await machine.call("work_write_idempotent", "work_request_knowledge_page_update", this.#page(machine)),
      "knowledge_page_update_requested",
    );
  }

  #page(machine) {
    return { projectRoot: machine.root, slug: SLUG };
  }

  #answer(result, done) {
    if (result.outcome !== done) return { refused: result.reason ?? result.outcome };
    return { warned: (result.warnings ?? []).length > 0 };
  }

  async _read(machine, { only }) {
    const read = await machine.call("work_read", "work_get_knowledge_page_context", {
      ...this.#page(machine),
      ...(only ? { reviewOnly: true } : {}),
    });
    if (read.outcome !== "knowledge_page_context") return { refused: read.outcome };
    const { unreadHistory, confirmedUnrelated, partialEvidence } = read.notListed ?? {};
    return {
      full: read.mode === "full",
      token: read.reviewToken,
      counts: { unreadHistory, confirmedUnrelated, partialEvidence },
      ...this.#listed(read),
    };
  }

  async _mark(machine, { token, through }) {
    const throughSessionId = this.#ids.get(through);
    if (!token && !throughSessionId) return { refused: "nothing to mark" };
    const result = await machine.call("work_write_idempotent", "work_mark_knowledge_page_checked", {
      ...this.#page(machine),
      ...(throughSessionId ? { throughSessionId } : {}),
      ...(token ? { reviewToken: token } : {}),
    });
    return this.#answer(result, "knowledge_page_checked");
  }

  #sections(sections) {
    return sections.map(({ heading, content, sources }) => ({
      heading,
      content,
      sourceSessionIds: sources.map((label) => this.#ids.get(label)),
    }));
  }

  async _save(machine, { token, through, sections, upsert }) {
    const result = await machine.call("work_write_idempotent", "work_save_knowledge_page", {
      ...this.#page(machine),
      idempotencyKey: machine.key(),
      [upsert ? "upsertSections" : "sections"]: this.#sections(sections),
      ...(token ? { reviewToken: token } : {}),
      ...(upsert && through ? { checkedThroughSessionId: this.#ids.get(through) } : {}),
    });
    return this.#answer(result, "knowledge_page_saved");
  }

  async _web(machine, { sections }) {
    const page = machine.store
      .listKnowledgePages({ projectId: machine.projectId })
      .items.find((item) => item.slug === SLUG);
    const result = machine.store.updateKnowledgePage({ pageId: page.id, sections: this.#sections(sections) });
    return this.#answer(result, "knowledge_page_updated");
  }

  async file(on) {
    const { store, projectId } = this.machines[on];
    return JSON.stringify(store.exportProjectData({ type: "project", projectId }));
  }

  async import(to, text, { strategy, entry, now }) {
    mock.timers.setTime(now);
    const { store } = this.machines[to];
    const request = { bundle: JSON.parse(text), strategy };
    if (entry === "bundle") return { changed: store.importProjectData(request).changed };
    const input = storage.readProjectDataImportBytes(Buffer.from(JSON.stringify(request)), {
      envelope: "request",
      spillPath: join(folder("spill"), "import.spill"),
    });
    try {
      return { changed: store.importProjectData(input).changed };
    } finally {
      input.dispose();
    }
  }

  async exported(on) {
    const { tables } = JSON.parse(await this.file(on));
    return JSON.stringify(tables);
  }

  async close() {
    for (const machine of Object.values(this.machines)) await machine.close();
    rmSync(this.directory, { recursive: true, force: true });
  }
}
