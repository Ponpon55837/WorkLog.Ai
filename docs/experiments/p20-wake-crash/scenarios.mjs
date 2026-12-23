import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ensure, STEPS, Uncovered } from "./contract.mjs";
import { walBytes } from "./harness.mjs";

// Each entry is one interleaving, decided by the program and not by chance. `B` is the driver's batch size, so the same
// shapes (a group of 3B + 1 owners, a stop after two slices) mean the same thing for any driver.

export const wakeScenarios = [
  {
    id: "1",
    title: "queue empty; another connection commits and leaves right after the queue check",
    run: (world) => commitDuringTick(world, STEPS.CHECKED, []),
  },
  {
    id: "2a",
    title: "BUSY, then the holder rolls back, so data_version never changes",
    run(world) {
      world.settle();
      world.writeAndLeave(owners(world.driver.batch));
      const session = world.open();
      const holder = world.holdLock();
      expectOutcome(world.tick(session), "busy");
      holder.rollback();
      world.finish(session);
    },
  },
  {
    id: "2b",
    title: "a slice fails and rolls back",
    run(world) {
      world.needStep(STEPS.BEFORE_COMMIT);
      world.settle();
      world.writeAndLeave(owners(world.driver.batch));
      const session = world.open({
        onStep: once(STEPS.BEFORE_COMMIT, () => {
          throw new Error("injected failure");
        }),
      });
      const before = world.durable(session);
      expectOutcome(world.tick(session), "failed");
      expectSame(world.durable(session), before);
      world.finish(session);
    },
  },
  {
    id: "3a",
    title: "its own commits leave data_version alone while work remains",
    run(world) {
      checkDataVersionPremise(world);
      world.settle();
      world.writeAndLeave(owners(3 * world.driver.batch + 1));
      world.finish(world.open());
    },
  },
  {
    id: "3b",
    title: "a fact written on the advancer's own connection, after it went idle",
    run(world) {
      world.settle();
      const session = world.open();
      world.finish(session);
      world.write(session, owners(1));
      world.finish(session);
    },
  },
  {
    id: "4a",
    title: "the foreground commits between the check and the lock",
    run: (world) => commitDuringTick(world, STEPS.BEFORE_LOCK, owners(1)),
  },
  {
    id: "4b",
    title: "the foreground commits between the slice's commit and the scheduler's bookkeeping",
    run: (world) => commitDuringTick(world, STEPS.COMMITTED, owners(1)),
  },
  {
    id: "5a",
    title: "silence after the writes: idle within sum_g ceil(W_g / B) slices, for a grid of backlogs",
    run(world) {
      const { batch } = world.driver;
      const session = world.open();
      world.finish(session, { budget: world.buildSlices(session) });
      for (const groupCount of [1, 2, 5])
        for (const size of [1, batch - 1, batch, batch + 1, 3 * batch]) {
          for (let group = 0; group < groupCount; group += 1)
            world.writeAndLeave(owners(size, { from: group * size, value: groupCount }));
          world.finish(session);
        }
    },
  },
  {
    id: "5b",
    title: "silence after an upgrade with a backlog: idle within max(1, ceil(U / B)) + sum_g ceil(W_g / B) slices",
    run(world) {
      const { batch } = world.driver;
      let version = 1;
      for (const [settled, backlog] of [
        [0, 0],
        [1, 1],
        [batch, batch + 1],
        [3 * batch + 1, 2 * batch],
      ]) {
        world.settle([owners(settled)], version);
        world.writeAndLeave(owners(backlog, { from: settled, value: 7 }), version);
        version += 1;
        const session = world.open({ codeVersion: version });
        world.finish(session, { budget: world.buildSlices(session) + world.queueSlices() });
        world.close(session);
      }
    },
  },
];

export const crashScenarios = [
  {
    id: "6a",
    title: "killed inside the transaction, part of the rows written",
    run: (world) => killInsideTransaction(world, { step: STEPS.ROW, nth: 2 }),
  },
  {
    id: "6b",
    title: "killed just before COMMIT, uncommitted pages already spilled into the WAL",
    async run(world) {
      // One owner key fills most of a page, so a slice outgrows the page cache and SQLite has to spill.
      const wide = { width: 3000 };
      world.settle([owners(2 * world.driver.batch, wide)]);
      const keeper = world.open(); // keeps the WAL from being reset, so its growth is the child's
      await killInsideTransaction(world, { step: STEPS.BEFORE_COMMIT, cachePages: 1 }, wide, (walGrowth) =>
        ensure(walGrowth > 0, "premise", "no uncommitted frame reached the WAL"),
      );
      world.close(keeper);
    },
  },
  {
    id: "7",
    title: "killed after COMMIT, before the scheduler's memory was updated",
    async run(world) {
      const { batch } = world.driver;
      world.settle();
      world.writeAndLeave(owners(2 * batch + 1));
      const before = inspect(world);
      const child = await world.stopChildAt({ step: STEPS.COMMITTED });
      await child.kill();
      const session = world.open();
      const after = world.durable(session);
      ensure(after.rows !== before.rows, "not-atomic", "COMMIT returned but no projected row survived");
      ensure(after.progress !== before.progress, "not-atomic", "projected rows survived without their progress");
      world.finish(session, { prior: 1 });
    },
  },
  {
    id: "8",
    title: "killed in the third slice of one group",
    async run(world) {
      world.settle([owners(2)]);
      const settled = inspect(world).state.checkpoint;
      world.writeAndLeave(owners(3 * world.driver.batch + 1, { value: 5 }));
      const child = await world.stopChildAt({ step: STEPS.ROW, afterCommits: 2, nth: 2 });
      await child.kill();
      const session = world.open();
      const { state } = inspect(world);
      ensure(
        state.checkpoint <= settled,
        "checkpoint-passed",
        `at ${state.checkpoint}, the open group is ${settled + 1}`,
      );
      ensure(state.batchCursor !== null, "lost-cursor", "two slices were committed but no batch cursor was stored");
      ensure(!state.current, "unsound", "current in the middle of a group");
      world.finish(session, { prior: 2 });
    },
  },
  {
    id: "9a",
    title: "killed in the middle of a rebuild that also has to drop an orphan row",
    async run(world) {
      const { budget } = settleForRebuild(world);
      const child = await world.stopChildAt({ step: STEPS.ROW, afterCommits: 2, nth: 2, codeVersion: 2 });
      await child.kill();
      world.finish(world.open({ codeVersion: 2 }), { budget, prior: 2 });
    },
  },
  {
    id: "9b",
    title: "killed in the middle of a rebuild, then upgraded again",
    async run(world) {
      const { budget } = settleForRebuild(world);
      const child = await world.stopChildAt({ step: STEPS.ROW, afterCommits: 2, nth: 2, codeVersion: 2 });
      await child.kill();
      world.finish(world.open({ codeVersion: 3 }), { budget });
    },
  },
  {
    id: "9c",
    title: "another process opens and advances during a rebuild; both live on",
    async run(world) {
      const { budget } = settleForRebuild(world);
      const child = await world.stopChildAt({ step: STEPS.COMMITTED, codeVersion: 2 });
      const session = world.open({ codeVersion: 2 });
      expectOutcome(world.tick(session), "committed");
      const commits = await child.release();
      world.finish(session, { budget, prior: commits + 1 });
    },
  },
  {
    id: "10a",
    title: "the advancer dies holding the lock; a process that saw BUSY takes over",
    run: (world) => takeOver(world, { step: STEPS.ROW, afterCommits: 1, nth: 2 }, "busy", 1),
  },
  {
    id: "10b",
    title: "the advancer dies between two slices; an idle process takes over",
    run: (world) => takeOver(world, { step: STEPS.COMMITTED, afterCommits: 0 }, undefined, 1),
  },
  {
    id: "11",
    title: "reopened with the dead process's WAL still there, against the same database without it",
    async run(world) {
      world.settle();
      const keeper = world.open(); // the last close would empty the WAL
      world.writeAndLeave(owners(3 * world.driver.batch + 1));
      const child = await world.stopChildAt({ step: STEPS.ROW, afterCommits: 1, nth: 2 });
      await child.kill();
      // The files as the dead process left them, without the -shm index: opening the copy has to recover the WAL.
      const withWal = copyDatabase(world, "with-wal.db");
      const withoutWal = copyDatabase(world, "without-wal.db");
      world.close(keeper);
      ensure(walBytes(withWal) > 0, "premise", "the dead process left no WAL content");
      const checkpointer = new DatabaseSync(withoutWal);
      checkpointer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      checkpointer.close();
      ensure(walBytes(withoutWal) === 0, "premise", "the control copy still has a WAL");
      const budget = world.queueSlices();
      const [a, b] = [withWal, withoutWal].map((dbPath) => world.finish(world.open({ dbPath }), { budget, prior: 1 }));
      ensure(a === b, "diverged", `${a} slices with the WAL, ${b} without`);
    },
  },
];

/** A foreign commit placed at one step of one tick; the queue starts empty, or holding `first`. */
function commitDuringTick(world, step, first) {
  world.needStep(step);
  world.settle();
  if (first.length > 0) world.writeAndLeave(first);
  let injected = false;
  const session = world.open({
    onStep: once(step, () => {
      world.writeAndLeave(owners(1, { from: 100 }));
      injected = true;
    }),
  });
  session.tick(); // the interleaving; the invariant is checked from the next tick on, by finish
  ensure(injected, "step-not-reached", `the first tick never passed ${step}`);
  world.finish(session, { budget: world.queueSlices() });
}

async function killInsideTransaction(world, stop, shape = {}, whileStopped = () => {}) {
  if (world.ledger.size === 0) world.settle([owners(2 * world.driver.batch)]);
  world.writeAndLeave(owners(2 * world.driver.batch, { ...shape, value: 9 }));
  const before = inspect(world);
  const walBefore = walBytes(world.dbPath);
  const child = await world.stopChildAt(stop);
  whileStopped(walBytes(world.dbPath) - walBefore);
  await child.kill();
  const session = world.open();
  expectSame(world.durable(session), before);
  world.finish(session);
}

/** Version 1 with 4B owners projected and one orphan row; the budget is that of one full rebuild. */
function settleForRebuild(world) {
  world.settle([owners(4 * world.driver.batch)]);
  const session = world.open();
  if (!session.plantOrphan) throw new Uncovered("driver cannot plant an orphan row");
  session.plantOrphan("zz-orphan");
  const budget = world.buildSlices(session);
  world.close(session);
  return { budget };
}

/** The survivor was open and idle all along, and nobody reopens or writes anything after the death. */
async function takeOver(world, stop, outcomeBeforeDeath, commitsBeforeDeath) {
  world.settle();
  const survivor = world.open();
  world.finish(survivor);
  world.writeAndLeave(owners(3 * world.driver.batch + 1));
  const child = await world.stopChildAt(stop);
  if (outcomeBeforeDeath) expectOutcome(world.tick(survivor), outcomeBeforeDeath);
  await child.kill();
  world.finish(survivor, { prior: commitsBeforeDeath });
}

/** What the schedule rests on, checked on this SQLite: only another connection's commit changes data_version. */
function checkDataVersionPremise(world) {
  const [mine, other] = ["mine", "other"].map(() => new DatabaseSync(path.join(world.dir, "premise.db")));
  const version = () => mine.prepare("PRAGMA data_version").get().data_version;
  mine.exec("PRAGMA journal_mode = WAL; CREATE TABLE t(x)");
  const start = version();
  mine.exec("INSERT INTO t VALUES(1)");
  const afterOwn = version();
  other.exec("BEGIN IMMEDIATE; INSERT INTO t VALUES(2); ROLLBACK");
  const afterRollback = version();
  other.exec("INSERT INTO t VALUES(3)");
  const afterForeign = version();
  mine.close();
  other.close();
  ensure(start === afterOwn && start === afterRollback, "premise", "data_version changed without a foreign commit");
  ensure(start !== afterForeign, "premise", "data_version missed a foreign commit");
}

function copyDatabase(world, name) {
  const target = path.join(world.dir, name);
  for (const suffix of ["", "-wal"]) fs.copyFileSync(world.dbPath + suffix, target + suffix);
  return target;
}

function inspect(world) {
  const session = world.open();
  const result = { ...world.durable(session), state: session.readState() };
  world.close(session);
  return result;
}

/** `count` facts of `count` owners, one each. */
function owners(count, { from = 0, value = 1, width = 0 } = {}) {
  return Array.from({ length: count }, (_, index) => {
    const id = from + index + 1;
    return { id, owner: `o${String(id).padStart(4, "0")}`.padEnd(width, "."), value: value + index };
  });
}

function once(step, action) {
  let done = false;
  return (name) => {
    if (done || name !== step) return;
    done = true;
    action();
  };
}

function expectOutcome({ outcome, error }, expected) {
  ensure(outcome === expected, "outcome", `tick was ${outcome} instead of ${expected}${error ? ` (${error})` : ""}`);
}

function expectSame(after, before) {
  ensure(after.rows === before.rows, "not-atomic", "projected rows of an uncommitted slice survived");
  ensure(
    after.progress === before.progress,
    "not-atomic",
    `progress survived: ${before.progress} -> ${after.progress}`,
  );
}
