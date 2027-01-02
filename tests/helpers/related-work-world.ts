// Random histories of a small product store, asked after every step for the related work of a few Sessions (#659). An
// answer that says it is whole must be the one the facts give; one given while the path index is behind may miss
// Sessions, but what it holds must be right.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { randomFrom } from "./random-text.js";
import { relatedWorkTruth } from "./related-work-truth.js";
import { closeStore, openStore, settle, slice, type Opened } from "./session-paths-world.js";
import { setProjectRoot } from "./project-rows.js";

const FILES = [
  ...["src/a.ts", "SRC/a.ts", "src/b.ts", "src/lib/c.ts", "src", "src.ts", "src-old/a.ts", "a.ts", "a.ts.map", "b"],
  ...["caf\u00e9.ts", "cafe\u0301.ts", "J\u030c.ts", "\u01f0.ts", "\u0130.ts", "\u6587/x.ts", "\u6587", "\u03a3.ts"],
  ...["src//a.ts", "././src/b.ts", "/abs/a.ts", "C:\\w\\a.ts", ".", "x\ud800.ts", "a b.ts", "\u00c5.ts", "\u212b.ts"],
];
const BEFORE = ["", "", "", "", "./", " ", "\u3000", "\t./"];
const AFTER = [
  "",
  "",
  "",
  "",
  "/",
  "//",
  ":12",
  ":3:4",
  "#L5",
  "#L5-L9/x",
  "/#l7",
  "/:9",
  "/.:12",
  "/. ",
  " ",
  "\u00a0",
  "/ ",
  " #L2",
  "-x",
  "#x",
  ":z",
];
const NAMES = ["Orchard", "orchard", "src", "caf\u00e9", "Cafe\u0301", "a b", "\u0130x"];

const instant = (n: number): string => new Date(Date.UTC(2026, 0, 1 + (n % 3), 0, n % 4)).toISOString();

class RelatedHistory {
  readonly counts: Record<string, number> = {};
  private readonly next: (bound: number) => number;
  private readonly opened: Opened = openStore();
  private readonly projects: Array<{ id: string; root: string }> = [];
  private serial = 0;

  constructor(seed: number) {
    this.next = randomFrom(seed);
    for (const name of ["one", "two"]) {
      const root = join(this.opened.directory, name);
      mkdirSync(root);
      const { id } = this.opened.store.addProject(name, root);
      this.opened.store.updateProject(id, { status: "tracked" });
      this.projects.push({ id, root });
    }
    for (let i = 0; i < 7; i += 1) this.finalize();
    if (this.next(8) > 0) settle(this.db, SESSION_PATHS);
  }

  step(): void {
    const steps = this.steps();
    const [kind, act] = steps[this.next(steps.length)]!;
    if (act() !== false) this.count(kind);
    if (this.next(4) === 0) slice(this.db, SESSION_PATHS, this.pick(["changes", "walk"] as const), 1 + this.next(4));
    if (this.next(5) > 0) return this.compare();
    const writer = new DatabaseSync(join(this.opened.directory, "w.sqlite"));
    try {
      writer.exec("BEGIN IMMEDIATE");
      this.count("asked under a write lock");
      this.compare();
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  }

  finish(): void {
    settle(this.db, SESSION_PATHS);
    this.compare();
  }

  close(): void {
    closeStore(this.opened);
  }

  private get db(): DatabaseSync {
    return this.opened.db;
  }

  private count(kind: string): void {
    this.counts[kind] = (this.counts[kind] ?? 0) + 1;
  }

  private pick<T>(list: readonly T[]): T {
    return list[this.next(list.length)]!;
  }

  private path(): string {
    const project = this.db.prepare("SELECT name, root_path FROM projects WHERE id = ?").get(this.projects[0]!.id)!;
    const below = this.pick(["", "", "", "", `${project.name}/`, `${project.root_path}/`, `${project.name}//`]);
    const written = `${this.pick(BEFORE)}${below}${this.pick(FILES)}${this.pick(AFTER)}`;
    return this.pick([written, written, written, written.toUpperCase(), written.replaceAll("/", "\\")]);
  }

  /** Few files for most Sessions, so that several share; at times more than a related Session may list. */
  private files(): string[] {
    const count = this.pick([0, 1, 1, 2, 3, 4, 6, 19, 20, 21]);
    const plain = this.next(2) === 0;
    return Array.from({ length: count }, (_, i) =>
      count > 18 && i > 4 ? `many/${i}.ts` : plain ? FILES[this.next(5)]! : this.path(),
    );
  }

  /** Its paths are written as an import or an older version may have left them: the product's own writer refuses many. */
  private finalize(): void {
    const result = this.opened.store.finalizeSession({
      projectRoot: this.projects[this.next(6) === 0 ? 1 : 0]!.root,
      idempotencyKey: `k${(this.serial += 1)}`,
      title: `t${this.serial}`,
      summary: "s",
      completedAt: instant(this.next(12)),
      ...(this.next(8) === 0 ? {} : { changedFiles: [] }),
    });
    if (result.outcome !== "finalized") return;
    const files = JSON.stringify(this.files());
    this.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(files, result.session.id);
  }

  private write(column: string, value: string | number): unknown {
    return this.onSession((id) => this.db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, id));
  }

  private onSession(act: (id: string) => unknown, where = "1"): unknown {
    // By the key and not the random id, so that a seed is one history.
    const ids = this.db.prepare(`SELECT id FROM sessions WHERE ${where} ORDER BY idempotency_key`).all() as Array<{
      id: string;
    }>;
    return ids.length > 0 && act(this.pick(ids).id);
  }

  private steps(): Array<readonly [kind: string, act: () => unknown]> {
    const { store } = this.opened;
    const voided = (id: string, value: boolean) => store.setSessionVoid({ sessionId: id, voided: value, reason: "x" });
    const link = (linked: boolean) => () =>
      this.onSession((a) =>
        this.onSession(
          (b) =>
            a !== b && store.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked }, "web"),
          `project_id = (SELECT project_id FROM sessions WHERE id = '${a}')`,
        ),
      );
    const project = (column: string, value: string) =>
      this.db.prepare(`UPDATE projects SET ${column} = ? WHERE id = ?`).run(value, this.projects[0]!.id);
    return [
      ["add", () => this.finalize()],
      ["add", () => this.finalize()],
      ["files", () => this.write("changed_files_json", JSON.stringify(this.files()))],
      ["files", () => this.write("changed_files_json", JSON.stringify(this.files()))],
      [
        "odd files",
        () =>
          this.write(
            "changed_files_json",
            this.pick(["null", "[", "{}", '[7,"src/a.ts"]', '["x\\u0000y","src/a.ts"]']),
          ),
      ],
      ["confirm", () => this.write("changed_files_confirmed", this.next(3) === 0 ? 0 : 1)],
      ["void", () => this.onSession((id) => voided(id, true), "voided_at IS NULL")],
      ["restore", () => this.onSession((id) => voided(id, false), "voided_at IS NOT NULL")],
      ["retime", () => this.write("completed_at", instant(this.next(12)))],
      ["link", link(true)],
      ["link", link(true)],
      ["unlink", link(false)],
      ["delete", () => this.onSession((id) => store.deleteSession(id), "voided_at IS NOT NULL")],
      ["rename project", () => project("name", this.pick(NAMES))],
      [
        "move root",
        () => {
          const root = this.pick(["/srv/one", "C:\\Work\\One\\", "/", "/caf\u00e9/X"]);
          setProjectRoot(this.db, root, { id: this.projects[0]!.id, form: "as-written" });
        },
      ],
      [
        "pause",
        () => store.updateProject(this.projects[0]!.id, { status: this.pick(["paused", "tracked", "tracked"]) }),
      ],
      [
        "move",
        () => {
          this.db.exec("PRAGMA foreign_keys = OFF");
          this.write("project_id", this.pick(this.projects).id);
          this.db.exec("PRAGMA foreign_keys = ON");
        },
      ],
      ["build again", () => runImmediateTransaction(this.db, () => resetProjection(this.db, SESSION_PATHS))],
    ];
  }

  private compare(): void {
    const ids = (
      this.db.prepare("SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY id").all() as Array<{ id: string }>
    ).map(({ id }) => id);
    for (const id of ids) {
      const answer = this.opened.store.getRelatedWork(id);
      const truth = relatedWorkTruth(this.db, id);
      const given = answer.items.map((item) => ({ id: item.id, count: item.sharedCount, paths: item.sharedPaths }));
      assert.equal(answer.state, truth ? "ready" : "unavailable", `${id} ${answer.reason}`);
      if (!truth) continue;
      if (answer.coverage.partial) {
        this.count("partial");
        for (const item of given) this.checkItem(id, item);
        continue;
      }
      this.count("whole");
      if (truth.length > 0) this.count("whole with items");
      if (truth.length === 5) this.count("whole with five");
      const wanted = truth.map(({ id: other, shared }) => ({
        id: other,
        count: shared.length,
        paths: shared.slice(0, 3).map((path) => (path.length > 240 ? `${path.slice(0, 239)}…` : path)),
      }));
      assert.deepEqual(given, wanted, id);
    }
  }

  private checkItem(id: string, item: { id: string; count: number }): void {
    const only = relatedWorkTruth(this.db, id, item.id);
    assert.deepEqual(
      only?.map(({ shared }) => shared.length),
      [item.count],
    );
  }
}

/** `count` histories from `first`, each of `steps` changes; how often each kind of step and answer came up. */
export function runRelatedHistories(first: number, count: number, steps: number): Record<string, number> {
  const totals: Record<string, number> = {};
  for (let seed = first; seed < first + count; seed += 1) {
    const history = new RelatedHistory(seed);
    try {
      for (let i = 0; i < steps; i += 1) history.step();
      history.finish();
    } catch (error) {
      throw new Error(`history ${seed}`, { cause: error });
    } finally {
      history.close();
    }
    for (const [kind, n] of Object.entries(history.counts)) totals[kind] = (totals[kind] ?? 0) + n;
  }
  return totals;
}
