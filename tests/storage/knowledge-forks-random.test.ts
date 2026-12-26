// Random histories of three computers that replace, archive, restore and decide on their own and import each other's
// files. The truth is a second reading of the definition, written here over the raw rows and the log of decisions.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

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
  branches: string[];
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

beforeAll(() => {
  computers = [0, 1, 2].map(() => {
    const directory = mkdtempSync(join(tmpdir(), "wi-forks-random-"));
    const store = new WorkIntelligenceStore(join(directory, "worklog.db"));
    return { store, directory, root: "", projectId: "", decisions: [] };
  });
});

afterAll(() => {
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

/** What the definition says of `source`: its branches with an active item, those items, and whether to ask. */
function truthAbout(items: Map<string, Item>, decisions: readonly Decision[], source: string) {
  const branches = [...items.values()]
    .filter(({ replaces }) => replaces === source)
    .map(({ id }) => ({
      id,
      rules: family(items, id)
        .filter(({ active }) => active)
        .map((item) => item.id),
    }))
    .filter(({ rules }) => rules.length > 0);
  const decided = decisions.some(
    ({ about, branches: kept }) => about === source && branches.every(({ id }) => kept.includes(id)),
  );
  return { branches, rules: branches.flatMap(({ rules }) => rules).sort(), ask: branches.length > 1 && !decided };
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
  const reminded = attention.items.filter(({ reason }) => reason === "forked");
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
    if (truth.ask) c.decisions.push({ about, branches: truth.branches.map(({ id }) => id) });
  } else {
    expect(result).toMatchObject({ outcome: "rejected", ruleIds: truth.rules });
  }
  expect(history().n - before).toBe(accepted && truth.ask ? 1 : 0);
}

function carry(from: Computer, to: Computer, path: ImportPath, strategy: Strategy = "newer-wins"): void {
  const [here, there] = [itemsOf(to), itemsOf(from)];
  const seen = undecided(here, to.decisions);
  const input = () =>
    importInputThrough(path, from.store.exportProjectData({ type: "project", projectId: from.projectId }), {
      strategy,
      remap: [{ from: from.root, to: to.root }],
    });
  const preview = to.store.previewProjectDataImport(input());
  const result = to.store.importProjectData(input());
  for (const decision of from.decisions) if (!to.decisions.includes(decision)) to.decisions.push(decision);
  const after = itemsOf(to);
  expect([...after.keys()]).toEqual([...new Set([...here.keys(), ...there.keys()])].sort());
  for (const [id, item] of after) {
    const [mine, theirs] = [here.get(id), there.get(id)];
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
}

function step(pick: (below: number) => number, path: ImportPath): void {
  const c = computers[pick(3)]!;
  const items = [...itemsOf(c).values()];
  const item = items[pick(items.length)]!;
  const act = pick(12);
  nextMillisecond();
  if (act < 5) record(c, item.id);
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
  } else carry(c, computers[(computers.indexOf(c) + 1 + pick(2)) % 3]!, path, pick(4) === 0 ? "merge" : "newer-wins");
  for (const each of computers) check(each);
}

describe("the forks of three computers", () => {
  it.each(IMPORT_PATHS)(
    `are what the rows and the decisions say after each of ${STEPS} steps (%s)`,
    { timeout: TIME_LIMIT },
    (path) => {
      for (let history = FIRST; history < LAST; history += 1) {
        const pick = random(history * 2 + IMPORT_PATHS.indexOf(path));
        for (const [index, c] of computers.entries()) {
          const root = join(c.directory, `orchard-${path}-${history}`);
          mkdirSync(root);
          const project = c.store.addProject(`orchard ${history}`, canonicalizeProjectRoot(root));
          c.store.updateProject(project.id, { status: "tracked" });
          Object.assign(c, { root, projectId: project.id, decisions: [] });
          if (index === 0) record(c);
          else carry(computers[0]!, c, path);
        }
        try {
          for (let at = 0; at < STEPS; at += 1) step(pick, path);
          for (let round = 0; round < 2; round += 1) {
            for (const from of computers) for (const to of computers) if (from !== to) carry(from, to, path);
          }
          for (const c of computers) check(c);
          const [first, ...rest] = computers.map((c) => [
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
