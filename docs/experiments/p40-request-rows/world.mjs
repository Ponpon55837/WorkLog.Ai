// Real stores of either product (today's, or the copy with request rows), a clock and random ids the script sets.
// Synthetic data only; every file is in a temporary folder that is removed at the end.
/* global Buffer, structuredClone */
import crypto from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";

const scratch = mkdtempSync(join(tmpdir(), "wi-p40-world-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
export const folder = (name = "f") => {
  const path = join(scratch, `${(folders += 1)}`, name);
  mkdirSync(path, { recursive: true });
  return path;
};

let state = 1;
const digit = () => {
  state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
  return ((state >> 16) & 15).toString(16);
};
const hex = (digits) => Array.from({ length: digits }, digit).join("");
crypto.randomUUID = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
syncBuiltinESMExports();
export const seedIds = (seed) => {
  state = (seed * 7_919 + 1) & 0x7fffffff;
};

const START = Date.UTC(2030, 0, 1, 8);
let now = START;
mock.timers.enable({ apis: ["Date"], now });
export const setClock = (ms) => mock.timers.setTime((now = ms));
/** The next second; `behind` is how far a machine's clock is behind. */
export const tick = (behind = 0) => {
  now += 1_000;
  mock.timers.setTime(now - behind);
};
export const resetClock = () => setClock(START);

const loaded = new Map();
export async function product(root) {
  if (!loaded.has(root)) {
    const storage = await import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
    loaded.set(root, { root, storage });
  }
  return loaded.get(root);
}

export const SLUG = "architecture";
const section = (text, source) => [{ heading: "Rules", content: text, sourceSessionIds: [source] }];

/** One database of one product, with the page's operations as its two entries call the store. */
export class Machine {
  #saves = 0;

  constructor(made, path = ":memory:", { root = undefined, projectId = undefined, source = undefined } = {}) {
    this.product = made;
    this.path = path;
    this.store = new made.storage.WorkIntelligenceStore(path);
    this.db = this.store.db;
    Object.assign(this, { root, projectId, source });
    this.rows =
      this.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'knowledge_page_update_requests'").get() !== undefined;
  }

  /** A tracked project with one finished Session for the page to cite. */
  start() {
    this.root = folder("project");
    this.projectId = this.store.addProject("Fictional", this.root).id;
    this.track();
    this.source = this.session(hex(12));
    return this;
  }

  track() {
    this.store.updateProject(this.projectId, { status: "tracked" });
  }

  session(key) {
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: `session-${key}`,
      title: "Fictional Session",
      summary: "Fictional summary.",
      changedFiles: [],
      verification: { status: "not_run" },
    });
    return result.session.id;
  }

  /** Asks for an update and returns the id of the row it made (today's product: the time its cell holds). */
  request(extra = {}) {
    const before = new Set(this.stored().map((row) => row.id));
    const result = this.store.requestKnowledgePageUpdate({ projectRoot: this.root, slug: SLUG, ...extra });
    if (result.outcome !== "knowledge_page_update_requested") throw new Error(JSON.stringify(result));
    return this.stored().find((row) => !before.has(row.id)).id;
  }

  read(extra = {}) {
    return this.store.getKnowledgePageContext({ projectRoot: this.root, slug: SLUG, ...extra });
  }

  save(reviewToken, content = `Text ${(this.#saves += 1)}`) {
    return this.store.saveKnowledgePage({
      projectRoot: this.root,
      slug: SLUG,
      idempotencyKey: `save-${hex(12)}`,
      ...(reviewToken ? { reviewToken } : {}),
      sections: section(content, this.source),
    });
  }

  updateSection(reviewToken) {
    return this.store.saveKnowledgePage({
      projectRoot: this.root,
      slug: SLUG,
      idempotencyKey: `section-${hex(12)}`,
      reviewToken,
      upsertSections: section(`Section ${(this.#saves += 1)}`, this.source).map((entry) => ({
        ...entry,
        heading: "Added",
      })),
    });
  }

  check(reviewToken, throughSessionId = undefined) {
    return this.store.markKnowledgePageChecked({
      projectRoot: this.root,
      slug: SLUG,
      reviewToken,
      ...(throughSessionId ? { throughSessionId } : {}),
    });
  }

  page() {
    const result = this.store.listKnowledgePages({ projectRoot: this.root });
    return result.items.find((page) => page.slug === SLUG);
  }

  webSave(page, seenRequestIds = undefined) {
    return this.store.updateKnowledgePage({
      pageId: page.id,
      baseVersion: page.version,
      sections: section(`Web ${(this.#saves += 1)}`, this.source),
      ...(seenRequestIds ? { seenRequestIds } : {}),
    });
  }

  answer(page, answer, requestIds) {
    return this.store.answerKnowledgePageRequests({ pageId: page.id, answer, requestIds });
  }

  /** The rows as stored. Today's product has no rows: its one cell reads as one pending entry. */
  stored() {
    if (this.rows)
      return this.db
        .prepare("SELECT id, page_id, requested_at, answered_by FROM knowledge_page_update_requests ORDER BY id")
        .all()
        .map((row) => ({ ...row }));
    return this.db
      .prepare("SELECT id AS page_id, update_requested_at AS requested_at FROM knowledge_pages ORDER BY id")
      .all()
      .filter((row) => row.requested_at !== null)
      .map((row) => ({ id: row.requested_at, ...row, answered_by: null }));
  }

  pending() {
    return this.stored()
      .filter((row) => row.answered_by === null)
      .map((row) => row.id);
  }

  file() {
    return structuredClone(this.store.exportProjectData({ type: "all" }));
  }

  import(bundle, { strategy = "newer-wins", entry = "bundle" } = {}) {
    if (entry === "bundle") return this.store.importProjectData({ bundle: structuredClone(bundle), strategy });
    const bytes = Buffer.from(JSON.stringify({ bundle, strategy }));
    const spillPath = join(folder("spill"), "import.spill");
    const input = this.product.storage.readProjectDataImportBytes(bytes, { envelope: "request", spillPath });
    try {
      return this.store.importProjectData(input);
    } finally {
      input.dispose();
    }
  }

  /** Takes a file of another machine for the first time: the project lands in a folder of this one. */
  adopt(from) {
    this.import(from.file(), { strategy: "merge" });
    this.root = folder("project");
    this.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(this.root, from.projectId);
    Object.assign(this, { projectId: from.projectId, source: from.source });
    this.track();
    return this;
  }

  /** The same database, closed and copied, opened by `made` (an upgrade when that product is newer). */
  reopenedBy(made) {
    this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const path = join(folder("db"), "work.db");
    copyFileSync(this.path, path);
    return new Machine(made, path, this);
  }

  close() {
    this.store.close();
  }
}

export const onDisk = () => join(folder("db"), "work.db");

/** Files back and forth until neither import writes anything. Returns the rounds it took. */
export function exchange(a, b, options = {}, limit = 6) {
  for (let round = 1; round <= limit; round += 1) {
    const toB = b.import(a.file(), options);
    const toA = a.import(b.file(), options);
    if (!toB.changed && !toA.changed) return round;
  }
  return undefined;
}
