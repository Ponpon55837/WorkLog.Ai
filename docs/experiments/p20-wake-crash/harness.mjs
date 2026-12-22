import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import { ensure, Uncovered, Violation } from "./contract.mjs";

const WAIT_MS = 10_000;

/** One scenario's world: a temporary database, its sessions and processes, and its own record of what was written. */
export class World {
  constructor({ driver, module, fault }) {
    this.driver = driver;
    this.module = module;
    this.fault = fault;
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-crash-"));
    this.dbPath = path.join(this.dir, "main.db");
    this.sessions = new Set();
    this.workers = new Set();
    this.ledger = new Map(); // id -> fact, kept in JavaScript: what the database must contain
    this.lastRevision = new Map(); // owner -> last revision that touched it
    this.groups = []; // owners per revision group written since the last settled point
    this.finished = false;
    driver.create(this.dbPath);
  }

  needStep(...steps) {
    for (const step of steps) if (!this.driver.steps.has(step)) throw new Uncovered(`driver has no step ${step}`);
  }

  open({ codeVersion = 1, dbPath = this.dbPath, ...options } = {}) {
    const session = this.driver.open({ dbPath, codeVersion, ...options });
    session.version = codeVersion;
    this.sessions.add(session);
    return session;
  }

  close(session) {
    this.sessions.delete(session);
    session.close();
  }

  /** One committed fact transaction, recorded in the ledger. */
  write(session, changes) {
    const revision = session.writeFacts(changes);
    const touched = new Set();
    for (const change of changes) {
      const before = this.ledger.get(change.id);
      if (before) touched.add(before.owner);
      if (change.owner === undefined) this.ledger.delete(change.id);
      else {
        touched.add(change.owner);
        this.ledger.set(change.id, { ...change });
      }
    }
    for (const owner of touched) this.lastRevision.set(owner, revision);
    this.groups.push(touched.size);
    return revision;
  }

  /** The same from a connection that opens, commits and leaves, like another process's foreground. */
  writeAndLeave(changes, codeVersion) {
    const writer = this.open({ codeVersion });
    this.write(writer, changes);
    this.close(writer);
  }

  /** A settled database at `codeVersion` with these fact groups projected. */
  settle(groups = [], codeVersion = 1) {
    const session = this.open({ codeVersion });
    for (const group of groups) this.write(session, group);
    this.finish(session, { budget: this.buildSlices(session) + this.queueSlices() });
    this.close(session);
    this.finished = false;
  }

  /** At most sum over groups of ceil(W_g / B); a slice that may span groups needs fewer. */
  queueSlices() {
    return this.groups.reduce((sum, size) => sum + Math.ceil(size / this.driver.batch), 0);
  }

  /** max(1, ceil(U / B)) with U = |owners(F) ∪ owners(P)|, plus what the driver declares for the header. */
  buildSlices(session) {
    const owners = new Set([...[...this.ledger.values()].map((fact) => fact.owner), ...session.projection().keys()]);
    return Math.max(1, Math.ceil(owners.size / this.driver.batch)) + this.driver.extraBuildSlices;
  }

  /** One tick plus the invariant that must hold after every tick. */
  tick(session) {
    const result = session.tick();
    this.checkSound(session);
    return result;
  }

  /**
   * Bookkeeping never claims more than P holds, judged from F and P and not from the queue:
   *   version current, state ready, last change of o at or below the checkpoint  =>  P(o) = rebuild(o)
   */
  checkSound(session) {
    const state = session.readState();
    if (state.storedVersion !== session.version || state.state !== "ready") {
      ensure(!state.current, "unsound", "current while the version or the build is not");
      return;
    }
    const expected = this.expected(session);
    const actual = session.projection();
    for (const [owner, revision] of this.lastRevision)
      if (state.current || revision <= state.checkpoint)
        ensure(
          actual.get(owner) === expected.get(owner),
          "unsound",
          `checkpoint ${state.checkpoint}, current ${state.current}, but owner ${label(owner)} (revision ${revision}) ` +
            `is ${actual.get(owner)}, rebuild says ${expected.get(owner)}`,
        );
  }

  /**
   * No more foreground activity from here on. The session must reach idle within `budget` committed slices (counting
   * `prior` ones, so repeated work shows) plus one look at an empty queue, and then P_incremental(F) = P_rebuild(F).
   */
  finish(session, { budget = this.queueSlices(), prior = 0 } = {}) {
    let commits = prior;
    let looks = 0;
    for (;;) {
      const { outcome, error } = this.tick(session);
      if (outcome === "idle") break;
      if (outcome === "failed") throw error;
      ensure(outcome !== "busy", "busy", "nobody else should hold the lock here");
      if (outcome === "committed") commits += 1;
      else looks += 1;
      ensure(commits <= budget, "over-bound", `slice ${commits} of at most ${budget}`);
      ensure(looks <= 1, "over-bound", `still scheduling with nothing left to do after ${commits} slices`);
    }
    this.checkFacts(session);
    const { current } = session.readState();
    const difference = diff(session.projection(), this.expected(session));
    ensure(
      current,
      "stalled",
      `idle after ${commits} of ${budget} slices with work left; ${difference ?? "P matches"}`,
    );
    ensure(difference === undefined, "diverged", `idle and current, but ${difference}`);
    this.groups = [];
    this.finished = true;
    return commits;
  }

  expected(session) {
    return this.driver.rebuild(session.facts(), session.version);
  }

  checkFacts(session) {
    const stored = new Map(session.facts().map((fact) => [fact.id, `${fact.owner}=${fact.value}`]));
    const written = new Map([...this.ledger].map(([id, fact]) => [id, `${fact.owner}=${fact.value}`]));
    const difference = diff(stored, written);
    ensure(difference === undefined, "facts-lost", `committed facts are not what was written: ${difference}`);
  }

  /** Everything durable that a slice may change, for before/after comparison. */
  durable(session) {
    return { progress: JSON.stringify(session.readState()), rows: JSON.stringify([...session.projection()]) };
  }

  /** The write lock held on a raw second connection, with a change that is then rolled back. */
  holdLock() {
    const db = new DatabaseSync(this.dbPath, { timeout: 0 });
    db.exec("BEGIN IMMEDIATE; CREATE TABLE never_committed(x)");
    return {
      rollback() {
        db.exec("ROLLBACK");
        db.close();
      },
    };
  }

  /** Start a child process that advances until it reaches the named step, and wait until it stands there. */
  async stopChildAt({ step, afterCommits = 0, nth = 1, codeVersion = 1, cachePages }) {
    this.needStep(step);
    const worker = new Worker(`${step} after ${afterCommits} slices`);
    this.workers.add(worker);
    worker.send({
      module: this.module,
      fault: this.fault,
      dbPath: this.dbPath,
      codeVersion,
      cachePages,
      stopAt: { step, afterCommits, nth },
      maxTicks: 1000,
    });
    const message = await worker.next();
    if (message.event !== "stopped") {
      // The child finished early: name the property it broke, if it broke one.
      const session = this.open({ codeVersion });
      this.checkSound(session);
      ensure(session.readState().current, "stalled", `child went ${message.outcome} with work left`);
      ensure(false, "step-not-reached", `child went ${message.outcome} before ${worker.label}`);
    }
    return worker;
  }

  async dispose() {
    for (const worker of this.workers) await worker.kill();
    for (const session of this.sessions) session.close();
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

class Worker {
  constructor(label) {
    this.label = label;
    this.process = spawn(process.execPath, ["--no-warnings", fileURLToPath(new URL("child.mjs", import.meta.url))], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    this.process.stdin.on("error", () => {}); // a write to a child that already ended; next() reports the ending
    this.exited = new Promise((resolve) => this.process.once("exit", resolve));
    this.lines = createInterface({ input: this.process.stdout })[Symbol.asyncIterator]();
  }

  send(message) {
    this.process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async next() {
    const { value, done } = await within(this.lines.next(), `child to reach ${this.label}`);
    if (done) throw new Error(`Child ended before ${this.label}`);
    return JSON.parse(value);
  }

  /** Let a stopped child run on to idle; returns the slices it committed in all. */
  async release() {
    this.send({ event: "continue" });
    const { outcome, commits } = await this.next();
    await within(this.exited, `child released from ${this.label} to exit`);
    ensure(outcome === "idle", "over-bound", "released child never went idle");
    return commits;
  }

  /** Forced end, no handler runs: SIGKILL on POSIX, TerminateProcess on Windows. Returns once the process is gone. */
  async kill() {
    this.process.kill("SIGKILL");
    await within(this.exited, `killed child (${this.label}) to exit`);
  }
}

/** Run one scenario; never throws. `status` is pass, fail or uncovered. */
export async function runScenario(scenario, options) {
  const world = new World(options);
  try {
    await scenario.run(world);
    ensure(world.finished, "vacuous", "the scenario ended without comparing P with the rebuild");
    return { status: "pass" };
  } catch (error) {
    if (error instanceof Uncovered) return { status: "uncovered", detail: error.message };
    if (error instanceof Violation) return { status: "fail", code: error.code, detail: error.message };
    return { status: "fail", code: "error", detail: error.stack };
  } finally {
    await world.dispose();
  }
}

export function walBytes(dbPath) {
  return fs.statSync(`${dbPath}-wal`, { throwIfNoEntry: false })?.size ?? 0;
}

async function within(promise, what) {
  let timer;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Violation("timeout", `${WAIT_MS} ms waiting for ${what}`)), WAIT_MS);
  });
  try {
    return await Promise.race([promise, expired]);
  } finally {
    clearTimeout(timer);
  }
}

function diff(actual, expected) {
  const keys = new Set([...actual.keys(), ...expected.keys()]);
  const wrong = [...keys].filter((key) => actual.get(key) !== expected.get(key));
  if (wrong.length === 0) return undefined;
  const [first] = wrong;
  return `${wrong.length} of ${keys.size} differ, first ${label(first)}: ${actual.get(first)} instead of ${expected.get(first)}`;
}

function label(key) {
  return String(key).slice(0, 24);
}
