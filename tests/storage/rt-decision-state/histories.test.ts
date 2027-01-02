// Red team of #747: random histories told to real databases, and judged by what was told (`judge.ts`). More of them:
//   RT_ONE=5000 RT_TWO=1000 RT_THREE=1000 RT_SEED=1 pnpm --filter @work-intelligence/storage test rt-decision-state/histories
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { History, type Pc } from "./judge.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";
import { mulberry32 } from "../../helpers/graph-world.js";
import { idsFrom } from "../../helpers/seeded-ids.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../../helpers/seeded-ids.js")).seededIds(await original()));

const numberOf = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const SEED = numberOf("RT_SEED", 1);
const directory = makeTemporaryDirectory("rt-decision-state-");
const template = join(directory, "template.sqlite");
new WorkIntelligenceStore(template).close();
const opened: WorkIntelligenceStore[] = [];
afterAll(() => {
  vi.useRealTimers();
  for (const store of opened) if (store.databaseHandle.isOpen) store.close();
  rmSync(directory, { recursive: true, force: true });
});

let clock = Date.UTC(2026, 0, 5);
const tick = () => {
  vi.setSystemTime((clock += 1_000));
  return clock;
};

function computers(count: number): WorkIntelligenceStore[] {
  return Array.from({ length: count }, (_, at) => {
    const path = join(directory, `${opened.length}-${at}.sqlite`);
    copyFileSync(template, path);
    const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
    store.databaseHandle.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
    opened.push(store);
    return store;
  });
}

/** One project on every computer; histories share the databases, so a decision that reads another project's shows. */
function projectOn(stores: readonly WorkIntelligenceStore[], seed: number): Pc[] {
  const root = join(directory, `root-${seed}`);
  mkdirSync(root, { recursive: true });
  tick();
  const { id } = stores[0]!.addProject(`Fictional ${seed}`, root);
  stores[0]!.updateProject(id, { status: "tracked" });
  const pcs = stores.map((store) => ({ store, projectId: id, root }));
  const bundle = stores[0]!.exportProjectData({ projectIds: [id] });
  for (const store of stores.slice(1)) {
    const { planDigest } = store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
    store.importProjectData({ bundle, strategy: "newer-wins", expectedPlanDigest: planDigest });
    store.updateProject(id, { status: "tracked" });
  }
  return pcs;
}

const TAKES = ["newer", "newer", "file", "local", "undecided"] as const;

function play(pcs: readonly Pc[], seed: number, reached: Set<string>): number {
  const history = new History(pcs, { seed, tick });
  const draw = (count: number) => history.draw(count);
  const all = pcs.map((_, at) => at);
  const turns = 6 + (seed % 9);
  let old = false;
  try {
    history.save(0);
    history.noteTags(0);
    for (let turn = 0; turn < turns; turn += 1) {
      const at = draw(pcs.length);
      const kind = draw(pcs.length > 1 ? 14 : 10);
      if (kind < 2) history.save(at);
      else if (kind < 6) history.rewrite(at);
      else if (kind < 8) history.byHand(at);
      else if (kind === 8) history.resolve(at);
      else if (kind === 9) history.takeBack(at);
      else {
        const from = all.filter((other) => other !== at)[draw(pcs.length - 1)]!;
        const isOld = draw(6) === 0;
        old ||= isOld;
        history.send(from, at, {
          old: isOld,
          take: TAKES[draw(TAKES.length)]!,
          strategy: draw(4) === 0 ? "merge" : "newer-wins",
        });
      }
      history.noteTags(at);
      history.judge(at, turn % 4 === 3);
    }
    if (pcs.length > 1) {
      // Around in turn, twice: each file then holds what every computer wrote.
      for (const from of [...all, ...all]) {
        const to = (from + 1) % pcs.length;
        history.send(from, to);
        history.judge(to);
      }
      // A file without the column can leave two answers under one version; every other history ends alike.
      if (!old && !history.endsAlike()) throw new Error("The computers do not end alike.");
    }
    for (const at of all) history.judge(at, true);
  } catch (error) {
    throw new Error(`seed ${seed}: ${(error as Error).message}\n${history.told.join("\n")}`, { cause: error });
  }
  for (const state of history.reached) reached.add(state);
  return history.compared;
}

describe.each([
  ["one computer", 1, numberOf("RT_ONE", 60)],
  ["two computers", 2, numberOf("RT_TWO", 16)],
  ["three computers", 3, numberOf("RT_THREE", 8)],
] as const)("histories of %s", (name, count, histories) => {
  it("read as they were told", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const reached = new Set<string>();
    const wrong: string[] = [];
    let compared = 0;
    let stores: WorkIntelligenceStore[] = [];
    for (let at = 0; at < histories; at += 1) {
      idsFrom(mulberry32(SEED + at));
      if (at % 25 === 0) {
        for (const store of stores) store.close();
        stores = computers(count);
      }
      try {
        compared += play(projectOn(stores, SEED + at), SEED + at, reached);
      } catch (error) {
        wrong.push((error as Error).message);
      }
    }
    console.info(`${name}: ${histories} histories from seed ${SEED}, ${compared} states judged, ${wrong.length} wrong`);
    expect(wrong.slice(0, 3)).toEqual([]);
    if (histories >= 50) expect([...reached].sort()).toEqual(["done", "not_needed", "open", "rule", "unknown"]);
  }, 3_600_000);
});
