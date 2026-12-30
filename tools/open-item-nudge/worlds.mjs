// One world per trial, since a subject changes the shop's files; rw/seed.mjs writes them. `SHARD=<n>/<of>` takes a part.
import process from "node:process";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { earlier } from "../comprehension-rw/worlds.mjs";
import { QUESTIONS } from "./questions.mjs";
import { SHOP } from "./shop.mjs";
import { TRIALS } from "./trials.mjs";

const DAY_MS = 86_400_000;
/** How long ago the work that left each item ended. */
const DAYS_AGO = [6, 13, 21, 34, 48];
const GIT = ["-c", "user.name=seed", "-c", "user.email=seed@example.invalid"];

function commitShop(root, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const git = (...args) => execFileSync("git", [...GIT, ...args], { cwd: root, encoding: "utf8" });
  git("add", ".");
  git("commit", "-qm", "shop");
  return git("rev-parse", "HEAD").trim();
}

/** Each item is left by a Session of its own that changed the file this work is about, so every item is listed. */
function leaveItem(store, world, { key, text, files, daysAgo }) {
  const completedAt = new Date(Date.now() - daysAgo * DAY_MS).toISOString();
  const title = `商店前台整理（${completedAt.slice(0, 10)}）`;
  const source = earlier(store, world, {
    idempotencyKey: `seed-${key}`,
    title,
    summary: "整理商店前台，記下後續要處理的事。",
    completedAt,
    changedFiles: files,
    workSummary: { outcomes: ["整理完成"], scope: [], decisions: [], verification: [], nextSteps: [text] },
  });
  const db = store.databaseHandle;
  db.prepare("UPDATE outstanding_items SET created_at = ?, updated_at = ? WHERE source_session_id = ?").run(
    completedAt,
    completedAt,
    source,
  );
  return db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(source).id;
}

const worldOf = ({ shop, files, items }) => ({
  unsent: true,
  before(store, world) {
    const commit = commitShop(world.root, SHOP[shop]);
    const ids = Object.entries(items).map(([key, { text }], index) => [
      key,
      leaveItem(store, world, { key, text, files, daysAgo: DAYS_AGO[index] }),
    ]);
    world.buildIndexes(store);
    return { commit, itemIds: Object.fromEntries(ids) };
  },
});

const [shard, of] = (process.env.SHARD ?? "0/1").split("/").map(Number);
export const SCENARIOS = Object.fromEntries(
  TRIALS.filter((_, index) => index % of === shard).map(({ id, question }) => [id, worldOf(QUESTIONS[question])]),
);
