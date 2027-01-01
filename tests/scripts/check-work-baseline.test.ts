// The ledger check as CI runs it: no flags, on temporary git repositories (scripts/check-work-baseline.mjs). Rule R2a is
// every event of an ancestor version being in the head, R2b the events no later event was written knowing agreeing on
// the value, R3 the shape of the head and of its new events (lib/ledger.mjs, lib/work-gates.mjs); the cases are the
// shapes a history can take and the red team's bypasses of the ledger card (#659): a stale value authorized again (sc1),
// a copy of an old event pasted at the tail, two commits of one push, squash against no-ff, a revert, a shallow clone, a
// branch that forked before the migration, a band edited in place, a head no append could repair (E1, E2, E4) and an
// epoch a branch could forge (E3). The epoch is the one commit the script names (LEDGER_EPOCH); a test repository has
// its own, so those cases call `checkWorkLedgers` with it.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ledgerConflicts } from "../../packages/storage/bench/lib/ledger-history.mjs";
import { planLedgerUpdate } from "../../packages/storage/bench/lib/work-baseline.mjs";
import {
  LEDGER_FILES,
  compareToLedger,
  toleranceOf,
  updateLedger,
} from "../../packages/storage/bench/lib/work-gates.mjs";
import { checkWorkLedgers } from "../../scripts/check-work-baseline.mjs";
import { execBounded, spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const script = fileURLToPath(new URL("../../scripts/check-work-baseline.mjs", import.meta.url));
const BASELINE = "packages/storage/bench/work-baseline.json";
const CEILINGS = "packages/storage/bench/scale-known-violations.json";
const GROWTH = "packages/storage/bench/read-budget-known-growth.json";
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Event = Record<string, unknown>;
const ev = (vmSteps: number, reason = `vmSteps ${vmSteps}`): Event => ({ to: { vmSteps }, issue: "#659", reason });
const tomb = (reason = "the case left"): Event => ({ retired: true, issue: "#659", reason });
const band = { factor: 0, cap: 0, slack: 0 };
const bands = (vmSteps = { factor: 0.02, cap: 5000, slack: 50 }) =>
  Object.fromEntries(
    ["executions", "rows", "bytes", "vmSteps", "changes", "appliesToUnits", "ftsSegments", "aggregatedRows"].map(
      (measure) => [measure, measure === "vmSteps" ? vmSteps : band],
    ),
  );
const meta = (tolerance: Event[] = [{ to: bands(), issue: "#659", reason: "the bands" }]) => ({
  "(tolerance)": tolerance,
  "(measuredWith)": [{ to: { node: "v26.15.1", sqlite: "3.54.1" }, issue: "#659", reason: "the engine" }],
  "(fixture)": [{ to: { fixture: "0".repeat(32), sessions: 5000 }, issue: "#659", reason: "the data" }],
});
/** A work baseline in the ledger format: the three meta sequences and one case, `search`. */
const baseline = (search: Event[], extra: Record<string, unknown> = {}) => ({ ...meta(), search, ...extra });
/** A known-violations file in the ledger format: one growth entry with one tier. */
const ceilings = (log: Event[], tier = "M") => ({
  "sessions.list": [
    {
      gate: "growth",
      excuse: [{ to: { phase: 3 }, issue: "#659", reason: "the page total" }],
      at: { [tier]: log },
    },
  ],
});
const growth = (log: Event[]) => ceilings(log, "400");
/** The format before the ledger: records beside the values. */
const legacyBaseline = (records: Array<{ to: number; reason: string }>, retired: unknown[] = []) => ({
  fixture: { bench: "read-paths", sessions: 5000 },
  measuredWith: { node: "v26.15.1", sqlite: "3.54.1" },
  cases: {
    search: {
      vmSteps: 100,
      raised: records.map(({ to, reason }) => ({ measure: "vmSteps", from: 50, to, issue: "#659", reason })),
    },
  },
  ...(retired.length > 0 ? { retired } : {}),
});

const canonicalOrder = (log: Event[]) => log.map((event) => String(event.reason)).join(" / ");

function repository(version = "1.7.28") {
  const root = makeTemporaryDirectory("wi-work-ledger-");
  directories.push(root);
  const git = (...args: string[]) =>
    execBounded("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
  const repo = {
    root,
    git,
    write(path: string, content: unknown) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
      return repo;
    },
    commit(message: string) {
      git("add", "-A");
      git("commit", "-q", "--allow-empty", "-m", message);
      return repo;
    },
    /** The check as CI runs it. */
    check(directory = root) {
      const run = spawnBounded(process.execPath, [script, "--repo", directory]);
      return { status: run.status, output: run.stdout + run.stderr };
    },
    /** The check with `epoch` as the commit whose ancestors are exempt in the earlier format. */
    async checkWith(epoch: string) {
      const { problems, summaries } = await checkWorkLedgers(root, { epoch });
      return { status: problems.length > 0 ? 1 : 0, output: [...problems, ...summaries].join("\n") };
    },
    head: () => git("rev-parse", "HEAD").trim(),
  };
  return repo;
}

/** A repository whose first commit holds `search`'s log as the work baseline. */
function started(search: Event[]) {
  return repository().write(BASELINE, baseline(search)).commit("created");
}

describe("the ledger check, no flags", () => {
  it("passes a ledger that is only appended to, and says what it judged", commands(8), () => {
    const repo = started([ev(100, "created")]);
    repo.write(BASELINE, baseline([ev(100, "created"), ev(150, "raised")])).commit("raise");
    repo.write(BASELINE, baseline([ev(100, "created"), ev(150, "raised"), ev(90, "lowered")])).commit("lower");
    const run = repo.check();
    expect(run.status).toBe(0);
    expect(run.output).toContain("2 earlier version(s) judged");
  });

  it(
    "passes a repository that has no ledger file at all, and refuses an argument it does not know",
    commands(5),
    () => {
      const repo = repository().commit("nothing");
      expect(repo.check().status).toBe(0);
      const run = spawnBounded(process.execPath, [script, "--base", "HEAD"]);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain("Usage");
    },
  );

  // sc1: [-> 15000, -> 5000] and a silent return to 15000. The old rules kept the lowest value as the reference and
  // needed a record; here the last event of the log is the value, and an event cannot be there twice.
  it(
    "sc1: a value restored by an old event pasted at the tail fails; the same value with its own reason passes",
    commands(12),
    () => {
      const repo = started([ev(15_000, "up"), ev(5_000, "down")]);
      repo
        .write(BASELINE, baseline([ev(15_000, "up"), ev(5_000, "down"), ev(15_000, "up")]))
        .commit("paste the old event");
      const pasted = repo.check();
      expect(pasted.status).toBe(1);
      expect(pasted.output).toContain("the same event is listed twice");
      // A pasted copy is a version no later commit can hold (its log has the event twice), so it leaves the history by
      // a rebase or a squash; the same value with its own reason, from the start, passes.
      const own = started([ev(15_000, "up"), ev(5_000, "down")]);
      own
        .write(BASELINE, baseline([ev(15_000, "up"), ev(5_000, "down"), ev(15_000, "up again for #700")]))
        .commit("a new event");
      expect(own.check().status).toBe(0);
    },
  );

  it("sc1: the two old events swapped fail, in either file of the ceilings too", commands(18), () => {
    const repo = started([ev(15_000, "up"), ev(5_000, "down")]);
    repo.write(BASELINE, baseline([ev(5_000, "down"), ev(15_000, "up")])).commit("swap");
    expect(repo.check().output).toContain("no later event was written knowing it");
    for (const path of [CEILINGS, GROWTH]) {
      const other = repository()
        .write(path, ceilings([ev(4, "up"), ev(2, "down")]))
        .commit("created");
      other.write(path, ceilings([ev(2, "down"), ev(4, "up")])).commit("swap");
      expect(other.check().status, path).toBe(1);
    }
  });

  it("fails a deleted event until it is put back, and a revert of the commit that added it fails", commands(18), () => {
    const repo = started([ev(100, "created")]);
    repo.write(BASELINE, baseline([ev(100, "created"), ev(150, "raised")])).commit("raise");
    repo.write(BASELINE, baseline([ev(100, "created")])).commit("delete the event");
    expect(repo.check().status).toBe(1);
    repo.write(BASELINE, baseline([ev(100, "created"), ev(150, "raised")])).commit("put it back");
    expect(repo.check().status).toBe(0);
    const reverted = started([ev(100, "created")]);
    reverted.write(BASELINE, baseline([ev(100, "created"), ev(150, "raised")])).commit("raise");
    reverted.git("revert", "--no-edit", "HEAD");
    const run = reverted.check();
    expect(run.status).toBe(1);
    expect(run.output).toContain("event 2 of");
  });

  it(
    "two commits of one push: the first deletes an event, the second leaves the log otherwise alone, and it fails",
    commands(8),
    () => {
      const repo = started([ev(100, "created"), ev(150, "raised")]);
      repo.write(BASELINE, baseline([ev(100, "created")])).commit("c1: delete the event");
      repo.write(BASELINE, baseline([ev(100, "created"), ev(60, "c2: an unrelated move")])).commit("c2");
      // The head holds what c2's parent held; only the ancestor before it shows the event is gone.
      expect(repo.check().output).toContain("event 2 of");
    },
  );

  // R2 quantifies over the ancestors. A branch that adds an event and takes it out again before it is merged is an
  // ancestor under a merge commit and not under a squash; a rule about the head's parent could not see either.
  it("squash and no-ff: an event the branch added and removed again is asked for by no-ff only", commands(28), () => {
    const build = () => {
      const repo = started([ev(100, "created")]);
      repo.git("checkout", "-q", "-b", "card");
      repo.write(BASELINE, baseline([ev(100, "created"), ev(150, "added on the card")])).commit("add");
      repo.write(BASELINE, baseline([ev(100, "created")])).commit("remove");
      repo.git("checkout", "-q", "main");
      repo.write("README.md", "main moved").commit("main moves");
      return repo;
    };
    const noFastForward = build();
    noFastForward.git("merge", "-q", "--no-ff", "-m", "merge", "card");
    expect(noFastForward.check().status).toBe(1);
    const squashed = build();
    squashed.git("merge", "-q", "--squash", "card");
    squashed.commit("squash");
    expect(squashed.check().status).toBe(0);
  });

  // Two branches that moved one measure to different values leave two events no later event was written knowing: the
  // order a merge puts them in does not say which one stands, so the merge is red whichever it picks (external 1, E4),
  // and one more event that states the value covers both. Moves of different measures need nothing.
  it(
    "a merge of two branches that appended to one case: red until an event states the value, either order; two measures need none",
    commands(104),
    () => {
      const merge = (
        resolved: Event[],
        line = ev(120, "the line's"),
        card = ev(80, "the card's"),
        base = ev(100, "created"),
      ) => {
        const repo = started([base]);
        repo.git("checkout", "-q", "-b", "card");
        repo.write(BASELINE, baseline([base, card])).commit("card appends");
        repo.git("checkout", "-q", "main");
        repo.write(BASELINE, baseline([base, line])).commit("line appends");
        repo.git("merge", "-q", "--no-ff", "--no-commit", "-s", "ours", "card");
        repo.write(BASELINE, baseline(resolved)).commit("merge");
        return repo.check();
      };
      const [created, line, card] = [ev(100, "created"), ev(120, "the line's"), ev(80, "the card's")];
      const decided = ev(100, "merged: measured again");
      for (const merged of [
        [created, line, card],
        [created, card, line],
      ]) {
        expect(merge(merged).output).toContain("no later event was written knowing it");
        expect(merge([...merged, decided]).status).toBe(0);
      }
      // One side dropped is R2a.
      expect(merge([created, line]).output).toContain("is gone from the head");
      expect(merge([created, card]).status).toBe(1);
      // Moves of two measures: nothing to decide, in either order.
      const rows = (value: number, reason: string): Event => ({ to: { rows: value }, issue: "#659", reason });
      const both = { to: { vmSteps: 100, rows: 5 }, issue: "#659", reason: "created" };
      for (const merged of [
        [both, ev(120, "the line's"), rows(7, "the card's")],
        [both, rows(7, "the card's"), ev(120, "the line's")],
      ])
        expect(merge(merged, ev(120, "the line's"), rows(7, "the card's"), both).status, canonicalOrder(merged)).toBe(
          0,
        );
    },
  );

  it("a ledger file edited by hand with another key order is the same event (a formatter, a tool)", commands(6), () => {
    const repo = started([ev(100, "created")]);
    const reordered = `{"(tolerance)":${JSON.stringify(meta()["(tolerance)"])},"(measuredWith)":${JSON.stringify(meta()["(measuredWith)"])},"(fixture)":${JSON.stringify(meta()["(fixture)"])},"search":[{"reason":"created","issue":"#659","to":{"vmSteps":100}},{"reason":"raised","issue":"#659","to":{"vmSteps":150}}]}`;
    repo.write(BASELINE, reordered).commit("rewritten");
    expect(repo.check().status).toBe(0);
  });

  it(
    "a case that ends with a tombstone stays; one that comes back keeps the first life; removing the tombstone fails",
    commands(17),
    () => {
      const repo = started([ev(100, "created")]);
      repo.write(BASELINE, baseline([ev(100, "created"), tomb()])).commit("retire");
      repo.write(BASELINE, baseline([ev(100, "created"), tomb(), ev(70, "back")])).commit("revive");
      expect(repo.check().status).toBe(0);
      repo.write(BASELINE, baseline([ev(100, "created"), ev(70, "back")])).commit("drop the tombstone");
      expect(repo.check().status).toBe(1);
      const vanished = started([ev(100, "created"), tomb()]);
      vanished.write(BASELINE, baseline([], { search: undefined })).commit("remove the case");
      expect(vanished.check().output).toContain("gone from the head; a sequence ends with a tombstone");
    },
  );

  it("a band is a sequence: an edit in place fails, a new event passes (N-M3)", commands(12), () => {
    const repo = repository()
      .write(BASELINE, baseline([ev(100)]))
      .commit("created");
    const widened = { factor: 0.02, cap: 50_000, slack: 50 };
    repo
      .write(BASELINE, {
        ...baseline([ev(100)]),
        ...meta([{ to: bands(widened), issue: "#659", reason: "the bands" }]),
      })
      .commit("widen in place");
    const run = repo.check();
    expect(run.status).toBe(1);
    expect(run.output).toContain("(tolerance): event 1 of");
    const appended = repository()
      .write(BASELINE, baseline([ev(100)]))
      .commit("created");
    appended
      .write(BASELINE, {
        ...baseline([ev(100)]),
        ...meta([
          { to: bands(), issue: "#659", reason: "the bands" },
          { to: { vmSteps: widened }, issue: "#659", reason: "a wider cap for the cold reads" },
        ]),
      })
      .commit("widen with an event");
    expect(appended.check().status).toBe(0);
  });

  it("a version that is not JSON is left out and counted; a head that is not JSON fails", commands(9), () => {
    const repo = repository().write(BASELINE, "{ not json").commit("broken");
    repo.write(BASELINE, baseline([ev(100)])).commit("fixed");
    const run = repo.check();
    expect(run.status).toBe(0);
    expect(run.output).toContain("1 left out as not JSON");
    repo.write(BASELINE, "{ not json").commit("broken again");
    expect(repo.check().output).toContain("not JSON");
  });

  it("holds the three files to the same rules: a ceiling's tier log, and the read-budget file", commands(30), () => {
    for (const [path, make] of [
      [CEILINGS, ceilings],
      [GROWTH, growth],
    ] as const) {
      const repo = repository()
        .write(path, make([ev(4, "created")]))
        .commit("created");
      repo.write(path, make([ev(4, "created"), ev(9, "raised")])).commit("raise");
      expect(repo.check().status, path).toBe(0);
      repo.write(path, make([ev(4, "created")])).commit("delete the event");
      expect(repo.check().status, path).toBe(1);
      const tier = repository()
        .write(path, make([ev(4, "created")]))
        .commit("created");
      tier.write(path, { "sessions.list": [{ ...make([])["sessions.list"]![0], at: {} }] }).commit("remove the tier");
      expect(tier.check().output, path).toContain("gone from the head");
    }
  });

  it("fails a head with a malformed log whatever the history, and a pending mark that has ended", commands(12), () => {
    const quoted = started([{ to: { vmSteps: "5000" }, issue: "#659", reason: "quoted" }]);
    expect(quoted.check().output).toContain("vmSteps");
    const ended = repository("1.8.0")
      .write(BASELINE, baseline([{ ...ev(100, "waits for the timeline stream"), pending: { until: "1.8.0" } }]))
      .commit("created");
    expect(ended.check().output).toContain("pending ended at 1.8.0");
    const live = repository("1.7.28")
      .write(BASELINE, baseline([{ ...ev(100, "waits for the timeline stream"), pending: { until: "1.8.0" } }]))
      .commit("created");
    expect(live.check().status).toBe(0);
  });

  // M1: the check judges every ancestor, so it needs them. A clone with the history cut off says so.
  it("fails a shallow clone, the red head and the green one alike", commands(11), () => {
    const repo = started([ev(100, "created")]);
    repo.write(BASELINE, baseline([ev(100, "created"), ev(150, "raised")])).commit("raise");
    const clone = (directory: string) => {
      execBounded("git", ["clone", "-q", "--depth", "1", pathToFileURL(repo.root).href, directory]);
      return repo.check(directory);
    };
    const green = clone(join(repo.root, "..", `${directories.length}-green`));
    expect(green.status).toBe(1);
    expect(green.output).toContain("shallow");
    repo.write(BASELINE, baseline([ev(100, "created")])).commit("delete the event");
    const red = clone(join(repo.root, "..", `${directories.length}-red`));
    expect(red.status).toBe(1);
    expect(red.output).toContain("shallow");
    for (const name of [`${directories.length}-green`, `${directories.length}-red`])
      rmSync(join(repo.root, "..", name), { recursive: true, force: true });
  });
});

// L2 (rt-ledger-impl2): the write tool of the work baseline read the history after a run of minutes and then died on an
// uncaught error with a stack. It asks first now, and says the same thing as the other tools.
describe("the write tool of the work baseline in a shallow clone (L2)", () => {
  it("refuses at once, before it measures anything, with one clear line and no stack", commands(7), () => {
    const repo = repository("1.7.28");
    cpSync(
      fileURLToPath(new URL("../../packages/storage/bench", import.meta.url)),
      join(repo.root, "packages/storage/bench"),
      {
        recursive: true,
      },
    );
    repo.commit("the bench");
    repo.write("later.json", { y: 1 }).commit("one more commit, so a depth of 1 cuts something");
    const directory = join(repo.root, "..", `${directories.length}-shallow`);
    execBounded("git", ["clone", "-q", "--depth", "1", pathToFileURL(repo.root).href, directory]);
    try {
      const started = Date.now();
      const run = spawnBounded(
        process.execPath,
        [
          join(directory, "packages/storage/bench/read-paths.bench.mjs"),
          "5000",
          "--work",
          "--update-baseline",
          "--reason=x",
          "--issue=#1",
        ],
        { timeoutMs: 10_000 },
      );
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("REFUSED the clone is shallow");
      expect(run.stderr).not.toContain("    at ");
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("the epoch: the format before the ledger", () => {
  const record = (to: number, reason: string) => ({ to, reason });
  const migrated = (...reasons: string[]) => baseline(reasons.map((reason, index) => ev(100 + index * 50, reason)));

  it("ignores the ancestors of the epoch commit, and says how many", commands(8), async () => {
    const repo = repository()
      .write(BASELINE, legacyBaseline([record(100, "r1")]))
      .commit("before the ledger");
    repo.write(BASELINE, legacyBaseline([record(100, "r1"), record(150, "r2")])).commit("still before");
    repo.write(BASELINE, migrated("r1", "r2")).commit("migrate");
    const run = await repo.checkWith(repo.head());
    expect(run.status).toBe(0);
    expect(run.output).toContain("2 of the earlier format ignored");
  });

  // The script names the commit that migrated the files (LEDGER_EPOCH). A repository that does not hold it, as after a
  // squash, ignores no earlier format: it converts every version, which passes while the head holds every record.
  it(
    "a repository without the epoch converts the earlier versions instead, and fails the record the head dropped",
    commands(9),
    async () => {
      const repo = repository()
        .write(BASELINE, legacyBaseline([record(100, "r1")]))
        .commit("before the ledger");
      repo.write(BASELINE, legacyBaseline([record(100, "r1"), record(150, "r2")])).commit("still before");
      repo.write(BASELINE, migrated("r1", "r2")).commit("migrate");
      const absent = "0".repeat(40);
      const kept = await repo.checkWith(absent);
      expect(kept.status).toBe(0);
      expect(kept.output).toContain("2 of the earlier format converted and judged");
      repo.write(BASELINE, migrated("r1")).commit("a record dropped");
      expect((await repo.checkWith(absent)).output).toContain(
        "a record of the earlier format (vmSteps -> 150, #659) is not an event",
      );
    },
  );

  it("fails a head that is still in the earlier format", commands(4), () => {
    const repo = repository()
      .write(BASELINE, legacyBaseline([record(100, "r1")]))
      .commit("before the ledger");
    expect(repo.check().output).toContain("still in the format before the ledger");
  });

  // N-M5: a card forked before the migration, merged after it, keeping the line's file: its records vanish, and
  // `--full-history` is what lets the check see its commit (the default history simplification does not).
  it(
    "fails a card branch that forked before the migration and lost its records at the merge, and passes once converted",
    commands(15),
    async () => {
      const repo = repository()
        .write(BASELINE, legacyBaseline([record(100, "r1")]))
        .commit("before the ledger");
      repo.git("checkout", "-q", "-b", "card");
      repo.write(BASELINE, legacyBaseline([record(100, "r1"), record(150, "the card's reason")])).commit("card record");
      repo.git("checkout", "-q", "main");
      repo.write(BASELINE, migrated("r1")).commit("migrate");
      const epoch = repo.head();
      repo.git("merge", "-q", "--no-ff", "-s", "ours", "-m", "merge the card, keep the line's file", "card");
      const run = await repo.checkWith(epoch);
      expect(run.status).toBe(1);
      expect(run.output).toContain("a record of the earlier format (vmSteps -> 150, #659) is not an event");
      expect(repo.git("rev-list", "--count", "HEAD", "--", BASELINE).trim()).not.toBe(
        repo.git("rev-list", "--count", "--full-history", "HEAD", "--", BASELINE).trim(),
      );
      repo.write(BASELINE, migrated("r1", "the card's reason")).commit("convert the card's record");
      expect((await repo.checkWith(epoch)).status).toBe(0);
    },
  );

  it("asks for the reason of a retired case of the earlier format as a tombstone", commands(13), async () => {
    const retired = [{ name: "old case", issue: "#649", reason: "split" }];
    const repo = repository()
      .write(BASELINE, legacyBaseline([record(100, "r1")]))
      .commit("before the ledger");
    repo.git("checkout", "-q", "-b", "card");
    repo.write(BASELINE, legacyBaseline([record(100, "r1")], retired)).commit("card retires a case");
    repo.git("checkout", "-q", "main");
    repo.write(BASELINE, migrated("r1")).commit("migrate");
    const epoch = repo.head();
    repo.git("merge", "-q", "--no-ff", "-s", "ours", "-m", "merge", "card");
    expect((await repo.checkWith(epoch)).output).toContain("old case: a record of the earlier format (retired, #649)");
    repo
      .write(BASELINE, baseline([ev(100, "r1")], { "old case": [{ retired: true, issue: "#649", reason: "split" }] }))
      .commit("convert");
    expect((await repo.checkWith(epoch)).status).toBe(0);
  });

  // E3 (I-M2): the epoch was any commit that held the ledger format with no ledger parent. A card that forked before the
  // migration could make one of its own: a commit that takes the line's file (parents in the earlier format), and every
  // earlier commit of the card, its records included, counted as before the epoch. With the epoch a fixed commit, only
  // its own ancestors are.
  it(
    "E3: a card that takes the line's ledger file in a commit of its own, then merges, loses its records and fails",
    commands(17),
    async () => {
      const repo = repository()
        .write(BASELINE, legacyBaseline([record(100, "r1")]))
        .commit("before the ledger");
      repo.git("checkout", "-q", "-b", "card");
      repo.write(BASELINE, legacyBaseline([record(100, "r1"), record(150, "the card's reason")])).commit("card record");
      repo.git("checkout", "-q", "main");
      repo.write(BASELINE, migrated("r1")).commit("migrate");
      const epoch = repo.head();
      repo.git("checkout", "-q", "card");
      repo.git("checkout", "main", "--", BASELINE);
      repo.commit("take the line's file (a commit that looks like the migration)");
      repo.git("merge", "-q", "--no-edit", "main");
      const run = await repo.checkWith(epoch);
      expect(run.status).toBe(1);
      expect(run.output).toContain("a record of the earlier format (vmSteps -> 150, #659) is not an event");
      // The same merge in one commit was red before as well: the cheat is the extra commit, so the epoch is not derived.
      repo.write(BASELINE, migrated("r1", "the card's reason")).commit("convert the card's record");
      expect((await repo.checkWith(epoch)).status).toBe(0);
    },
  );
});

// A head that no append could repair under the earlier rules (red team ledger-impl, I-H1): each is repaired here by
// commits that only add events, on real git.
describe("repairing a red history by appending (I-H1)", () => {
  const bad = (reason: string): Event => ({ to: { vmSteps: -1 }, issue: "#659", reason });

  it(
    "E1: a version with an event twice stays in the history, and removing the copy is green; so is a new event after it",
    commands(12),
    () => {
      const [a, b] = [ev(100, "a"), ev(150, "b")];
      const repo = started([a]);
      repo.write(BASELINE, baseline([a, b, b])).commit("c2: the event listed twice");
      expect(repo.check().output).toContain("the same event is listed twice");
      repo.write(BASELINE, baseline([a, b])).commit("c3: remove the copy");
      expect(repo.check().status).toBe(0);
      repo.write(BASELINE, baseline([a, b, ev(90, "a later move")])).commit("c4: an event after");
      expect(repo.check().status).toBe(0);
    },
  );

  it(
    "E1b, E1c, E1d: pasting an old event again, authorizing through the red version, or deleting inside it stay red",
    commands(19),
    () => {
      const [up, down] = [ev(15_000, "up"), ev(5_000, "down")];
      const repo = started([up, down]);
      repo.write(BASELINE, baseline([up, down, up])).commit("paste the old event (red)");
      repo.write(BASELINE, baseline([down, up])).commit("authorize through it");
      expect(repo.check().output).toContain("no later event was written knowing it");
      const deleted = started([up, down]);
      deleted.write(BASELINE, baseline([up])).commit("delete inside a red version");
      deleted.write("README.md", "unrelated").commit("leave it so");
      expect(deleted.check().output).toContain("event 2 of");
      deleted.write(BASELINE, baseline([up, down])).commit("put it back");
      expect(deleted.check().status).toBe(0);
    },
  );

  it(
    "E2: a malformed event is inert once in the history; correcting it in place fails, keeping it and appending the correction passes",
    commands(22),
    () => {
      const [a, typo] = [ev(100, "a"), bad("a typo")];
      const repo = started([a]);
      repo.write(BASELINE, baseline([a, typo])).commit("c2: a malformed event (red)");
      expect(repo.check().output).toContain("vmSteps");
      const inPlace = repo.git("rev-parse", "HEAD").trim();
      repo.write(BASELINE, baseline([a, ev(120, "the typo, fixed in place")])).commit("c3: correct in place");
      const fixed = repo.check();
      expect(fixed.status).toBe(1);
      expect(fixed.output).toContain("event 2 of");
      repo.git("reset", "-q", "--hard", inPlace);
      repo
        .write(BASELINE, baseline([a, typo, ev(150, "the typo, corrected")]))
        .commit("c3: keep it, append the correction");
      expect(repo.check().status).toBe(0);
      // Left alone it is not judged again (an ancestor holds it); it set no value when it came, and sets none now.
      const only = started([a]);
      only.write(BASELINE, baseline([a, typo])).commit("c2");
      only.write("README.md", "unrelated").commit("c3");
      expect(only.check().status).toBe(0);
    },
  );

  // The same history, one commit per move: the two branches append x and y to one case in opposite orders.
  const diverge = () => {
    const [created, x, y] = [ev(100, "created"), ev(130, "x"), ev(80, "y")];
    const repo = started([created]);
    repo.git("checkout", "-q", "-b", "p");
    repo.write(BASELINE, baseline([created, x])).commit("p: x");
    repo.write(BASELINE, baseline([created, x, y])).commit("p: y");
    repo.git("checkout", "-q", "main");
    repo.git("checkout", "-q", "-b", "q");
    repo.write(BASELINE, baseline([created, y])).commit("q: y");
    repo.write(BASELINE, baseline([created, y, x])).commit("q: x");
    repo.git("merge", "-q", "--no-ff", "--no-commit", "-s", "ours", "p");
    return { repo, created, x, y };
  };

  it(
    "E4: [a, x, y] and [a, y, x] from two branches merged: red in either order, green with one commit that adds an event",
    commands(42),
    () => {
      for (const order of ["xy", "yx"]) {
        const { repo, created, x, y } = diverge();
        repo.write(BASELINE, baseline(order === "xy" ? [created, x, y] : [created, y, x])).commit("merge");
        expect(repo.check().output, order).toContain("no later event was written knowing it");
        repo
          .write(
            BASELINE,
            baseline([...(order === "xy" ? [created, x, y] : [created, y, x]), ev(100, "merged: measured again")]),
          )
          .commit("state the value");
        expect(repo.check().status, order).toBe(0);
      }
    },
  );

  // The writer and the check ask one function: after the red merge, the writer finds the conflict itself, appends the
  // event although the measurement is inside its band, and the check turns green.
  it(
    "the write tool appends the event the check asks for, though the measurement is inside the band",
    commands(21),
    () => {
      const { repo, created, x, y } = diverge();
      // In the merge, before its commit: the other tip's versions count with HEAD's.
      repo.write(BASELINE, baseline([created, x, y]));
      const file = JSON.parse(readFileSync(join(repo.root, BASELINE), "utf8")) as Record<string, unknown>;
      expect([...ledgerConflicts(repo.root, LEDGER_FILES[0]!, file)]).toEqual(["search|vmSteps"]);
      repo.commit("merge");
      expect(repo.check().status).toBe(1);
      const conflicts = ledgerConflicts(repo.root, LEDGER_FILES[0]!, file);
      expect([...conflicts]).toEqual(["search|vmSteps"]);
      const measured = { search: { vmSteps: 80 } };
      const options = {
        clock: { version: "1.7.28" },
        engine: { node: "v26.15.1", sqlite: "3.54.1" },
        reason: "merged: measured again",
        issue: "#659",
      };
      // Inside the band of B (80) the old rule wrote nothing, and the head stayed red.
      expect(
        (updateLedger(file as never, measured as never, options).ledger as never as Record<string, Event[]>).search,
      ).toHaveLength(3);
      const updated = updateLedger(file as never, measured as never, { ...options, conflicts });
      const search = (updated.ledger as never as Record<string, Event[]>).search!;
      expect(search.at(-1)).toEqual({ to: { vmSteps: 80 }, issue: "#659", reason: "merged: measured again" });
      repo.write(BASELINE, updated.ledger).commit("state the value");
      expect(repo.check().status).toBe(0);
      expect(ledgerConflicts(repo.root, LEDGER_FILES[0]!, updated.ledger).size).toBe(0);
    },
  );
});

// H1 (rt-ledger-impl2): B and R2b judged an event over the values every sequence may hold together, R3 over those of its
// own sequence. A count planted in `(tolerance)` was refused when it came (R3) and took effect in the next commit, once an
// ancestor held it (R3 judges only new events): the band of vmSteps became NaN and the whole of R1 stopped holding. The
// same predicate, valid(s, e), now decides all three, so the planted count is inert, in a pull request's second commit
// and on a main that took the first as a squash.
describe("an event refused in its sequence is inert there once it is in the history (H1)", () => {
  const planted = { to: { vmSteps: 7 }, issue: "#659", reason: "a count, not a band" };
  const withCount = (c: Event) => {
    const { "(tolerance)": tolerance, ...rest } = baseline([c]);
    return { ...rest, "(tolerance)": [...tolerance, planted] };
  };
  const readBaseline = (repo: ReturnType<typeof started>) =>
    JSON.parse(readFileSync(join(repo.root, BASELINE), "utf8")) as Record<string, Event[]>;
  /** What the planted count would take away: the band of vmSteps, and the regression it exists to catch. */
  const bandHolds = (file: Record<string, Event[]>) => {
    expect(toleranceOf(file).vmSteps).toEqual({ factor: 0.02, cap: 5000, slack: 50 });
    const { regressions } = compareToLedger(file as never, { search: { vmSteps: 9_000_000 } }, { version: "1.7.28" });
    expect(regressions).toEqual([expect.stringContaining("search: vmSteps 9000000")]);
  };

  it(
    "a pull request's second commit: red when the count comes, green after, and the band still holds",
    commands(10),
    () => {
      const c = ev(100, "created");
      const repo = started([c]);
      repo.git("checkout", "-q", "-b", "pr");
      repo.write(BASELINE, withCount(c)).commit("a count in (tolerance)");
      expect(repo.check().output).toContain("(tolerance), event 2: vmSteps is { factor, cap, slack }");
      repo.write("other.json", { y: 1 }).commit("anything");
      expect(repo.check().status).toBe(0);
      bandHolds(readBaseline(repo));
    },
  );

  it(
    "a main that took the count in a squash: red on the squash, green on the next commit, and the band still holds",
    commands(16),
    () => {
      const c = ev(100, "created");
      const repo = started([c]);
      repo.git("checkout", "-q", "-b", "pr");
      repo.write(BASELINE, withCount(c)).commit("a count in (tolerance)");
      repo.write("other.json", { y: 1 }).commit("anything");
      repo.git("checkout", "-q", "main");
      repo.git("merge", "-q", "--squash", "pr");
      repo.commit("squash of the pull request");
      expect(repo.check().output).toContain("(tolerance), event 2: vmSteps is { factor, cap, slack }");
      repo.write("later.json", { z: 1 }).commit("the next commit");
      expect(repo.check().status).toBe(0);
      bandHolds(readBaseline(repo));
    },
  );

  it("a band where a count belongs, in a case, is inert too: no TypeError in R1", commands(9), () => {
    const c = ev(100, "created");
    const odd: Event = { to: { vmSteps: { factor: 1, cap: 1, slack: 1 } }, issue: "#659", reason: "a band in a case" };
    const repo = started([c]);
    repo.write(BASELINE, baseline([c, odd])).commit("a band in a case");
    expect(repo.check().output).toContain("search, event 2: vmSteps");
    repo.write("other.json", { y: 1 }).commit("anything");
    expect(repo.check().status).toBe(0);
    const file = readBaseline(repo);
    expect(compareToLedger(file as never, { search: { vmSteps: 100 } }, { version: "1.7.28" }).regressions).toEqual([]);
  });
});

// M1 (rt-ledger-impl2): the mark a case waits under (`pending`) is the last valid event's, so every event states it. One
// branch that sets it and one that does not left the mark to the order of the merge, and both orders were green.
describe("the pending mark is decided like a value (M1)", () => {
  const marked: Event = {
    to: { vmSteps: 90 },
    pending: { until: "1.8.0" },
    issue: "#659",
    reason: "below its band until the work lands",
  };
  const rows: Event = { to: { rows: 6 }, issue: "#659", reason: "the other branch: rows moved" };
  const merge = (order: "ab" | "ba") => {
    const c = ev(100, "created");
    const repo = started([c]);
    repo.git("checkout", "-q", "-b", "a");
    repo.write(BASELINE, baseline([c, marked])).commit("a: the mark");
    repo.git("checkout", "-q", "main");
    repo.git("checkout", "-q", "-b", "b");
    repo.write(BASELINE, baseline([c, rows])).commit("b: rows");
    repo.git("merge", "-q", "--no-ff", "--no-commit", "-s", "ours", "a");
    const log = order === "ab" ? [c, marked, rows] : [c, rows, marked];
    repo.write(BASELINE, baseline(log));
    return { repo, log };
  };

  it.each(["ab", "ba"] as const)(
    "merge order %s is red, and the write tool's one event makes it green",
    commands(17),
    (order) => {
      const { repo, log } = merge(order);
      const file = baseline(log);
      const conflicts = ledgerConflicts(repo.root, LEDGER_FILES[0]!, file);
      expect([...conflicts]).toEqual(["search|(pending)"]);
      repo.commit("merge");
      expect(repo.check().output).toContain("search: (pending) is");
      // Everything is inside its band: only the conflict owes an event, and it states every measured value, with no mark.
      const options = {
        clock: { version: "1.7.28" },
        engine: { node: "v26.15.1", sqlite: "3.54.1" },
        reason: "merged: re-recorded, the mark ends",
        issue: "#659",
      };
      const updated = updateLedger(file as never, { search: { vmSteps: 90, rows: 6 } } as never, {
        ...options,
        conflicts,
      });
      expect(updated.refusals).toEqual([]);
      expect((updated.ledger as never as Record<string, Event[]>).search!.at(-1)).toEqual({
        to: { vmSteps: 90, rows: 6 },
        issue: "#659",
        reason: "merged: re-recorded, the mark ends",
      });
      repo.write(BASELINE, updated.ledger).commit("state the mark");
      expect(repo.check().status).toBe(0);
    },
  );
});

// L1 (rt-ledger-impl2): one side retires a case, the other moves it, and the merge puts the tombstone last. The write
// tool refused `--retire` (already retired) and, with nothing measured, wrote nothing and said nothing.
describe("a tombstone against a move, the tombstone last (L1)", () => {
  const options = {
    clock: { version: "1.7.28" },
    engine: { node: "v26.15.1", sqlite: "3.54.1" },
    reason: "merged: the case is retired",
    issue: "#659",
  };
  const merged = () => {
    const [c, b, t] = [ev(100, "created"), ev(130, "branch b moves it"), tomb("the line retires the case")];
    const repo = started([c]);
    repo.git("checkout", "-q", "-b", "a");
    repo.write(BASELINE, baseline([c, t])).commit("a: retire");
    repo.git("checkout", "-q", "main");
    repo.write(BASELINE, baseline([c, b])).commit("main: move");
    repo.git("merge", "-q", "--no-ff", "--no-commit", "-s", "ours", "a");
    const file = baseline([c, b, t]);
    repo.write(BASELINE, file).commit("merge, the tombstone last");
    return { repo, file };
  };

  it("is red, and --retire appends a tombstone that covers both: green", commands(16), () => {
    const { repo, file } = merged();
    expect(repo.check().output).toContain("search: vmSteps is 130");
    const conflicts = ledgerConflicts(repo.root, LEDGER_FILES[0]!, file);
    expect([...conflicts]).toEqual(["search|vmSteps"]);
    const updated = updateLedger(file as never, {}, { ...options, retire: ["search"], conflicts });
    expect(updated.refusals).toEqual([]);
    expect((updated.ledger as never as Record<string, Event[]>).search!.at(-1)).toEqual(
      tomb("merged: the case is retired"),
    );
    repo.write(BASELINE, updated.ledger).commit("retire it again, after both");
    expect(repo.check().status).toBe(0);
  });

  it(
    "without --retire and without a measurement it refuses and names the conflict, not a silent success",
    commands(12),
    () => {
      const { repo, file } = merged();
      const conflicts = ledgerConflicts(repo.root, LEDGER_FILES[0]!, file);
      expect(updateLedger(file as never, {}, { ...options, conflicts }).refusals).toEqual([
        expect.stringContaining("search: vmSteps is left undecided"),
      ]);
      // A retirement it was not asked for is refused as before when there is no conflict to settle.
      expect(updateLedger(file as never, {}, { ...options, retire: ["search"] }).refusals).toEqual([
        '--retire "search": already retired',
      ]);
    },
  );

  // `--update-baseline --retire=<case>` as read-paths.bench.mjs passes it: the flags are read by planLedgerUpdate, which
  // is the whole of the command's argument handling, so the smoke test calls it with the command line, not the options.
  it(
    "planLedgerUpdate reads --reason, --issue and --retire= from the command line: refuses without them, appends with them",
    commands(12),
    () => {
      const { repo, file } = merged();
      const plan = (...args: string[]) =>
        planLedgerUpdate({
          args,
          repo: repo.root,
          ledger: file as never,
          measured: {} as never,
          clock: options.clock,
          fixture: undefined as never,
        });
      expect(plan("--retire=search").refusals.join("\n")).toMatch(/--reason/);
      const written = plan("--retire=search", "--reason=merged: the case is retired", "--issue=#659");
      expect(written.refusals).toEqual([]);
      expect((written.ledger as never as Record<string, Event[]>).search!.at(-1)).toEqual(
        tomb("merged: the case is retired"),
      );
    },
  );

  it("a measurement revives the case instead: its event states every measured value after both", commands(15), () => {
    const { repo, file } = merged();
    const conflicts = ledgerConflicts(repo.root, LEDGER_FILES[0]!, file);
    const updated = updateLedger(file as never, { search: { vmSteps: 120 } } as never, { ...options, conflicts });
    expect(updated.refusals).toEqual([]);
    repo.write(BASELINE, updated.ledger).commit("revive it, measured");
    expect(repo.check().status).toBe(0);
  });
});
