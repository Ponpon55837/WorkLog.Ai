import console from "node:console";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { parseArgs } from "node:util";
import { loadBuild, settle } from "./build.mjs";
import { askAll } from "./questions.mjs";
import { advanceClock, bundleOf, killAndReopen, onBoth, openSide, pinWorld, randomOf, whileLocked } from "./world.mjs";

/*
 * The same random history on two builds, and every reader of derived data asked on both after each step:
 *
 *   node packages/storage/bench/derived-data/histories.mjs --old=<root of a built checkout> [--new=<root>]
 *     [--seed=1] [--histories=4] [--steps=150]
 *
 * The answers are compared as text. While the index may not catch up (another process holds the write lock), an answer
 * that differs in an excerpt only is counted apart. Ends with 1 when any other answer differs. A read that ran out of
 * its time budget says so in its answer: run a difference in `completeness` alone again by its seed.
 */

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;
const BOUND = Math.floor(Date.parse("2026-11-20T00:00:00Z") / WEEK) * WEEK;
/** Round the bound of a week, of a minute, before 1970, and the same instant more than once. */
const TIMES = [
  ...[-WEEK - 1, -WEEK, -1, 0, 1, 1, MINUTE - 1, MINUTE, MINUTE, 3 * MINUTE].map((ms) => BOUND + ms),
  ...[-WEEK - 1, -MINUTE, -1, 0, 951_782_400_000],
].map((ms) => new Date(ms).toISOString());
const WORDS = [
  ...["alpha", "searchIndex", "HTTPServer", "C++", "查詢索引", "エラー", "的", "v1.7.36", "éclair", "src"],
  ...["a.ts", "beta gamma", "needle", "100%", "under_score"],
];
const FILES = [
  ...["a.ts", "A.ts", "src/a.ts", "SRC/a.ts", "src\\b.ts", "src/b.ts", "./src/c.ts", "a.ts:12", "src/a.ts:7"],
  ...["b.ts#L7", "docs/蜂.md", "caf\u00e9.ts", "cafe\u0301.ts", "src/lib/c.ts", "lib/old.ts", "lib/new.ts"],
  // One hash, then one range of hashes, in the search index (tests/helpers/search-path-rows.ts).
  ...["src/3378179/index.ts", "src/5126960/index.ts", "src/9508882/index.ts", "f43.ts", "f158.ts"],
];
const VERIFICATIONS = ['{"gaps":"alpha"}', "not json", null, '{"status":"failed","gaps":[1,"needle"]}'];

class History {
  /** @type {Record<string, number>} */
  counts = {};
  /** @type {object[]} */
  differences = [];
  compared = 0;
  locked = false;
  /** @type {Array<{ id: string, root: string }>} */
  projects = [];
  /** @type {string[]} */
  steps = [];
  serial = 0;

  constructor(
    /** @type {readonly import("./build.mjs").Build[]} */ builds,
    /** @type {string} */ directory,
    /** @type {number} */ seed,
  ) {
    this.seed = seed;
    this.directory = directory;
    this.random = randomOf(seed);
    this.sides = builds.map((build, at) => openSide(build, join(directory, String(at))));
    this.addProject();
    this.addProject();
  }

  close() {
    for (const { store } of this.sides) store.close();
  }

  run(/** @type {number} */ steps) {
    for (let step = 1; step <= steps; step += 1) {
      this.step();
      if (this.random.next(6) === 0) {
        this.locked = true;
        whileLocked(this.sides, () => this.ask());
        this.locked = false;
      }
      this.slices();
      this.ask();
      if (step % 40 === 0 || step === steps) {
        this.settle();
        this.ask();
      }
    }
  }

  ask() {
    askAll(
      this.random,
      { words: WORDS, files: FILES, projects: this.projects, sessions: this.ids("sessions") },
      (what, call) => this.read(what, call),
    );
  }

  read(/** @type {string} */ what, /** @type {(store: any) => unknown} */ call) {
    const answers = onBoth(this.sides, ({ store }) => call(store));
    this.compared += 1;
    this.compare(what, answers);
    return answers[0];
  }

  write(/** @type {string} */ kind, /** @type {(side: import("./world.mjs").Side) => unknown} */ call) {
    advanceClock(1_000 + this.random.next(50_000));
    const outcomes = onBoth(this.sides, call);
    this.count(outcomes[0].startsWith("throw") ? `${kind} (refused)` : kind);
    this.steps.push(kind);
    this.compare(kind, outcomes);
  }

  count(/** @type {string} */ kind) {
    this.counts[kind] = (this.counts[kind] ?? 0) + 1;
  }

  compare(/** @type {string} */ what, /** @type {string[]} */ [ours, theirs]) {
    if (ours === theirs) return;
    // An excerpt, and the mark on its hit that it was cut short.
    const withoutExcerpts = (/** @type {string} */ text) =>
      text.replaceAll(/"excerpt":"(?:[^"\\]|\\.)*"|,"truncated":true/g, "");
    if (this.locked && withoutExcerpts(ours) === withoutExcerpts(theirs)) return this.count("excerpt only, behind");
    let at = 0;
    while (ours[at] === theirs[at]) at += 1;
    const [ourText, theirText] = [ours, theirs].map((text) => text.slice(Math.max(0, at - 150), at + 250));
    this.differences.push({
      seed: this.seed,
      locked: this.locked,
      step: this.steps.length,
      what,
      after: this.steps.slice(-3),
      ourText,
      theirText,
    });
  }

  ids(/** @type {string} */ table, where = "1") {
    return this.sides[0].db
      .prepare(`SELECT id FROM ${table} WHERE ${where} ORDER BY walk_seq`)
      .all()
      .map((/** @type {{ id: string }} */ { id }) => id);
  }

  settle() {
    for (const { build, db } of this.sides) for (const projection of build.projections) settle(build, db, projection);
  }

  /** A few slices of the sweep, so that the readers find projections half built and half caught up. */
  slices() {
    const { next } = this.random;
    for (let left = next(4); left > 0; left -= 1) {
      const [at, work, maxEntities] = [next(this.projectionCount()), next(3) ? "changes" : "walk", 1 + next(6)];
      onBoth(
        this.sides,
        ({ build, db }) => build.runProjectionSlice(db, build.projections[at], work, { maxEntities }) && 0,
      );
    }
  }

  projectionCount() {
    return this.sides[0].build.projections.length;
  }

  text(/** @type {number} */ most) {
    return Array.from({ length: 1 + this.random.next(most) }, () => this.random.pick(WORDS)).join(" ");
  }

  files() {
    const { next, pick, some } = this.random;
    const wide = next(12) === 0 ? Array.from({ length: 21 }, (_, index) => `w/${index}.ts`) : [];
    return [...some(4, () => pick(FILES)), ...wide];
  }

  changes() {
    const { pick, some } = this.random;
    return some(2, () => {
      const status = pick(["renamed", "modified", "added"]);
      return { path: pick(FILES), status, ...(status === "renamed" ? { previousPath: pick(FILES) } : {}) };
    });
  }

  session(/** @type {string} */ projectRoot) {
    const { next, pick, some } = this.random;
    const handoffContent = `# ${this.text(2)}\n${this.text(4)}\n## ${this.text(1)}\n${this.text(3)}`;
    return {
      projectRoot,
      idempotencyKey: `s${(this.serial += 1)}`,
      title: this.text(3),
      summary: this.text(5),
      changedFiles: this.files(),
      changedFileChanges: this.changes(),
      completedAt: pick(TIMES),
      events: some(2, () => ({ type: "execution", summary: this.text(3) })),
      ...(next(2) ? { handoffContent } : {}),
      workSummary: {
        outcomes: some(2, () => this.text(2)),
        scope: [],
        decisions: some(1, () => this.text(3)),
        verification: [],
        nextSteps: [],
      },
      verification: { status: pick(["passed", "failed", "not_run"]), gaps: some(2, () => this.text(2)) },
      remainingItems: some(1, () => this.text(2)),
    };
  }

  addProject() {
    const name = `p${(this.serial += 1)}`;
    const root = join(this.directory, name);
    mkdirSync(root);
    let id = "";
    this.write("add project", ({ store }) => {
      ({ id } = store.addProject(name, root));
      return store.updateProject(id, { status: "tracked" });
    });
    this.projects.push({ id, root });
  }

  /** One of the records of `table`, when there is one, given to `act`. */
  withOne(/** @type {string} */ table, /** @type {(id: string) => void} */ act, where = "1") {
    const ids = this.ids(table, where);
    if (ids.length > 0) act(this.random.pick(ids));
  }

  step() {
    const steps = this.ids("sessions").length < 6 ? [FINALIZE] : STEPS;
    let ticket = this.random.next(steps.reduce((sum, [weight]) => sum + weight, 0));
    const [, act] = /** @type {typeof FINALIZE} */ (steps.find(([weight]) => (ticket -= weight) < 0));
    act(this);
  }
}

/** @type {[number, (history: History) => void]} */
const FINALIZE = [
  7,
  (history) => {
    const input = history.session(history.random.pick(history.projects).root);
    history.write("finalize", ({ store }) => store.finalizeSession(input));
  },
];

const setSession = (/** @type {History} */ history, /** @type {string} */ column, /** @type {string | null} */ value) =>
  history.withOne("sessions", (id) =>
    history.write(
      `raw ${column}`,
      ({ db }) => db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, id).changes,
    ),
  );

/** @type {Array<[weight: number, act: (history: History) => void]>} */
const STEPS = [
  FINALIZE,
  [
    3,
    (history) => {
      const { pick, some, next } = history.random;
      const input = {
        projectRoot: pick(history.projects).root,
        idempotencyKey: `k${(history.serial += 1)}`,
        kind: pick(["decision", "pattern", "gotcha"]),
        title: history.text(3),
        body: history.text(6),
        tags: some(2, () => pick(["alpha", "beta"])),
        references: some(3, () => pick(FILES)),
        ...(next(2) ? { appliesTo: [pick(["src/a.ts", "src", "a.ts", "lib/new.ts"])] } : {}),
      };
      history.write("record Knowledge", ({ store }) => store.recordKnowledge(input, "agent"));
    },
  ],
  [
    2,
    (history) =>
      history.withOne("knowledge", (knowledgeId) => {
        const { pick, some } = history.random;
        const input = {
          knowledgeId,
          title: history.text(3),
          body: history.text(4),
          references: some(2, () => pick(FILES)),
          status: pick(["active", "archived"]),
        };
        history.write("correct or archive Knowledge", ({ store, db }) => {
          const { root } = db
            .prepare(
              "SELECT root_path AS root FROM projects WHERE id = (SELECT project_id FROM knowledge WHERE id = ?)",
            )
            .get(knowledgeId);
          return store.updateKnowledge({ projectRoot: root, ...input }, "agent");
        });
      }),
  ],
  [
    3,
    (history) =>
      history.withOne("sessions", (sessionId) => {
        const changedFilesMode = history.random.pick(["replace", "merge"]);
        const input = {
          sessionId,
          changedFiles: history.files(),
          changedFilesMode,
          changedFileChanges: history.changes(),
        };
        history.write("correct files", ({ store }) => store.updateSessionMetadata(input));
      }),
  ],
  [
    2,
    (history) =>
      history.withOne("sessions", (sessionId) => {
        const title = history.text(4);
        history.write("correct title", ({ store }) => store.updateSessionTitle({ sessionId, title }));
      }),
  ],
  [
    1,
    (history) =>
      history.withOne("sessions", (sessionId) => {
        const input = { sessionId, idempotencyKey: `u${(history.serial += 1)}`, summary: history.text(4) };
        history.write("correct summary", ({ store }) => store.updateSessionSummary(input));
      }),
  ],
  [
    2,
    (history) =>
      history.withOne("sessions", (sessionId) => {
        const completedAt = history.random.pick(TIMES);
        history.write("move in time", ({ store }) => store.updateSessionMetadata({ sessionId, completedAt }));
      }),
  ],
  ...[true, false].map(
    (voided) =>
      /** @type {[number, (history: History) => void]} */ ([
        voided ? 3 : 2,
        (history) =>
          history.withOne(
            "sessions",
            (sessionId) =>
              history.write(voided ? "void" : "restore", ({ store }) =>
                store.setSessionVoid({ sessionId, voided, reason: "x" }),
              ),
            `voided_at IS ${voided ? "NULL" : "NOT NULL"}`,
          ),
      ]),
  ),
  [
    1,
    (history) =>
      history.withOne(
        "sessions",
        (id) => history.write("delete a Session", ({ store }) => store.deleteSession(id)),
        "voided_at IS NOT NULL",
      ),
  ],
  [
    1,
    (history) => {
      const target = history.random.pick(history.projects).id;
      history.withOne("sessions", (id) =>
        history.write("move to another project", ({ db }) => {
          db.exec("PRAGMA foreign_keys = OFF");
          db.prepare("UPDATE sessions SET project_id = ? WHERE id = ?").run(target, id);
          db.exec("PRAGMA foreign_keys = ON");
        }),
      );
    },
  ],
  [
    1,
    (history) => {
      const [{ id }, name] = [
        history.random.pick(history.projects),
        history.random.pick(["src", "alpha", `n${(history.serial += 1)}`]),
      ];
      history.write("rename a project", ({ store }) => store.updateProject(id, { name }));
    },
  ],
  [
    1,
    (history) => {
      const [{ id }, status] = [
        history.random.pick(history.projects),
        history.random.pick(["tracked", "tracked", "paused"]),
      ];
      history.write("pause or track a project", ({ store }) => store.updateProject(id, { status }));
    },
  ],
  [
    1,
    (history) => {
      if (history.projects.length < 3) return history.addProject();
      const [{ id }] = history.projects.splice(history.random.next(history.projects.length), 1);
      history.write("delete a project", ({ store }) => store.deleteProject(id, store.getProjectById(id).name));
    },
  ],
  [
    1,
    (history) => {
      const elsewhere = join(history.directory, "elsewhere");
      const inputs = [history.session(elsewhere), history.session(elsewhere)];
      const { root } = history.random.pick(history.projects);
      history.write(
        "import",
        (side) =>
          side.store.importProjectData({
            bundle: bundleOf(side, elsewhere, inputs),
            remap: [{ from: elsewhere, to: root }],
            strategy: "newer-wins",
          }).additions,
      );
    },
  ],
  [
    1,
    (history) => {
      const at = history.random.next(history.projectionCount());
      history.write("start a rebuild", ({ build, db }) => build.reset(db, build.projections[at]));
    },
  ],
  [
    1,
    (history) => {
      const [at, whole] = [history.random.next(history.projectionCount()), history.random.next(5)];
      history.write("fail inside a slice", ({ build, db }) => failSlice(build, db, build.projections[at], whole));
    },
  ],
  [1, (history) => history.write("kill and reopen", killAndReopen)],
  [
    1,
    (history) =>
      history.withOne("sessions", (id) => {
        const text = history.text(3);
        history.write(
          "raw event",
          ({ db }) => db.prepare("UPDATE work_events SET summary = ? WHERE session_id = ?").run(text, id).changes,
        );
      }),
  ],
  [1, (history) => setSession(history, "verification_json", history.random.pick(VERIFICATIONS))],
  [1, (history) => setSession(history, "summary", "")],
];

/** A slice that stops after `whole` differences: all of it is rolled back. */
function failSlice(
  /** @type {import("./build.mjs").Build} */ build,
  /** @type {any} */ db,
  /** @type {any} */ projection,
  /** @type {number} */ whole,
) {
  let left = whole;
  const broken = {
    ...projection,
    onDifference(/** @type {unknown[]} */ ...given) {
      projection.onDifference?.(...given);
      if ((left -= 1) < 0) throw new Error("planted");
    },
  };
  try {
    build.runProjectionSlice(db, broken, "changes", { maxEntities: 5 });
  } catch (error) {
    if (/** @type {Error} */ (error).message !== "planted") throw error;
  }
}

const { values: options } = parseArgs({
  options: {
    old: { type: "string" },
    new: { type: "string", default: join(import.meta.dirname, "../../../..") },
    seed: { type: "string", default: "1" },
    histories: { type: "string", default: "4" },
    steps: { type: "string", default: "150" },
  },
});
if (!options.old) throw new Error("--old=<root of a built checkout to compare with> is required.");
pinWorld();
const builds = [await loadBuild(options.new), await loadBuild(options.old)];
const started = performance.now();
const [counts, differences] = [/** @type {Record<string, number>} */ ({}), /** @type {object[]} */ ([])];
let compared = 0;
for (let at = 0; at < Number(options.histories); at += 1) {
  const directory = mkdtempSync(join(existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), "wi-histories-"));
  const history = new History(builds, directory, Number(options.seed) + at);
  try {
    history.run(Number(options.steps));
  } finally {
    history.close();
    rmSync(directory, { recursive: true, force: true });
  }
  compared += history.compared;
  differences.push(...history.differences);
  for (const [kind, count] of Object.entries(history.counts)) counts[kind] = (counts[kind] ?? 0) + count;
}
const seconds = Math.round((performance.now() - started) / 1000);
console.log(JSON.stringify({ compared, differences: differences.length, seconds, counts }));
for (const difference of differences.slice(0, 10)) console.log(JSON.stringify(difference));
if (compared === 0) console.error("No history reached a comparison, so nothing is known to be equal.");
process.exitCode = compared === 0 || differences.length > 0 ? 1 : 0;
