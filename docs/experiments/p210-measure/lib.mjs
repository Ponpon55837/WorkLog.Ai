// Shared by the scripts of this folder. Everything measured is the built product (`pnpm build` first).
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ROOT = resolve(import.meta.dirname, "../../..");
export const TIER_SESSIONS = { XS: 1_000, S: 5_000, M: 20_000, L: 100_000 };
export const CORES = availableParallelism();

const dist = (file) => import(pathToFileURL(join(ROOT, "packages/storage/dist", file)).href);
export const storage = await dist("index.js");
export const projector = await dist("projector/projector.js");
export const readGate = await dist("projector/read-gate.js");
export const sweep = await dist("projector/sweep.js");
export const maintenance = await dist("projector/maintenance.js");
export const { SEARCH } = await dist("projector/search.js");
export const { SESSION_PATHS } = await dist("projector/session-paths.js");
export const sqliteFts = await dist("sqlite-fts.js");
export const transaction = await dist("sqlite-transaction.js");
export const { tokenize } = await dist("search-text.js");

/** A private copy of a prepared database, removed at exit. `MR` holds M after `db:projections rebuild`. */
export function copyOf(work, tier) {
  const directory = mkdtempSync(join(work, "run-"));
  process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "copy.sqlite");
  copyFileSync(join(work, tier, `scale-${tier[0]}${tier === "XS" ? "S" : ""}.sqlite`), path);
  return path;
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
export const quantile = (values, q) => [...values].sort((a, b) => a - b)[Math.floor(q * (values.length - 1))];
export const round = (value, digits = 1) => Number(value.toFixed(digits));

/** Fisher-Yates with a fixed generator, so every run writes in the same order. */
export function shuffled(list, seed = 659) {
  let state = seed;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Segments of the full-text index: those with pages, and the ones its structure record lists per level. */
export function segments(db) {
  return db.prepare("SELECT COUNT(DISTINCT segid) AS n FROM search_fts_idx").get().n;
}
