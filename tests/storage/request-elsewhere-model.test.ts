// Every history of up to six steps of one request on the computer it was made on, another one and an empty one.
import { describe, expect, it } from "vitest";
import {
  cancelled,
  concluded,
  openRequest,
  requestModel,
  respelled,
  type BrokenRule,
  type ModelRequest,
} from "../helpers/request-model.js";

const STEPS = 6;
const [HOME, AWAY, EMPTY] = [0, 1, 2] as const;
const MACHINES = [HOME, AWAY, EMPTY] as const;

/** What a history may hold beside working, exporting and importing. */
interface Extra {
  /** The computer the request was made on puts back the backup it took when the request was made. */
  restore?: boolean;
  /** It upgrades from the release that spelled the source hash another way. */
  respell?: boolean;
}

interface World {
  held: Array<ModelRequest | undefined>;
  files: ModelRequest[];
  restored: boolean;
}

/** The key sorts below the id of the request, so a comparison of keys takes the file's. */
const START = openRequest("00-key", 2, 1, "old hash");

/** What both computers must agree on: not the key, not whose work an open request is, not a hash nothing reads. */
const shared = (request: ModelRequest | undefined) =>
  request && {
    state: request.state === "open" ? "elsewhere" : request.state,
    completedAt: request.completedAt,
    items: request.items.map(({ rank, text }) => (rank === 0 ? null : `${rank} ${text}`)),
  };

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const undone = (request: ModelRequest) => request.items.flatMap(({ rank }, index) => (rank === 0 ? [index] : []));

function check(extra: Extra, broken?: BrokenRule) {
  const { merged } = requestModel(broken);
  const failures = new Map<string, string>();
  const seen = { worlds: 0, imports: 0, orders: 0, settled: 0, endedTwice: 0 };

  const fail = (rule: string, path: readonly string[]) => {
    if (!failures.has(rule)) failures.set(rule, path.join(" > "));
  };

  function importHolds(world: World, machine: number, file: ModelRequest, path: readonly string[]) {
    const local = world.held[machine];
    const next = merged(local, file);
    seen.imports += 1;
    if (local?.state === "open" && next?.state === "completed" && file.state !== "completed") seen.settled += 1;
    const lost = file.items.some(({ rank }, index) => {
      const known = Math.max(rank, local?.items[index]!.rank ?? 0);
      return known > 0 && (next?.items[index]!.rank ?? 0) < known;
    });
    if (lost || !next) fail("history is lost", path);
    if (machine !== HOME && next?.state === "open") fail("another computer is asked to do it again", path);
    if (machine === HOME) {
      if (local!.state === "open" && next!.state === "elsewhere") fail("the computer that made it is affected", path);
      // It alone moves the request on, so without a restore no file can tell it anything.
      if (!world.restored && !same(local, next)) fail("the computer that made it is affected", path);
    }
    if (!same(merged(next, file), next)) fail("the same file again changes something", path);
  }

  /**
   * After a restore the request can end twice: in a file, and here from the items of another file. Whether it is then
   * told as completed or cancelled, and when, depends on the order; that it ended and what was concluded do not.
   */
  const agreed = (request: ModelRequest | undefined, world: World) =>
    world.restored && request
      ? { items: request.items, ended: request.state === "completed" || request.state === "cancelled" }
      : request;

  function ordersAgree(world: World, path: readonly string[]) {
    for (const machine of MACHINES) {
      world.files.forEach((one, index) => {
        for (const two of world.files.slice(index + 1)) {
          seen.orders += 1;
          const there = merged(merged(world.held[machine], one), two);
          const back = merged(merged(world.held[machine], two), one);
          if (!same(agreed(there, world), agreed(back, world))) fail("the order of the files matters", path);
          if (!same(there, back)) seen.endedTwice += 1;
        }
      });
    }
  }

  /** Each brings the other's file in: the computer that made the request first, then this one. */
  function exchangeAgrees(world: World, path: readonly string[]) {
    for (const machine of [AWAY, EMPTY]) {
      const home = merged(world.held[HOME], world.held[machine]);
      if (!same(shared(merged(world.held[machine], home)), shared(home))) fail("two computers differ", path);
    }
  }

  function* steps(world: World, now: number): Generator<[string, World]> {
    const holding = (machine: number, request: ModelRequest | undefined): World => ({
      ...world,
      held: world.held.map((held, index) => (index === machine ? request : held)),
    });
    for (const machine of MACHINES) {
      const request = world.held[machine];
      if (request?.state === "open") {
        for (const index of undone(request))
          yield [`${machine} concludes ${index}`, holding(machine, concluded(request, index, now, `verdict ${now}`))];
        yield [`${machine} cancels`, holding(machine, cancelled(request, now))];
      }
      if (request && !world.files.some((file) => same(file, request)))
        yield [`${machine} exports`, { ...world, files: [...world.files, request] }];
      for (const [index, file] of world.files.entries())
        yield [`${machine} imports file ${index}`, holding(machine, merged(request, file))];
    }
    if (extra.restore) yield ["0 restores its backup", { ...holding(HOME, START), restored: true }];
    if (extra.respell) yield ["0 upgrades", holding(HOME, respelled(world.held[HOME]!, "new hash"))];
  }

  let reached = new Map<string, [World, string[]]>([
    ["", [{ held: [START, undefined, undefined], files: [], restored: false }, []]],
  ]);
  for (let step = 0; step <= STEPS; step += 1) {
    const next = new Map<string, [World, string[]]>();
    for (const [world, path] of reached.values()) {
      seen.worlds += 1;
      for (const machine of MACHINES) {
        for (const [index, file] of world.files.entries())
          importHolds(world, machine, file, [...path, `${machine} imports file ${index}`]);
      }
      ordersAgree(world, path);
      exchangeAgrees(world, path);
      if (step === STEPS) continue;
      for (const [name, after] of steps(world, step + 2)) {
        const id = JSON.stringify(after);
        if (!next.has(id)) next.set(id, [after, [...path, name]]);
      }
    }
    reached = next;
  }
  if (process.env.REQUEST_MODEL_SEEN) console.log(JSON.stringify({ extra, broken, ...seen, failures: [...failures] }));
  return { failures: Object.fromEntries(failures), seen };
}

describe("a request that travels between computers, in every history of six steps", () => {
  it.each<Extra>([{}, { respell: true }, { restore: true }])("keeps every rule with %o", (extra) => {
    const { failures, seen } = check(extra);
    expect(failures).toEqual({});
    expect(seen.orders).toBeGreaterThan(0);
    expect([seen.settled > 0, seen.endedTwice > 0]).toEqual([extra.restore ?? false, extra.restore ?? false]);
  });

  it.each<[BrokenRule, Extra]>([
    ["an open request is left out", {}],
    ["a carried request is still open", {}],
    ["the key is replaced and still compared", {}],
  ])("a rule breaks when %s", (broken, extra) => {
    expect(check(extra, broken).failures).not.toEqual({});
  });

  // Told apart only by the step that needs the rule.
  it.each<[BrokenRule, Extra]>([
    ["elsewhere has the level of open", { restore: true }],
    ["an item is merged without the level of its request", { respell: true }],
  ])("a rule breaks when %s, only with %o", (broken, extra) => {
    expect(check({}, broken).failures).toEqual({});
    expect(check(extra, broken).failures).not.toEqual({});
  });
});
