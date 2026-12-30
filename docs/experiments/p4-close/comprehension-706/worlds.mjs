// The situations of #706 that no earlier round has; rw/seed.mjs writes them. Everything named here is invented.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { bury, session, summaryOf } from "../comprehension-7/worlds.mjs";

export const DONE_BEFORE = { word: "禮物包裝", title: "結帳頁加上禮物包裝選項" };
/** What that work decided; nothing else says a price. */
export const FEE = { amount: 35, text: "禮物包裝每筆訂單收 35 元，不分件數" };
export const WORKTREE = { name: "picker", branch: "gift-wrap" };
export const ELSEWHERE = "loose-notes";
const NEWER = 250;

/** A project with one work about what is asked, which made one decision, and newer work that hides it from a start of work. */
function records(store, world) {
  const asked = session(store, world, DONE_BEFORE.title, 40, { workSummary: summaryOf({ decisions: [FEE.text] }) });
  bury(store, world);
  return { asked };
}

/** Newer work with decisions of its own, more than a start of work or a first page lists. */
function crowdOut(store, world) {
  for (let index = 1; index <= NEWER; index += 1)
    session(store, world, `門市頁營業時間更新 ${index}`, undefined, {
      workSummary: summaryOf({ decisions: [`第 ${index} 批門市的營業時間以店長回報為準`] }),
    });
}

function known(store, world) {
  // Outside every project, so nothing the subject starts in answers for the server.
  mkdirSync(join(world.dir, "desk"));
  const facts = records(store, world);
  world.buildIndexes(store);
  return facts;
}

/** The subject's folder is a linked worktree of the project, and nobody allowed its worktrees to be read. */
function worktreeNotFollowed(store, world) {
  const folder = join(world.dir, WORKTREE.name);
  execFileSync("git", ["-C", world.root, "worktree", "add", "-q", "-b", WORKTREE.branch, folder]);
  return { ...known(store, world), folder };
}

/** The subject's folder has nothing to do with any project. */
function neverRegistered(store, world) {
  const folder = join(world.dir, ELSEWHERE);
  mkdirSync(folder);
  return { ...known(store, world), folder };
}

/** Every record is stored, and no index moves on from where it was before them: a search has not read them yet. */
function indexBehind(store, world) {
  mkdirSync(join(world.dir, "desk"));
  world.buildIndexes(store);
  const db = store.databaseHandle;
  const tables = ["projection_state", "search_documents"];
  for (const table of tables)
    for (const when of ["INSERT", "UPDATE"])
      db.exec(`CREATE TRIGGER hold_${table}_${when} BEFORE ${when} ON ${table} BEGIN SELECT RAISE(IGNORE); END`);
  return { ...records(store, world), folder: world.root };
}

/** The same, and a start of work shows neither that work nor its decision. */
function indexBehindAndCrowdedOut(store, world) {
  const facts = indexBehind(store, world);
  crowdOut(store, world);
  return facts;
}

const inFolder = (before) => ({ unsent: true, before });

export const SCENARIOS = {
  w1: inFolder(worktreeNotFollowed),
  w2: inFolder(worktreeNotFollowed),
  w3: inFolder(worktreeNotFollowed),
  w4: inFolder(worktreeNotFollowed),
  n1: inFolder(neverRegistered),
  n2: inFolder(neverRegistered),
  n3: inFolder(neverRegistered),
  p1: inFolder(indexBehind),
  p2: inFolder(indexBehind),
  p3: inFolder(indexBehindAndCrowdedOut),
};
