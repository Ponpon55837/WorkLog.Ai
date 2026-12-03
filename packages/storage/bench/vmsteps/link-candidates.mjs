// VM steps of the Session-link candidate statement (review MF1-b, plan A2.3), at two sizes of ineligible links.
// node:sqlite exposes no statement counters, so Python's standard sqlite3 module counts the steps through its progress
// handler. This script builds two synthetic databases (10 and 3,000 links to Sessions of a paused project ahead of one
// live link), writes the production statement text and the cases to a manifest, and runs link-candidates.py on it.
// Usage (after building core and storage): node packages/storage/bench/vmsteps/link-candidates.mjs
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import process from "node:process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copier, templateRow } from "../lib/synthetic-scale.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, "..", "..", "dist");
const { WorkIntelligenceStore } = await import(pathToFileURL(join(dist, "index.js")).href);
const { LINK_READS, linkReadParameters } = await import(pathToFileURL(join(dist, "query", "link-candidates.js")).href);

/** Rows a page of `limit` 5 pulls: five decided and one read to tell the end. */
const PULLED = 6;

function build(directory, paused) {
  const root = join(directory, `workspace-${paused}`);
  mkdirSync(root, { recursive: true });
  const pausedRoot = join(directory, `paused-${paused}`);
  mkdirSync(pausedRoot, { recursive: true });
  const path = join(directory, `links-${paused}.sqlite`);
  const store = new WorkIntelligenceStore(path);
  const owner = store.addProject("Links", root);
  store.updateProject(owner.id, { status: "tracked" });
  const other = store.addProject("Paused", pausedRoot);
  store.updateProject(other.id, { status: "tracked" });
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "hub",
    title: "hub",
    summary: "Synthetic hub.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  const hub = result.session.id;
  const db = store.db;
  const addSession = copier(db, "sessions", templateRow(db, "SELECT * FROM sessions WHERE id = ?", hub));
  const addLink = copier(db, "session_links", {
    id: "",
    session_id: hub,
    related_session_id: "",
    relation: "related",
    source: "web",
    created_at: "2026-01-02T00:00:00.000Z",
  });
  db.exec("BEGIN");
  for (let index = 0; index <= paused; index += 1) {
    const id = `o-${String(index).padStart(5, "0")}`;
    addSession({ id, idempotency_key: id, project_id: index < paused ? other.id : owner.id });
    addLink({ id: `l-${index}`, related_session_id: id });
  }
  db.exec("COMMIT");
  store.updateProject(other.id, { status: "paused" });
  store.close();
  return { path, hub, paused };
}

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-vmsteps-"));
try {
  const manifest = join(directory, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      // The links page (four ranges) and the related read (two): the paused links are related links.
      reads: ["all", "related"].map((name) => ({
        name,
        sql: LINK_READS[name],
        ranges: linkReadParameters(name, "", 0).length / 2,
      })),
      pulled: PULLED,
      cases: [build(directory, 10), build(directory, 3_000)],
    }),
  );
  const run = spawnSync("python3", [join(here, "link-candidates.py"), manifest], { stdio: "inherit" });
  process.exitCode = run.status ?? 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
