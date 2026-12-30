import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkRow } from "../../packages/storage/src/session-link-merge.js";
import { everyProject } from "../helpers/every-project.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";
import {
  RULES,
  runStep,
  WRITES,
  type Machine,
  type ModelLink,
  type PairState,
  type Step,
  type World,
} from "../helpers/session-link-model.js";
import { importChoosing } from "../helpers/import-choices.js";

/** 20 seeds of 100 pairs: 2,000 histories. */
const SEEDS = Array.from({ length: 20 }, (_, index) => index + 1);
const PAIRS = 100;
const ROUNDS = 8;
const START = Date.UTC(2030, 0, 1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Park-Miller, so that a seed names its histories. */
function randomOf(seed: number) {
  let state = seed * 7919;
  const next = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  return {
    chance: (share: number) => next() < share,
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
  };
}

interface Pair {
  /** The smaller ID first, as the model orders the two directions. */
  readonly P: Work;
  readonly S: Work;
  /** An import of the chosen project alone takes its links: at least one Session is of that project, the other here. */
  readonly reached: boolean;
}

interface Work {
  readonly id: string;
  readonly key: string;
  readonly root: string;
}

function save(
  f: Fixture,
  { key, root }: Omit<Work, "id">,
  named: { parentSessionId?: string; relatedSessionIds?: string[] } = {},
) {
  const result = f.store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: key,
    summary: "Started.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [`src/${key}.ts`],
    verification: { status: "in_progress" },
    ...named,
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a saved Session, got ${result.outcome}.`);
  return result.session.id;
}

function twoComputers() {
  const machines = [fixture({ onDisk: true }), fixture({ onDisk: true })] as const;
  const projects = ["chosen", "other"].map((name) => machines[0].project(name)) as [
    { id: string; root: string },
    { id: string; root: string },
  ];
  const pairs = Array.from({ length: PAIRS }, (_, index): Pair => {
    // In turn: both in the chosen project, one in each, both in the other.
    const roots = [projects[index % 3 === 2 ? 1 : 0].root, projects[index % 3 === 0 ? 0 : 1].root];
    const [one, two] = roots.map((root, side): Work => {
      const key = `pair-${index}-${side}`;
      return { key, root, id: save(machines[0], { key, root }) };
    }) as [Work, Work];
    const [P, S] = one.id < two.id ? [one, two] : [two, one];
    return { P, S, reached: index % 3 !== 2 };
  });
  return { machines, projects, pairs };
}

type Computers = ReturnType<typeof twoComputers>;

function transfer(
  { machines, projects }: Computers,
  on: Machine,
  partial: boolean,
  path: (typeof IMPORT_PATHS)[number],
) {
  const source = machines[on === 0 ? 1 : 0].store;
  const bundle = source.exportProjectData(everyProject(source));
  const { store } = machines[on];
  if (partial) importChoosing(store, { bundle, strategy: "newer-wins", projectId: projects[0].id });
  else importThrough(path, store, bundle, { strategy: "newer-wins" });
}

/** One local step through the entry a person, an Agent or a finalize uses. */
function act(f: Fixture, { P, S }: Pair, step: Exclude<Step, { kind: "import" }>): void {
  if (step.kind === "delete") {
    f.store.setSessionVoid({ sessionId: P.id, voided: true, reason: "Fictional." });
    expect(f.store.deleteSession(P.id).outcome).toBe("session_deleted");
    return;
  }
  const [from, to] = step.kind === "remove" || step.direction === "PS" ? [P, S] : [S, P];
  if (step.kind === "finalize") {
    // The computer that took the record from a file has it under its address.
    const at = { ...from, key: f.store.getSessionById(from.id)!.idempotencyKey };
    save(f, at, step.relation === "continues" ? { parentSessionId: to.id } : { relatedSessionIds: [to.id] });
    return;
  }
  const link = { sessionId: from.id, relatedSessionId: to.id };
  const result =
    step.kind === "remove"
      ? f.store.linkSessions({ ...link, linked: false }, "web")
      : f.store.linkSessions({ ...link, relation: step.relation, linked: true }, step.source);
  expect(result.outcome).toBe("session_link_updated");
}

/** The stored links as the model writes them, by pair; without who asked, which decides nothing. */
function storedLinks(db: DatabaseSync, pairs: readonly Pair[], authors: readonly string[]) {
  const rows = db.prepare("SELECT * FROM session_links ORDER BY id").all() as Array<LinkRow & { vv: string }>;
  const indexOf = new Map(pairs.flatMap(({ P, S }, index) => [[P.id, index] as const, [S.id, index] as const]));
  const found = pairs.map((): Array<Omit<ModelLink, "source">> => []);
  for (const row of rows) {
    const index = indexOf.get(row.session_id)!;
    found[index]!.push({
      direction: row.session_id === pairs[index]!.P.id ? "PS" : "SP",
      relation: row.relation,
      decided: row.changed_at !== null,
      removed: row.removed_at !== null,
      at: Date.parse(row.changed_at ?? row.created_at) - START,
      counts: authors.map((author) => (JSON.parse(row.vv) as Record<string, number>)[author] ?? 0) as [number, number],
    });
  }
  return found;
}

function expected(state: PairState) {
  if (state === "gone") return [];
  return state.map(({ source: _source, ...link }) => link);
}

describe("the links of two computers against the model", () => {
  it.each(SEEDS)("are the model's after every step of 100 random histories (seed %i)", (seed) => {
    const random = randomOf(seed);
    const path = random.pick(IMPORT_PATHS);
    const skew = random.pick([0, -25, 25, -20, 20]);
    const computers = twoComputers();
    const { machines, pairs } = computers;
    for (const root of new Set(pairs.flatMap(({ P, S }) => [P.root, S.root]))) mkdirSync(root, { recursive: true });
    transfer(computers, 1, false, path);
    for (const project of computers.projects) machines[1].store.updateProject(project.id, { status: "tracked" });
    const authors = machines.map(
      ({ db }) => (db.prepare("SELECT author FROM change_revisions").get() as { author: string }).author,
    );
    const worlds = pairs.map((): World => [[], []]);
    const run = (index: number, step: Step, now: number) => {
      worlds[index] = runStep(RULES["in force"], worlds[index]!, step, now);
    };

    for (let round = 1; round <= ROUNDS; round += 1) {
      const on = random.pick([0, 1] as const);
      const now = round * 10 + (on === 1 ? skew : 0);
      vi.setSystemTime(START + now);
      if (random.chance(0.3)) {
        const partial = random.chance(0.3);
        transfer(computers, on, partial, path);
        pairs.forEach(({ reached }, index) => run(index, { kind: "import", on, partial: partial && !reached }, now));
      } else {
        for (const [index, pair] of pairs.entries()) {
          if (worlds[index]![on] === "gone") continue;
          const step: Step = random.chance(0.01) ? { kind: "delete", on } : { ...random.pick(WRITES), on };
          act(machines[on], pair, step);
          run(index, step, now);
        }
      }
      for (const machine of [0, 1] as const) {
        const told = `round ${round} on ${on}, seed ${seed}, computer ${machine}`;
        expect(storedLinks(machines[machine].db, pairs, authors), told).toEqual(
          worlds.map((world) => expected(world[machine])),
        );
      }
    }
  });
});
