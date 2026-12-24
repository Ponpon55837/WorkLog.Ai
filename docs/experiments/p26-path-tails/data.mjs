// Synthetic databases: the product's own generators for W (every window exceeded), S, M and L, and on top of them
// projects whose paths have shapes the generators do not write. Kept in a cache directory between runs.
import { performance } from "node:perf_hooks";
import process from "node:process";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  copier,
  generateScaleDatabase,
  mulberry32,
  templateRow,
} from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { generateWindowDatabase } from "../../../packages/storage/bench/lib/synthetic-window.mjs";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const repositoryRoot = resolve(import.meta.dirname, "..", "..", "..");
export const CACHE = process.env.P26_TAILS_CACHE ?? join(tmpdir(), "p26-path-tails");
export const random = mulberry32;

const SEGMENTS = [
  ..."ab0",
  "src",
  "lib",
  "index.ts",
  "a.ts",
  "area-1",
  "area-10",
  "100%",
  "a_b",
  "axb",
  "a b",
  "a.b",
  "a-b",
  "[id]",
  "路徑",
  "e\u0301",
  "\u00e9",
  "i\u0307",
  "\u{1f600}",
  "",
];

/** Few segment names, so paths collide, repeat a directory and end alike. */
export function randomPath(next, longest = 7) {
  const length = 1 + Math.floor(next() * longest);
  const segments = Array.from({ length }, () => SEGMENTS[Math.floor(next() ** 1.5 * SEGMENTS.length)]);
  return segments.join("/");
}

export const deepPath = (segments, leaf = "leaf.ts") => [...Array(segments - 1).fill("d"), leaf].join("/");
export const longPath = (bytes, leaf = "leaf.ts") => `long/${"x".repeat(bytes - leaf.length - 6)}/${leaf}`;

/** Adds the shaped projects: two tracked, one tracked with paths past both limits, one paused with a path past them. */
function addShapes(store, directory, sessions) {
  const next = random(659);
  const db = store.db;
  const add = (name, status, paths) => {
    const root = join(directory, name);
    mkdirSync(root, { recursive: true });
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    const { session } = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `${name}-template`,
      title: "Shape template",
      summary: "Synthetic.",
      completedAt: "2026-02-01T00:00:00.000Z",
      changedFiles: ["template.ts"],
      verification: { status: "passed" },
    });
    const { knowledge } = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `${name}-template`,
      kind: "gotcha",
      title: "Shape knowledge",
      body: "Synthetic.",
      references: ["template.ts"],
    });
    const addSession = copier(db, "sessions", templateRow(db, "SELECT * FROM sessions WHERE id = ?", session.id));
    const addKnowledge = copier(db, "knowledge", templateRow(db, "SELECT * FROM knowledge WHERE id = ?", knowledge.id));
    paths.forEach((files, index) => {
      // Two of three share a day with another, so equal scores and dates are common.
      const at = new Date(Date.UTC(2026, 2, 1 + (Math.floor(index / 3) % 200))).toISOString();
      const key = `${name}-${String(Math.floor(next() * 1e9)).padStart(9, "0")}-${index}`;
      addSession({
        id: `s-${key}`,
        idempotency_key: key,
        title: `Shape ${index} graph renderer`,
        completed_at: at,
        created_at: at,
        updated_at: at,
        content_updated_at: at,
        changed_files_json: JSON.stringify(files),
        changed_files_provenance_json: "[]",
      });
      if (index % 4 === 0) {
        addKnowledge({
          id: `k-${key}`,
          idempotency_key: key,
          title: `Shape rule ${index} export format`,
          kind: index % 8 === 0 ? "gotcha" : "decision",
          status: index % 20 === 0 ? "archived" : "active",
          created_at: at,
          updated_at: at,
          references_json: JSON.stringify(files.filter((file) => !/[\s(),@]/u.test(file)).slice(0, 5)),
        });
      }
    });
    if (status !== "tracked") store.updateProject(id, { status });
  };
  const files = () => Array.from({ length: 1 + Math.floor(next() * 30) }, () => randomPath(next));
  add("shapes-a", "tracked", Array.from({ length: sessions }, files));
  add("shapes-b", "tracked", Array.from({ length: Math.ceil(sessions / 3) }, files));
  add("shapes-past", "tracked", [
    [deepPath(64), deepPath(65), longPath(4096), longPath(4097), deepPath(2048), "a/leaf.ts"],
    ["src/index.ts", "a/b"],
  ]);
  add("shapes-paused", "paused", [[longPath(5000), "src/index.ts"]]);
  store.syncSearchIndex();
}

/** @returns {Promise<string>} the database file, built once. */
export async function database(tier, log = () => {}) {
  const directory = join(CACHE, tier);
  const file = join(directory, "data.sqlite");
  if (existsSync(file)) return file;
  // Several scripts may want the same file at once: each builds its own, and the first to finish places it.
  const building = join(CACHE, `${tier}-building-${process.pid}`);
  mkdirSync(building, { recursive: true });
  const started = performance.now();
  const made =
    tier === "W"
      ? await generateWindowDatabase({ directory: building, repositoryRoot })
      : await generateScaleDatabase({ tier, directory: building, repositoryRoot });
  const store = made.store ?? new WorkIntelligenceStore(made.databasePath);
  addShapes(store, building, tier === "W" ? 400 : 1_000);
  store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.db.prepare("VACUUM INTO ?").run(join(building, "data.sqlite"));
  store.close();
  if (!existsSync(file)) renameSync(building, directory);
  else rmSync(building, { recursive: true, force: true });
  log(`${tier} built in ${((performance.now() - started) / 1000).toFixed(1)} s`);
  return file;
}
