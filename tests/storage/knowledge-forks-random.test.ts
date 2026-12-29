// Random histories of two and of three computers that replace, archive, restore and decide on their own and import each
// other's files. The truth is a second reading of the definition, written here over the raw rows and the log of decisions.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { shownReminders } from "../helpers/attention-pages.js";

/** `FORK_HISTORIES=from-to` runs others than these. */
const [FIRST, LAST] = (process.env.FORK_HISTORIES ?? "0-4").split("-").map(Number) as [number, number];
/** The suite's own limit for the usual four; more histories get more time. */
const TIME_LIMIT = Math.max(30_000, (LAST - FIRST) * 6_000);
const STEPS = 14;

interface Item {
  id: string;
  replaces: string | null;
  active: boolean;
  changedAt: string;
}

interface Decision {
  about: string;
  /** The branches and rules shown. */
  kept: string[];
}

interface Computer {
  store: WorkIntelligenceStore;
  directory: string;
  root: string;
  projectId: string;
  decisions: Decision[];
}

type Strategy = "merge" | "newer-wins";

let computers: Computer[] = [];
let sequence = 0;
/** How many imports left a group alone, so that the histories are seen to reach it. */
let heldImports = 0;

beforeAll(() => {
  computers = [0, 1, 2].map(() => {
    const directory = mkdtempSync(join(tmpdir(), "wi-forks-random-"));
    const store = new WorkIntelligenceStore(join(directory, "worklog.db"));
    return { store, directory, root: "", projectId: "", decisions: [] };
  });
}, 60_000);

afterAll(() => {
  if (process.env.FORK_HISTORIES) process.stderr.write(`Imports that held a group: ${heldImports}\n`);
  for (const { store, directory } of computers) {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

function random(seed: number): (below: number) => number {
  let state = seed + 1;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d);
    state = Math.imul(state ^ (state >>> 12), 0x297a2d39) ^ 0x9e3779b9;
    return ((state ^ (state >>> 15)) >>> 0) % below;
  };
}

/** Two changes in one millisecond have no order an import could follow. */
function nextMillisecond(): void {
  const now = Date.now();
  while (Date.now() === now);
}

function itemsOf(c: Computer): Map<string, Item> {
  const rows = c.store.databaseHandle
    .prepare("SELECT id, supersedes_id, status, updated_at FROM knowledge WHERE project_id = ? ORDER BY id")
    .all(c.projectId) as Array<{ id: string; supersedes_id: string | null; status: string; updated_at: string }>;
  return new Map(
    rows.map((row) => [
      row.id,
      { id: row.id, replaces: row.supersedes_id, active: row.status === "active", changedAt: row.updated_at },
    ]),
  );
}

/** `id` and everything that replaced it, however far. */
function family(items: Map<string, Item>, id: string): Item[] {
  const found = [items.get(id)!];
  for (const item of found) found.push(...[...items.values()].filter(({ replaces }) => replaces === item.id));
  return found;
}

/** The item `id` replaced, and what that one replaced, back to the first; `id` itself first. */
function chain(items: Map<string, Item>, id: string): string[] {
  const found = [id];
  for (let at = items.get(id)!.replaces; at; at = items.get(at)!.replaces) found.push(at);
  return found;
}

/** What the definition says of `source`: its branches with an active item, those items, and whether to ask. */
function truthAbout(items: Map<string, Item>, decisions: readonly Decision[], source: string) {
  const branches = [...items.values()]
    .filter(({ replaces }) => replaces === source)
    .map(({ id }) => ({
      id,
      all: family(items, id).map((item) => item.id),
      rules: family(items, id)
        .filter(({ active }) => active)
        .map((item) => item.id),
    }))
    .filter(({ rules }) => rules.length > 0);
  const decided = decisions.some(
    ({ about, kept }) =>
      chain(items, source).includes(about) && branches.every(({ all }) => all.some((id) => kept.includes(id))),
  );
  return { branches, rules: branches.flatMap(({ rules }) => rules).sort(), ask: branches.length > 1 && !decided };
}

/**
 * The items an import of `there` into `here` leaves alone: those joined by replacements to one where a decision only one
 * side has is overruled, or where both sides keep a replacement and the rows after the import keep none.
 */
function heldBy(
  here: Map<string, Item>,
  there: Map<string, Item>,
  mine: readonly Decision[],
  theirs: readonly Decision[],
  strategy: Strategy,
): Set<string> {
  const union = new Map([...there, ...here]);
  const chosen = new Map(
    [...union.keys()].map((id) => {
      const [local, file] = [here.get(id), there.get(id)];
      const newer = local && (strategy === "merge" || !file || file.changedAt <= local.changedAt) ? local : file!;
      return [id, newer] as const;
    }),
  );
  const alive = (rows: Map<string, Item>, ids: string[]) => ids.some((id) => rows.get(id)?.active);
  const merged = new Map(
    [...chosen].map(([id, item]) => {
      const later = family(union, id)
        .slice(1)
        .map((each) => each.id);
      return [id, { ...item, active: item.active && !alive(chosen, later) }] as const;
    }),
  );
  const opposed = new Set<string>();
  const first = (id: string) => chain(union, id).at(-1)!;
  for (const id of union.keys()) {
    const all = family(union, id).map((item) => item.id);
    const below = all.slice(1);
    if (alive(here, below) && alive(there, below) && !alive(merged, below)) opposed.add(first(id));
    for (const [decisions, others, rows] of [
      [mine, theirs, here],
      [theirs, mine, there],
    ] as const) {
      const only = decisions.filter((decision) => !others.includes(decision));
      if (only.some(({ kept }) => kept.includes(id)) && alive(rows, all) && !alive(merged, all)) opposed.add(first(id));
    }
  }
  return new Set([...union.keys()].filter((id) => opposed.has(first(id))));
}

/** Everything stored of some items: until a person answers, an import leaves all of it as it is. */
function storedOf(c: Computer, ids: ReadonlySet<string>): unknown[] {
  const list = JSON.stringify([...ids]);
  return ["knowledge WHERE id", "knowledge_audit WHERE knowledge_id", "knowledge_feedback WHERE knowledge_id"].map(
    (from) =>
      c.store.databaseHandle.prepare(`SELECT * FROM ${from} IN (SELECT value FROM json_each(?)) ORDER BY id`).all(list),
  );
}

const undecided = (items: Map<string, Item>, decisions: readonly Decision[]) =>
  new Map(
    [...items.keys()].flatMap((id) => {
      const truth = truthAbout(items, decisions, id);
      return truth.ask ? [[id, truth] as const] : [];
    }),
  );

/** The other rules each active item has to name: those on the other branches of every open fork above it. */
function othersOf(items: Map<string, Item>, forks: ReturnType<typeof undecided>, id: string): string[] {
  const others = new Set<string>();
  for (const { branches } of forks.values()) {
    if (!branches.some(({ rules }) => rules.includes(id))) continue;
    for (const { rules } of branches) if (!rules.includes(id)) for (const rule of rules) others.add(rule);
  }
  return items.get(id)!.active ? [...others].sort() : [];
}

function check(c: Computer): void {
  const items = itemsOf(c);
  const forks = undecided(items, c.decisions);
  const attention = c.store.getAttention({ kind: "knowledge", projectId: c.projectId });
  if (attention.outcome !== "attention") throw new Error(attention.outcome);
  const reminded = shownReminders(attention.items).filter(({ reason }) => reason === "forked");
  expect(reminded.map(({ sourceId, count }) => [sourceId, count]).sort()).toEqual(
    [...forks].map(([id, { rules }]) => [id, rules.length]).sort(),
  );
  for (const { sourceId, target } of reminded) {
    const { rules } = forks.get(sourceId)!;
    expect(target.knowledgeIds).toHaveLength(Math.min(3, rules.length));
    expect(rules).toEqual(expect.arrayContaining(target.knowledgeIds!));
  }
  const listed = c.store.searchKnowledge({ projectRoot: c.root, limit: 100 });
  if (listed.outcome !== "knowledge") throw new Error(listed.outcome);
  expect(listed.items).toHaveLength([...items.values()].filter(({ active }) => active).length);
  for (const { id, forkedWith } of listed.items) {
    const others = othersOf(items, forks, id);
    expect([id, forkedWith?.total ?? 0]).toEqual([id, others.length]);
    expect(forkedWith?.ids ?? []).toHaveLength(Math.min(3, others.length));
    expect(others).toEqual(expect.arrayContaining(forkedWith?.ids ?? []));
  }
}

function record(c: Computer, replaces?: string): void {
  sequence += 1;
  const result = c.store.recordKnowledge({
    projectRoot: c.root,
    idempotencyKey: `rule-${sequence}`,
    kind: "decision",
    title: `Rule ${sequence}`,
    body: `Rule ${sequence}: prune in winter`,
    ...(replaces ? { supersedesId: replaces } : {}),
  });
  expect(result.outcome).toBe("knowledge_recorded");
}

/** Decides with the right list, or with one that lacks a rule, holds a stranger or is about to be out of date. */
function decide(c: Computer, about: string, pick: (below: number) => number): void {
  const truth = truthAbout(itemsOf(c), c.decisions, about);
  const wrong = [truth.rules.slice(1), [...truth.rules, "no-such-rule"], truth.branches.map(({ id }) => id)];
  const sent = pick(3) === 0 ? wrong[pick(3)]! : [...truth.rules].reverse();
  const accepted = truth.branches.length > 1 && JSON.stringify([...sent].sort()) === JSON.stringify(truth.rules);
  const history = () =>
    c.store.databaseHandle.prepare("SELECT COUNT(*) AS n FROM knowledge_audit").get() as { n: number };
  const before = history().n;
  const result = c.store.keepKnowledgeFork({ projectRoot: c.root, knowledgeId: about, ruleIds: sent });
  if (accepted) {
    expect(result).toMatchObject({ outcome: "knowledge_fork_kept", duplicate: !truth.ask });
    if (truth.ask) c.decisions.push({ about, kept: [...truth.branches.map(({ id }) => id), ...truth.rules] });
  } else {
    expect(result).toMatchObject({ outcome: "rejected", ruleIds: truth.rules });
  }
  expect(history().n - before).toBe(accepted && truth.ask ? 1 : 0);
}

/** Imports `from`'s file and returns the items the definition says it leaves alone. */
function carry(from: Computer, to: Computer, path: ImportPath, strategy: Strategy = "newer-wins"): Set<string> {
  const [here, there] = [itemsOf(to), itemsOf(from)];
  const seen = undecided(here, to.decisions);
  const held = heldBy(here, there, to.decisions, from.decisions, strategy);
  if (held.size > 0) heldImports += 1;
  const untouched = storedOf(to, held);
  const input = () =>
    importInputThrough(path, from.store.exportProjectData({ projectIds: [from.projectId] }), {
      strategy,
      remap: [{ from: from.root, to: to.root }],
    });
  const preview = to.store.previewProjectDataImport(input());
  const result = to.store.importProjectData(input());
  expect(storedOf(to, held)).toEqual(untouched);
  const listed = result.conflictDetails
    .filter(({ table, reason }) => table === "knowledge" && reason.startsWith("兩台電腦"))
    .map(({ id }) => id);
  expect(listed.sort()).toEqual([...there.keys()].filter((id) => held.has(id)).sort());
  for (const decision of from.decisions) {
    if (!held.has(decision.about) && !to.decisions.includes(decision)) to.decisions.push(decision);
  }
  const after = itemsOf(to);
  expect([...after.keys()]).toEqual(
    [...new Set([...here.keys(), ...[...there.keys()].filter((id) => !held.has(id))])].sort(),
  );
  for (const [id, item] of after) {
    const [mine, theirs] = [here.get(id), there.get(id)];
    if (held.has(id)) {
      expect(item).toEqual(mine);
      continue;
    }
    const newer = mine && (strategy === "merge" || !theirs || theirs.changedAt <= mine.changedAt) ? mine : theirs!;
    // The only thing an import adds to the newer copy: an item that an active one came to replace is archived.
    const replaced = family(after, id)
      .slice(1)
      .some(({ active }) => active);
    expect([id, item.active]).toEqual([id, newer.active && !(replaced && !item.active)]);
  }
  const added = [...undecided(after, to.decisions)].filter(
    ([id, { rules }]) => !rules.every((rule) => seen.get(id)?.rules.includes(rule)),
  );
  expect([preview.knowledgeForks ?? 0, result.knowledgeForks ?? 0]).toEqual([added.length, added.length]);
  return held;
}

/** What a user does about a held group: archives or restores here until it says what the other computer says. */
function answer(from: Computer, to: Computer, held: ReadonlySet<string>): void {
  const there = itemsOf(from);
  for (const status of ["archived", "active"] as const) {
    for (const [id, item] of itemsOf(to)) {
      const other = there.get(id);
      if (!held.has(id) || !other || other.active === item.active || other.active !== (status === "active")) continue;
      nextMillisecond();
      // A restore that is refused has an active replacement, which keeps the group all the same.
      to.store.updateKnowledge({ projectRoot: to.root, knowledgeId: id, status });
    }
  }
}

/** Every computer imports every other's file, answering what is held, until a whole round holds nothing. */
function exchange(all: readonly Computer[], path: ImportPath): void {
  for (let round = 0; round < 8; round += 1) {
    let answered = false;
    for (const from of all) {
      for (const to of all) {
        if (from === to) continue;
        const held = carry(from, to, path);
        if (held.size === 0) continue;
        answered = true;
        answer(from, to, held);
        expect([...carry(from, to, path)]).toEqual([]);
      }
    }
    if (!answered) return;
  }
  throw new Error("Groups stayed held after eight rounds of answers");
}

function step(all: readonly Computer[], pick: (below: number) => number, path: ImportPath): void {
  const c = all[pick(all.length)]!;
  const items = [...itemsOf(c).values()];
  const item = items[pick(items.length)]!;
  const act = pick(12);
  nextMillisecond();
  if (act < 4) record(c, item.id);
  else if (act < 7) {
    const status = item.active ? "archived" : "active";
    const result = c.store.updateKnowledge({ projectRoot: c.root, knowledgeId: item.id, status });
    const replaced = family(itemsOf(c), item.id)
      .slice(1)
      .some(({ active }) => active);
    expect(result.outcome).toBe(status === "active" && replaced ? "rejected" : "knowledge_updated");
  } else if (act < 9) {
    const replaced = items.filter(({ id }) => truthAbout(itemsOf(c), [], id).ask);
    if (replaced.length > 0) decide(c, replaced[pick(replaced.length)]!.id, pick);
  } else {
    const to = all[(all.indexOf(c) + 1 + pick(all.length - 1)) % all.length]!;
    carry(c, to, path, pick(4) === 0 ? "merge" : "newer-wins");
  }
  for (const each of all) check(each);
}

describe.each([2, 3])("the forks of %i computers", (count) => {
  it.each(IMPORT_PATHS)(
    `are what the rows and the decisions say after each of ${STEPS} steps (%s)`,
    { timeout: TIME_LIMIT },
    (path) => {
      const all = computers.slice(0, count);
      for (let history = FIRST; history < LAST; history += 1) {
        const pick = random(history * 4 + (count - 2) * 2 + IMPORT_PATHS.indexOf(path));
        for (const [index, c] of all.entries()) {
          const root = join(c.directory, `orchard-${count}-${path}-${history}`);
          mkdirSync(root);
          const project = c.store.addProject(`orchard ${count} ${history}`, canonicalizeProjectRoot(root));
          c.store.updateProject(project.id, { status: "tracked" });
          Object.assign(c, { root, projectId: project.id, decisions: [] });
          // Every history starts from a fork all the computers know, so that they soon have decisions to disagree on.
          if (index > 0) carry(all[0]!, c, path);
          else {
            record(c);
            const [rule] = itemsOf(c).keys();
            record(c, rule);
            record(c, rule);
          }
        }
        try {
          for (let at = 0; at < STEPS; at += 1) step(all, pick, path);
          exchange(all, path);
          exchange(all, path);
          for (const c of all) check(c);
          const [first, ...rest] = all.map((c) => [
            [...itemsOf(c).values()].map(({ id, active }) => [id, active]),
            [...undecided(itemsOf(c), c.decisions).keys()],
          ]);
          for (const other of rest) expect(other).toEqual(first);
        } catch (error) {
          throw new Error(`History ${history}`, { cause: error });
        }
      }
    },
  );
});
