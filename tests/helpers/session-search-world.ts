// Random histories of a small product store, asked after every step for lists with words to search (#659). Each answer
// (total, members in order, every page, the walk by cursor, the neighbours of a Session) must be the one a plain test of
// every Session's text gives, whatever the index has applied by then.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  projectionStanding,
  resetProjection,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import type { SessionListQuery } from "../../packages/storage/src/session-repository.js";
import { randomFrom } from "./random-text.js";
import { closeStore, openStore, settle, slice, type Opened } from "./session-paths-world.js";
import { assertTextIndexMatchesFacts, searchedValues, sessionFacts } from "./session-text-truth.js";

/** A list's words as typed, and the words they are read as. */
interface Query {
  readonly q: string;
  readonly words: readonly string[];
}

const PIECES = [
  "timezone",
  "Zone",
  "時區",
  "時",
  "區域時間",
  "src/Lib/a.ts",
  "src/a.ts",
  "50%",
  "a_b",
  '"quoted"',
  "a*b",
  "**",
  "caf\u00e9",
  "cafe\u0301",
  "\u212aelvin",
  "\u0130x",
  "ΑΣ",
  "\u{1F333}",
  "\u{20000}字",
  "\u{10ffff}",
  "\u0001x",
  "tab\there",
  "\ufffd",
  "\uffffz",
  "end",
  "start",
  "zz",
  "z",
] as const;

const QUERIES: readonly Query[] = [
  ...[
    "zone",
    "timezone",
    "ab",
    "時",
    "時區",
    "區域",
    "字",
    "src/",
    "lib/a",
    "/a.ts",
    "%",
    "50%",
    "_",
    "a_b",
    "*",
    "a*b",
  ],
  ...["**", "zz", "z", "caf\u00e9", "cafe\u0301", "e\u0301", "kelvin", "\u{1F333}", "\u{20000}"],
  ...["\u{20000}字", "\u{10ffff}", "\u{10ffff}z", "\u0001", "\u0001x", "\ufffd", "\uffffz", "endstart", "nothing"],
]
  .map((word): Query => ({ q: word, words: [word] }))
  .concat([
    { q: "ZONE", words: ["zone"] },
    { q: "\u212aelvin", words: ["kelvin"] },
    { q: "SRC/LIB", words: ["src/lib"] },
    { q: '"', words: [] },
    { q: 'quoted"', words: ["quoted"] },
    { q: "\u0130X", words: ["i\u0307x"] },
    { q: "ας", words: ["ας"] },
    { q: '"end start"', words: ["end start"] },
    { q: "zone 時", words: ["zone", "時"] },
    { q: "zone z", words: ["zone", "z"] },
    { q: "時 ab", words: ["時", "ab"] },
    { q: "src/ zone zz", words: ["src/", "zone", "zz"] },
    { q: "zone \u0001x", words: ["zone", "\u0001x"] },
  ]);

/** Few enough minutes that several Sessions share one, some of them the same instant. */
const instant = (n: number): string => new Date(Date.UTC(2026, 0, 1 + (n % 3), 0, n % 2, n % 5, n % 7)).toISOString();

/** A completion time before 1970, whose week and rowid are negative. */
const FAR = "1901-05-05T00:00:00.000Z";
const LONG = "timezone ".repeat(470_000);

interface Filter {
  readonly options: SessionListQuery;
  accepts(session: Fact): boolean;
}
type Fact = ReturnType<typeof sessionFacts>[number] & { values: string[]; status: unknown; tracked: boolean };

const newestFirst = (a: Fact, b: Fact): number =>
  a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1;

const holds = (session: Fact, { words }: Query): boolean =>
  words.every((word) => session.values.some((value) => value.includes(word)));

/** A list by cursor leaves out the text of a Session over the size cap; the other lists read every one. */
const listedByCursor = (session: Fact, query: Query): boolean =>
  holds(session, query) && (query.words.length === 0 || session.summary !== LONG);

class SearchHistory {
  readonly counts: Record<string, number> = {};
  checks = 0;
  private readonly next: (bound: number) => number;
  private opened: Opened = openStore();
  private readonly projects: Array<{ id: string; root: string; name: string }> = [];
  private serial = 0;

  constructor(seed: number) {
    this.next = randomFrom(seed);
    this.addProject();
    this.addProject();
    for (let i = 0; i < 4; i += 1) this.finalize();
    if (this.next(4) > 0) settle(this.db, SESSION_TEXT);
  }

  /** One change, some or none of the projection's work, then the answers. */
  step(): void {
    this.change();
    this.compare();
  }

  private change(): void {
    const steps = this.steps();
    const [kind, act] = steps[this.next(steps.length)]!;
    if (act() !== false) this.count(kind);
    for (let slices = this.next(3); slices > 0; slices -= 1) {
      slice(this.db, SESSION_TEXT, this.pick(["changes", "walk"] as const), 1 + this.next(4));
    }
  }

  /**
   * A walk by cursor with a change between its pages: a Session that no change touched is met once if it matches, never
   * if it does not, and the pages stay in display order.
   */
  walkWhileWriting(): void {
    for (const project of this.projects) this.store.updateProject(project.id, { status: "tracked" });
    const query = this.pick(QUERIES.filter(({ words }) => words.length > 0));
    const { options, accepts } = this.filter();
    const matching = (): Map<string, string> =>
      new Map(
        this.facts().map((session) => [
          session.id,
          `${session.completed_at} ${accepts(session) && listedByCursor(session, query)}`,
        ]),
      );
    const steady = matching();
    const met: Array<{ id: string; at: string }> = [];
    let cursor: string | undefined;
    do {
      const answer = this.store.listSessionsByCursor(
        { ...options, query: query.q },
        { limit: 1 + this.next(2), ...(cursor ? { cursor } : {}) },
      );
      if (answer.outcome !== "sessions") assert.fail(JSON.stringify(answer));
      met.push(...answer.items.map(({ id, completedAt }) => ({ id, at: completedAt })));
      cursor = "nextCursor" in answer.completeness ? answer.completeness.nextCursor : undefined;
      if (!cursor) break;
      this.change();
      const now = matching();
      for (const [id, state] of steady) if (now.get(id) !== state) steady.delete(id);
      this.count("walk continued");
    } while (cursor);
    for (const [id, state] of steady) {
      const wanted = state.endsWith("true") ? 1 : 0;
      assert.equal(met.filter((session) => session.id === id).length, wanted, `${JSON.stringify(query)} ${id}`);
    }
    assert.deepEqual(
      met.map(({ at }) => at),
      met.map(({ at }) => at).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0)),
    );
  }

  /** Settled, the index is the one a build from the facts leaves, whatever order it was made in. */
  finish(): void {
    settle(this.db, SESSION_TEXT, 3);
    assertTextIndexMatchesFacts(this.db);
    this.compare();
  }

  close(): void {
    closeStore(this.opened);
  }

  private get db(): DatabaseSync {
    return this.opened.db;
  }

  private get store(): WorkIntelligenceStore {
    return this.opened.store;
  }

  private count(kind: string): void {
    this.counts[kind] = (this.counts[kind] ?? 0) + 1;
  }

  private pick<T>(list: readonly T[]): T {
    return list[this.next(list.length)]!;
  }

  private text(): string {
    return Array.from({ length: 1 + this.next(3) }, () => this.pick(PIECES)).join(this.pick([" ", "", "-"]));
  }

  private addProject(): void {
    const name = `p${(this.serial += 1)}`;
    const root = join(this.opened.directory, name);
    mkdirSync(root);
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects.push({ id, root, name });
  }

  private finalize(store = this.store, root = this.pick(this.projects).root): string | false {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `k${(this.serial += 1)}`,
      title: this.text(),
      summary: this.text(),
      completedAt: instant(this.next(40)),
      changedFiles: this.next(2) ? [this.pick(["src/Lib/a.ts", "src/a.ts", "時區/b.ts"])] : [],
      workSummary: { outcomes: [this.text()], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: this.pick(["passed", "failed", "in_progress"] as const) },
    });
    return result.outcome === "finalized" && result.session.id;
  }

  private onSession(act: (id: string) => unknown, where = "1"): unknown {
    const ids = this.db.prepare(`SELECT id FROM sessions WHERE ${where} ORDER BY id`).all() as Array<{ id: string }>;
    return ids.length > 0 && act(this.pick(ids).id);
  }

  private import(): void {
    const other = openStore();
    try {
      const root = join(other.directory, "elsewhere");
      mkdirSync(root);
      const { id } = other.store.addProject("elsewhere", root);
      other.store.updateProject(id, { status: "tracked" });
      this.finalize(other.store, root);
      this.finalize(other.store, root);
      this.store.importProjectData({
        bundle: JSON.parse(JSON.stringify(other.store.exportProjectData({ projectIds: [id] }))),
        remap: [{ from: root, to: this.pick(this.projects).root }],
        strategy: "newer-wins",
      });
    } finally {
      closeStore(other);
    }
  }

  private write(id: string, column: string, value: string): void {
    this.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, id);
  }

  private steps(): Array<readonly [kind: string, act: () => unknown]> {
    const { store } = this;
    const voided = (id: string, value: boolean) => store.setSessionVoid({ sessionId: id, voided: value, reason: "x" });
    return [
      ["add", () => this.finalize()],
      ["add", () => this.finalize()],
      ["title", () => this.onSession((id) => store.updateSessionTitle({ sessionId: id, title: this.text() }))],
      [
        "summary",
        () =>
          this.onSession((id) =>
            store.updateSessionSummary({
              sessionId: id,
              idempotencyKey: `u${(this.serial += 1)}`,
              summary: this.text(),
            }),
          ),
      ],
      ["void", () => this.onSession((id) => voided(id, true), "voided_at IS NULL")],
      ["restore", () => this.onSession((id) => voided(id, false), "voided_at IS NOT NULL")],
      [
        "retime",
        () =>
          this.onSession((id) => store.updateSessionMetadata({ sessionId: id, completedAt: instant(this.next(40)) })),
      ],
      ["far time", () => this.onSession((id) => this.write(id, "completed_at", FAR))],
      [
        "move",
        () =>
          this.onSession((id) => {
            this.db.exec("PRAGMA foreign_keys = OFF");
            this.write(id, "project_id", this.pick(this.projects).id);
            this.db.exec("PRAGMA foreign_keys = ON");
          }),
      ],
      ["import", () => (this.next(3) === 0 ? this.import() : false)],
      ["delete", () => this.onSession((id) => store.deleteSession(id), "voided_at IS NOT NULL")],
      [
        "pause",
        () => store.updateProject(this.pick(this.projects).id, { status: this.pick(["paused", "tracked"] as const) }),
      ],
      ["raw text", () => this.onSession((id) => this.write(id, "summary", `${this.text()}\0${this.text()}`))],
      ["bad json", () => this.onSession((id) => this.write(id, "work_summary_json", "{"))],
      [
        "event",
        () =>
          this.onSession((id) =>
            this.db
              .prepare(
                `INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES (?, ?, 'note', ?, ?)`,
              )
              .run(`e${(this.serial += 1)}`, id, this.text(), instant(this.next(40))),
          ),
      ],
      ["oversized", () => (this.next(6) === 0 ? this.onSession((id) => this.write(id, "summary", LONG)) : false)],
      ["build again", () => runImmediateTransaction(this.db, () => resetProjection(this.db, SESSION_TEXT))],
      ["interrupted slice", () => this.interrupted()],
      [
        "reopen",
        () => {
          store.close();
          this.opened = openStore(this.opened.directory);
        },
      ],
    ];
  }

  /** A slice stopped between two writes: all of it is rolled back. */
  private interrupted(): void {
    const broken: ProjectionDefinition = {
      ...SESSION_TEXT,
      onDifference: (...given) => {
        SESSION_TEXT.onDifference!(...given);
        throw new Error("planted stop");
      },
    };
    try {
      runProjectionSlice(this.db, broken, this.pick(["changes", "walk"] as const), { maxEntities: 5 });
    } catch (error) {
      if ((error as Error).message !== "planted stop") throw error;
    }
  }

  private filter(): Filter {
    const project = this.pick(this.projects);
    const day = 1 + this.next(3);
    const date = `2026-01-0${day}`;
    return this.pick<Filter>([
      { options: {}, accepts: (s) => s.voided_at === null },
      { options: { voided: "include" }, accepts: () => true },
      { options: { voided: "only" }, accepts: (s) => s.voided_at !== null },
      { options: { trackedOnly: true }, accepts: (s) => s.voided_at === null && s.tracked },
      { options: { projectId: project.id }, accepts: (s) => s.voided_at === null && s.project_id === project.id },
      {
        options: { from: date, to: date, timeZone: "UTC", voided: "include" },
        accepts: (s) => s.completed_at.startsWith(date),
      },
      { options: { from: date, timeZone: "UTC" }, accepts: (s) => s.voided_at === null && s.completed_at >= date },
      { options: { inProgress: "exclude" }, accepts: (s) => s.voided_at === null && s.status !== "in_progress" },
      { options: { verification: "failed" }, accepts: (s) => s.voided_at === null && s.status === "failed" },
    ]);
  }

  /** The way the answer is asked for: the store itself, a read-only one, or while another connection holds the lock. */
  private compare(): void {
    const standing = projectionStanding(this.db, { projection: SESSION_TEXT });
    this.count(!standing || standing.building ? "asked unbuilt" : standing.behind ? "asked behind" : "asked current");
    const way = this.next(6);
    if (way === 0) {
      const store = new WorkIntelligenceStore(join(this.opened.directory, "w.sqlite"), {
        mode: "read-only",
        expectedSchemaVersion: LATEST_SCHEMA_VERSION,
      });
      try {
        this.count("asked read-only");
        this.compareOn(store);
      } finally {
        store.close();
      }
    } else if (way === 1) {
      const writer = new DatabaseSync(join(this.opened.directory, "w.sqlite"));
      try {
        writer.exec("BEGIN IMMEDIATE");
        this.count("asked under a write lock");
        this.compareOn(this.store);
      } finally {
        writer.exec("ROLLBACK");
        writer.close();
      }
    } else this.compareOn(this.store);
  }

  /** Every Session with what the filters read, newest first. */
  private facts(): Fact[] {
    const statuses = new Map(
      (
        this.db.prepare("SELECT id, verification_json AS v FROM sessions").all() as Array<{ id: string; v: string }>
      ).map(({ id, v }) => [id, (JSON.parse(v ?? "null") as { status?: unknown } | null)?.status]),
    );
    const tracked = new Set(
      this.db
        .prepare("SELECT id FROM projects WHERE status = 'tracked'")
        .all()
        .map(({ id }) => id),
    );
    return sessionFacts(this.db)
      .map((session): Fact => ({
        ...session,
        values: searchedValues(this.db, session),
        status: statuses.get(session.id),
        tracked: tracked.has(session.project_id),
      }))
      .sort(newestFirst);
  }

  private compareOn(store: WorkIntelligenceStore): void {
    const facts = this.facts();
    for (let asked = 0; asked < 3; asked += 1) {
      const query = this.pick(QUERIES);
      const { options, accepts } = this.filter();
      const matches = facts.filter((session) => accepts(session) && holds(session, query));
      const wanted = matches.map(({ id }) => id);
      const byCursor = matches.filter((session) => listedByCursor(session, query)).map(({ id }) => id);
      const label = JSON.stringify({ q: query.q, options });
      this.checkAnswers(store, { ...options, query: query.q }, { wanted, byCursor }, facts, label);
      this.checks += 1;
      if (wanted.length > 0 && query.words.length > 0) this.count("asked with matches");
    }
  }

  private checkAnswers(
    store: WorkIntelligenceStore,
    query: SessionListQuery,
    { wanted, byCursor }: { wanted: readonly string[]; byCursor: readonly string[] },
    facts: readonly Fact[],
    label: string,
  ): void {
    const pageSize = 1 + this.next(3);
    const paged: string[] = [];
    for (let page = 1; page === 1 || paged.length < wanted.length; page += 1) {
      const answer = store.listSessionsPage({ ...query, page, pageSize });
      assert.equal(answer.outcome, "sessions", label);
      if (answer.outcome !== "sessions") return;
      assert.equal(answer.pageInfo.total, wanted.length, `${label} total`);
      const ids = answer.items.map(({ id }) => id);
      assert.deepEqual(ids, wanted.slice((page - 1) * pageSize, page * pageSize), `${label} page ${page}`);
      if (ids.length === 0) break;
      paged.push(...ids);
    }
    const walked: string[] = [];
    let cursor: string | undefined;
    do {
      const answer = store.listSessionsByCursor(query, { limit: pageSize, ...(cursor ? { cursor } : {}) });
      assert.equal(answer.outcome, "sessions", label);
      if (answer.outcome !== "sessions") return;
      walked.push(...answer.items.map(({ id }) => id));
      cursor = "nextCursor" in answer.completeness ? answer.completeness.nextCursor : undefined;
    } while (cursor);
    assert.deepEqual(walked, byCursor, `${label} by cursor`);
    if (facts.length === 0) return;
    const { id } = this.pick(facts);
    const at = wanted.indexOf(id);
    const beside = store.getAdjacentSessions({ ...query, sessionId: id });
    if (beside.outcome !== "adjacent") assert.equal(at, -1, `${label} ${id} is listed`);
    else {
      assert.deepEqual(
        [beside.previousId, beside.nextId, beside.position, beside.total],
        [wanted[at - 1] ?? null, wanted[at + 1] ?? null, at + 1, wanted.length],
        `${label} beside ${id}`,
      );
    }
  }
}

/** `count` histories from `first`, each of `steps` changes. */
export function runSearchHistories(first: number, count: number, steps: number) {
  const totals: Record<string, number> = {};
  let checks = 0;
  for (let seed = first; seed < first + count; seed += 1) {
    const history = new SearchHistory(seed);
    try {
      for (let i = 0; i < steps; i += 1) history.step();
      history.walkWhileWriting();
      history.finish();
    } catch (error) {
      throw new Error(`history ${seed}`, { cause: error });
    } finally {
      history.close();
    }
    checks += history.checks;
    for (const [kind, n] of Object.entries(history.counts)) totals[kind] = (totals[kind] ?? 0) + n;
  }
  return { checks, totals };
}
