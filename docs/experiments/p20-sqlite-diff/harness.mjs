import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, URL } from "node:url";
import { compareSqlText } from "../../../packages/storage/dist/sql-text-order.js"; // not a package export: needs `pnpm build`
import { LIMITS, Uncovered, Violation } from "./contract.mjs";
import { allDifferences, differences, projectedOf, truthOf } from "./truth.mjs";

const DEADLINE = Date.now() + 55_000;

/** One temporary database with two real connections: `writer` changes facts, `worker` advances the projection. */
export class World {
  constructor(driver, limits = {}) {
    this.driver = driver;
    this.limits = { ...LIMITS, ...limits };
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "sqlite-diff-"));
    this.dbPath = path.join(this.dir, "main.db");
    this.broken = []; // every broken property, in order; reported at the end, with what is left at rest
    this.sessions = [];
    try {
      driver.create(this.dbPath);
      this.writer = this.open();
      this.worker = this.open();
    } catch (error) {
      this.close();
      throw error;
    }
  }

  open(options = {}) {
    const session = this.driver.open({ ...this.limits, dbPath: this.dbPath, ...options });
    this.sessions.push(session);
    return session;
  }

  close() {
    for (const session of this.sessions) session.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  need(...abilities) {
    for (const ability of abilities)
      if (!this.driver.abilities.has(ability)) throw new Uncovered(`driver lacks "${ability}"`);
  }

  write(...changes) {
    return this.writer.writeFact(changes);
  }

  /** One slice, then every property that must hold at each commit. */
  step() {
    if (Date.now() > DEADLINE) throw new Violation("timeout", `out of time in state ${JSON.stringify(this.state())}`);
    const [before, stateBefore] = [this.writer.snapshot(), this.state()];
    const result = this.worker.step();
    const [after, state] = [this.writer.snapshot(), this.state()];
    const expected = truthOf(after, this.limits.maxRows);
    const actual = projectedOf(after);

    const passed = this.passedOwners(stateBefore, state, [...before.sources, ...before.rows], after);
    this.expectNone("cursor-past-work", differences(actual, expected, passed));
    if (state.current) this.expectNone("false-current", allDifferences(actual, expected));
    if (stateBefore.state === "building" && state.state === "ready")
      this.expectNone("early-ready", allDifferences(actual, expected));
    const changed = differences(projectedOf(before), actual).length;
    if (result.work.rowsWritten !== changed)
      this.expectNone("needless-write", [`${result.work.rowsWritten} rows written for ${changed} changed`]);
    return result;
  }

  /**
   * The owners a slice moved a cursor over: those in (cursor before, cursor after], unbounded where the enumeration or
   * the walk ended. Their rows were computed in this very transaction, so they must equal rebuild(F) at its commit.
   */
  passedOwners(before, after, owners, { sources }) {
    const inside = (key, from, to) =>
      compareSqlText(key, from ?? "") > 0 && (to === undefined || compareSqlText(key, to ?? "") <= 0);
    const passed = new Set();
    if (before.buildFrom !== null)
      for (const { owner, id } of [...owners, ...sources])
        if (inside(owner ?? id, before.buildCursor, after.buildFrom === null ? undefined : after.buildCursor))
          passed.add(owner ?? id);
    for (const { group, position } of before.walks) {
      const now = after.walks.find((walk) => walk.group === group);
      for (const source of sources)
        if (source.group === group && inside(source.id, position, now?.position)) passed.add(source.id);
    }
    return (owner) => passed.has(owner);
  }

  /** Steps until nothing is left, then P = rebuild(F). Every slice covers at least one unit, which bounds the steps. */
  settle() {
    const { sources, rows, groups } = this.writer.snapshot();
    const { queued, walks } = this.state();
    const owners = sources.length + rows.length + 2;
    let left = owners + queued + (groups.length + walks.length + 1) * owners;
    while (this.step().outcome === "committed")
      if (left-- === 0) throw new Violation("stalled", `still busy in state ${JSON.stringify(this.state())}`);
    if (!this.state().current) this.expectNone("stalled", ["nothing left to do, and not current"]);
    this.expectNone("diverged", this.restDifferences());
  }

  restDifferences() {
    const snapshot = this.writer.snapshot();
    return allDifferences(projectedOf(snapshot), truthOf(snapshot, this.limits.maxRows));
  }

  state() {
    return this.writer.readState();
  }

  /** The scenario's own premise, e.g. where a cursor stands. A driver that slices otherwise did not reach the case. */
  premise(holds, text) {
    if (!holds) throw new Uncovered(`premise not reached: ${text}`);
  }

  expectNone(code, details) {
    if (details.length > 0) this.broken.push(new Violation(code, details.slice(0, 3).join("; ")));
  }

  verdict() {
    if (this.broken.length === 0) return;
    const [first] = this.broken;
    const rest = this.restDifferences();
    throw new Violation(
      first.code,
      `${first.message.slice(first.code.length + 2)} | at rest: ${rest.length === 0 ? "equal" : `${rest.length} differ`}`,
    );
  }
}

/** Runs `body(world)`; { status: "pass" | "fail" | "uncovered", code, detail }. The database is always removed. */
export function runIn(driver, limits, body) {
  const world = new World(driver, limits);
  try {
    body(world);
    world.verdict();
    return { status: "pass" };
  } catch (error) {
    if (error instanceof Uncovered && world.broken.length === 0) return { status: "uncovered", detail: error.message };
    const first = error instanceof Violation ? error : (world.broken[0] ?? error);
    return { status: "fail", code: first.code ?? "threw", detail: first.message };
  } finally {
    world.close();
  }
}

export function runScenario(scenario, driver) {
  return runIn(driver, scenario.limits, (world) => {
    world.need(...(scenario.needs ?? []));
    scenario.run(world);
    world.settle();
  });
}

/** Flags of the form --name or --name=value. */
export function flagsOf() {
  return new Map(process.argv.slice(2).map((flag) => flag.replace(/^--/, "").split("=")));
}

/** The driver a script runs against: --driver=path/to/driver.mjs, or the reference, which can carry --fault=name. */
export async function driverOf(flags) {
  const module = flags.has("driver")
    ? pathToFileURL(path.resolve(flags.get("driver"))).href
    : new URL("reference-driver.mjs", import.meta.url).href;
  const { createDriver } = await import(module);
  return createDriver({ fault: flags.get("fault") });
}
