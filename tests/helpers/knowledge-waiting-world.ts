// What each Knowledge waits for (#659): the truth, read plainly from the facts, and random histories over the product's
// own writers. Whenever the path projection is current, `knowledge_waiting` must equal the truth.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  isProjectionCurrent,
  resetProjection,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { isRepositoryRelativePath } from "../../packages/schema/src/repository-path.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { fileKeyTruth } from "./file-key-truth.js";
import { referenceGlobMatches } from "./glob-reference.js";
import { all, run } from "./projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "./session-paths-world.js";
import { importChoosing } from "./import-choices.js";

export interface Waiting {
  knowledge_id: string;
  project_id: string;
  walk_seq: number;
  reason: number | null;
  at: number | null;
  latest_at: number | null;
  latest_walk_seq: number | null;
  latest_session_id: string | null;
  previous_at: number | null;
  previous_walk_seq: number | null;
  previous_session_id: string | null;
}

interface SessionFact {
  id: string;
  project_id: string;
  completed_at: string;
  walk_seq: number;
  voided_at: string | null;
  verification_json: string | null;
  names: string[];
}

interface ReportFact {
  knowledge_id: string;
  session_id: string | null;
  kind: string;
  occurred_at: string;
  reversed_at: string | null;
  seen_json: string | null;
}

/** Whole segments of the path anywhere in it, or the path is the pattern's own tail; a glob covers the whole path. */
function covers(pattern: string, path: string): boolean {
  if (/[*?]/.test(pattern)) return referenceGlobMatches(pattern, path);
  return `/${path}/`.includes(`/${pattern}/`) || (path !== "" && `/${pattern}`.endsWith(`/${path}`));
}

/** The latest confirmation and the latest contradiction that stands, from the reports of one Knowledge. */
function answersOf(reports: readonly ReportFact[], sessions: ReadonlyMap<string, SessionFact>) {
  const valid = reports.flatMap((report) => {
    const session = report.session_id === null ? undefined : sessions.get(report.session_id);
    if (report.reversed_at !== null || (report.session_id !== null && (!session || session.voided_at !== null)))
      return [];
    return [{ ...report, time: session?.completed_at ?? report.occurred_at }];
  });
  const saysBoth = (id: string | null) =>
    id !== null && new Set(valid.filter((report) => report.session_id === id).map(({ kind }) => kind)).size > 1;
  const confirming = valid.filter(({ kind, session_id }) => kind !== "contradicted" && !saysBoth(session_id));
  const uses = confirming.filter(({ seen_json }) => seen_json === null);
  const seen = new Set(
    valid.flatMap(({ session_id, seen_json }) =>
      session_id === null && seen_json !== null ? (JSON.parse(seen_json) as string[]) : [],
    ),
  );
  const last = (list: ReadonlyArray<{ time: string }>) =>
    list
      .map(({ time }) => time)
      .sort()
      .at(-1);
  const used = last(uses) ?? "";
  return {
    confirmedAt: last(confirming),
    doubtedAt: last(
      valid.filter(({ kind, session_id, time }) => kind === "contradicted" && !seen.has(session_id!) && time > used),
    ),
  };
}

/** O(Knowledge x Sessions x files): no index, no bound, nothing shared with the product. */
export function waitingTruth(db: DatabaseSync): Waiting[] {
  return waitingTruths(db).map(({ row }) => row);
}

/** What a read says of the record besides its row, which a doubt or the archive hides in it. */
export interface WaitingTruth {
  row: Waiting;
  /** Later work changed what the record covers. */
  stale: boolean;
  sourceState?: "voided" | "verification_failed";
  review?: "contradicted" | "source_voided";
}

export function waitingTruths(db: DatabaseSync): WaitingTruth[] {
  const projects = new Map(
    all<{ id: string; name: string; root_path: string }>(db, "SELECT id, name, root_path FROM projects").map((row) => [
      row.id,
      row,
    ]),
  );
  const sessions = all<SessionFact & { files: string }>(
    db,
    "SELECT id, project_id, completed_at, walk_seq, voided_at, verification_json, changed_files_json AS files FROM sessions",
  ).map((row) => ({ ...row, names: JSON.parse(row.files) as string[] }));
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const reports = all<ReportFact>(db, "SELECT * FROM knowledge_feedback");
  return all<{
    id: string;
    project_id: string;
    session_id: string | null;
    patterns: string;
    walk_seq: number;
    status: string;
    created_at: string;
    marked: string | null;
  }>(
    db,
    `SELECT id, project_id, session_id, applies_to_json AS patterns, walk_seq, status, created_at,
       convention_confirmed_at AS marked
     FROM knowledge ORDER BY id`,
  ).map((k) => {
    const { name, root_path: root } = projects.get(k.project_id)!;
    const patterns = (JSON.parse(k.patterns) as string[])
      .map((text) => fileKeyTruth(text, { name, root }))
      .filter(Boolean);
    const answers = answersOf(
      reports.filter((report) => report.knowledge_id === k.id),
      byId,
    );
    const baseline = answers.confirmedAt && answers.confirmedAt > k.created_at ? answers.confirmedAt : k.created_at;
    const touching = sessions
      .filter((s) => s.project_id === k.project_id && s.voided_at === null && s.id !== k.session_id)
      .filter(({ completed_at: at }) => at > baseline)
      .filter(({ names }) => names.length <= 20)
      .filter(({ names }) =>
        names.some((text) => patterns.some((pattern) => covers(pattern, fileKeyTruth(text, { name, root })))),
      )
      .sort((a, b) => Date.parse(a.completed_at) - Date.parse(b.completed_at) || a.walk_seq - b.walk_seq);
    const latest = touching.at(-1);
    const previous = touching.at(-2);
    const source = k.session_id === null ? undefined : byId.get(k.session_id);
    const failed = source !== undefined && /"status":"failed"/.test(source.verification_json ?? "");
    const sourceState = source?.voided_at ? "voided" : failed ? "verification_failed" : undefined;
    const unsupported = k.status === "active" && sourceState === "voided" && !answers.confirmedAt && !k.marked;
    const review = answers.doubtedAt ? "contradicted" : unsupported ? "source_voided" : undefined;
    const doubtedAt = answers.doubtedAt ?? (unsupported ? source!.voided_at! : undefined);
    const since = k.status !== "active" ? undefined : (doubtedAt ?? latest?.completed_at);
    const row = {
      knowledge_id: k.id,
      project_id: k.project_id,
      walk_seq: k.walk_seq,
      reason: since === undefined ? null : doubtedAt ? 1 : 2,
      at: since === undefined ? null : Date.parse(since),
      latest_at: latest ? Date.parse(latest.completed_at) : null,
      latest_walk_seq: latest?.walk_seq ?? null,
      latest_session_id: latest?.id ?? null,
      previous_at: previous ? Date.parse(previous.completed_at) : null,
      previous_walk_seq: previous?.walk_seq ?? null,
      previous_session_id: previous?.id ?? null,
    };
    return { row, stale: latest !== undefined, sourceState, review };
  });
}

export function waitingHeld(db: DatabaseSync): Waiting[] {
  return all<Waiting>(
    db,
    `SELECT w.knowledge_id, (SELECT id FROM projects WHERE walk_seq = w.project) AS project_id, w.walk_seq, w.reason, w.at,
       w.latest_at, w.latest_walk_seq, (SELECT id FROM sessions WHERE walk_seq = w.latest_walk_seq) AS latest_session_id,
       w.previous_at, w.previous_walk_seq, (SELECT id FROM sessions WHERE walk_seq = w.previous_walk_seq) AS previous_session_id
     FROM knowledge_waiting AS w ORDER BY w.knowledge_id`,
  ).map((row) => ({ ...row }));
}

export function checkWaiting(db: DatabaseSync): void {
  assert.deepStrictEqual(waitingHeld(db), waitingTruth(db));
}

/** Per record: the truth, what the changes left and what a rebuild gives, every stored column of it. */
export function checkRebuilt(db: DatabaseSync, projection: ProjectionDefinition = SESSION_PATHS, units?: number): void {
  settle(db, projection, units);
  checkWaiting(db);
  const rows = () => all(db, "SELECT * FROM knowledge_waiting ORDER BY knowledge_id");
  const kept = rows();
  runImmediateTransaction(db, () => resetProjection(db, projection));
  settle(db, projection, units);
  assert.deepStrictEqual(rows(), kept);
}

function random(seed: number): (n: number) => number {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

const FILES = [
  "src/a.ts",
  "src/b.ts",
  "src/lib/a.ts",
  "SRC/A.ts",
  "lib/src/a.ts",
  "docs/x.md",
  "src/lib",
  "caf\u00e9/a.ts",
  "a.ts",
];
const PATTERNS = [
  "src/a.ts",
  "a.ts",
  "src",
  "src/lib",
  "lib",
  "src/*.ts",
  "**/*.md",
  "src/**",
  "**/a.ts",
  "s?c/b.ts",
  "cafe\u0301",
  "none/**",
  "x.md",
];
const CLOCK = Date.UTC(2026, 0, 1);

/** As an import may hold them: a write takes no absolute one. */
function writePatterns(db: DatabaseSync, id: string, patterns: readonly string[]): unknown {
  return db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(JSON.stringify(patterns), id);
}

/** Two stores apart from `Date.now`: completion times fall before, among and after the records' own times. */
export class WaitingHistory {
  readonly counts: Record<string, number> = {};
  checks = 0;
  private readonly next: (n: number) => number;
  private opened: Opened;
  private readonly projects: Array<{ id: string; name: string; root: string }> = [];
  private serial = 0;

  constructor(
    seed: number,
    private readonly projection: ProjectionDefinition = SESSION_PATHS,
    /** Run whenever the projection is current. */
    private readonly check: (opened: Opened) => void = ({ db }) => checkWaiting(db),
  ) {
    this.next = random(seed);
    this.opened = openStore();
    this.addProject();
    this.addProject();
    for (let i = 0; i < 4; i += 1) this.record();
  }

  run(steps: number): void {
    for (let i = 0; i < steps; i += 1) this.step();
    if (this.next(3) === 0) checkRebuilt(this.db, this.projection, 1 + this.next(9));
    else {
      settle(this.db, this.projection, 1 + this.next(9));
      this.check(this.opened);
    }
    this.checks += 1;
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

  private step(): void {
    const steps = this.steps();
    let ticket = this.next(steps.reduce((sum, [weight]) => sum + weight, 0));
    const [, kind, act] = steps.find(([weight]) => (ticket -= weight) < 0)!;
    if (act() !== false) this.counts[kind] = (this.counts[kind] ?? 0) + 1;
    for (let slices = this.next(3); slices > 0; slices -= 1) {
      slice(this.db, this.projection, this.pick(["changes", "changes", "walk"]), 1 + this.next(3));
    }
    if (isProjectionCurrent(this.db, this.projection)) {
      this.check(this.opened);
      this.checks += 1;
    }
  }

  private pick<T>(list: readonly T[]): T {
    return list[this.next(list.length)]!;
  }

  /** Few instants, on both sides of now: ties and backdated Sessions are common. */
  private instant(): string {
    return new Date((this.next(2) ? CLOCK : Date.UTC(2031, 0, 1)) + this.next(4) * 1000).toISOString();
  }

  /** The same path in the other composition, in capitals or with other separators. */
  private respelled(path: string): string {
    const spell: ReadonlyArray<(text: string) => string> = [
      (text) => text.normalize("NFD"),
      (text) => text.normalize("NFC"),
      (text) => text.toUpperCase(),
      (text) => text.replace("/", "//"),
      (text) => `./${text}`,
      (text) => text.replaceAll("/", "\\"),
    ];
    return this.pick(spell)(path);
  }

  /** `imported`: as an import may hold it, where a write takes a spelling apart and refuses a root it cannot find. */
  private files({ name, root }: { name: string; root: string }, imported = false): string[] {
    const spell = (file: string) => {
      const under = this.pick(["", "", "", `${root}/`, `${name}/`, `${this.respelled(name)}/`]);
      const path = under + this.pick([file, file, this.respelled(file)]) + this.pick(["", "", ":12"]);
      return imported ? this.respelled(path) : path;
    };
    const wide = this.next(8) === 0 ? 18 + this.next(5) : 0;
    return [
      ...new Set([
        ...Array.from({ length: this.next(4) }, () => spell(this.pick(FILES))),
        ...Array.from({ length: wide }, (_, i) => `wide/${i}.ts`),
      ]),
    ];
  }

  private patterns({ name, root }: { name: string; root: string }): string[] {
    return Array.from({ length: this.next(3) }, () => {
      const pattern = this.pick(["", "", "", `${name}/`, `${root}/`]) + this.pick(PATTERNS);
      return this.pick([pattern, this.respelled(pattern)]);
    });
  }

  private addProject(): void {
    const name = `caf\u00e9 ${(this.serial += 1)}`;
    const root = join(this.opened.directory, name.normalize(this.pick(["NFC", "NFD"])));
    mkdirSync(root);
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects.push({ id, name, root });
  }

  private finalize(project = this.pick(this.projects)): string {
    const saved = this.store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `k${(this.serial += 1)}`,
      title: "Synthetic",
      summary: "Synthetic.",
      changedFiles: this.files(project),
      completedAt: this.instant(),
      verification: { status: this.pick(["passed", "failed", "not_run"]) },
    });
    assert.equal(saved.outcome, "finalized");
    return (saved as { session: { id: string } }).session.id;
  }

  private record(supersedes = false): unknown {
    const project = this.pick(this.projects);
    const replaced = supersedes && this.some("knowledge", "project_id = ? AND status = 'active'", project.id);
    if (supersedes && !replaced) return false;
    const own = this.next(2) ? this.some("sessions", "project_id = ? AND voided_at IS NULL", project.id) : undefined;
    const patterns = this.patterns(project);
    const saved = this.store.recordKnowledge(
      {
        projectRoot: project.root,
        idempotencyKey: `r${(this.serial += 1)}`,
        kind: "gotcha",
        title: `Rule ${this.serial}`,
        body: "Synthetic.",
        appliesTo: patterns.filter(isRepositoryRelativePath),
        ...(own ? { sessionId: own } : {}),
        ...(replaced ? { supersedesId: replaced } : {}),
      },
      "agent",
    );
    // A replacement of what a person confirmed asks for their verdict first.
    assert.ok(saved.outcome === "knowledge_recorded" || replaced);
    if (saved.outcome !== "knowledge_recorded") return false;
    writePatterns(this.db, saved.knowledge.id, patterns);
    return true;
  }

  private some(table: "sessions" | "knowledge", where = "1", ...values: string[]): string | undefined {
    const ids = all<{ id: string }>(this.db, `SELECT id FROM ${table} WHERE ${where} ORDER BY walk_seq`, ...values);
    return ids.length ? this.pick(ids).id : undefined;
  }

  private onSession(
    act: (id: string, project: { id: string; name: string; root: string }) => unknown,
    where = "1",
  ): unknown {
    const id = this.some("sessions", where);
    if (id === undefined) return false;
    const [row] = all<{ project_id: string }>(this.db, "SELECT project_id FROM sessions WHERE id = ?", id);
    return act(
      id,
      this.projects.find((project) => project.id === row!.project_id)!,
    );
  }

  private onRecord(
    fields: (project: { name: string; root: string }) => Record<string, unknown>,
    where = "status = 'active'",
  ): unknown {
    const id = this.some("knowledge", where);
    if (id === undefined) return false;
    const [row] = all<{ project_id: string }>(this.db, "SELECT project_id FROM knowledge WHERE id = ?", id);
    const project = this.projects.find(({ id }) => id === row!.project_id)!;
    return this.store.updateKnowledge({ projectRoot: project.root, knowledgeId: id, ...fields(project) }, "agent");
  }

  private convention(confirmed: boolean): unknown {
    const id = this.some(
      "knowledge",
      `convention_confirmed_at IS ${confirmed ? "" : "NOT "}NULL AND status = 'active'`,
    );
    if (id === undefined) return false;
    const [row] = all<{ project_id: string }>(this.db, "SELECT project_id FROM knowledge WHERE id = ?", id);
    const { root } = this.projects.find((project) => project.id === row!.project_id)!;
    const set = this.store.setKnowledgeConvention({ projectRoot: root, knowledgeId: id, confirmed });
    return set.outcome === "knowledge_updated";
  }

  private import(): void {
    const target = this.pick(this.projects);
    const other = openStore();
    try {
      const root = join(other.directory, "elsewhere");
      mkdirSync(root);
      const elsewhere = { name: "elsewhere", root };
      const { id } = other.store.addProject(elsewhere.name, root);
      other.store.updateProject(id, { status: "tracked" });
      const save = () =>
        other.store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `o${(this.serial += 1)}`,
          title: "S",
          summary: "S.",
          changedFiles: this.files(elsewhere),
          completedAt: this.instant(),
        }) as { session: { id: string } };
      const { session } = save();
      const patterns = this.patterns(elsewhere);
      const made = other.store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `q${(this.serial += 1)}`,
          kind: "gotcha",
          title: "R",
          body: "R.",
          appliesTo: patterns.filter(isRepositoryRelativePath),
          sessionId: session.id,
        },
        "agent",
      ) as { knowledge: { id: string } };
      writePatterns(other.db, made.knowledge.id, patterns);
      save();
      const send = () =>
        importChoosing(this.store, {
          bundle: JSON.parse(JSON.stringify(other.store.exportProjectData({ projectIds: [id] }))),
          remap: [{ from: root, to: target.root }],
          strategy: "newer-wins",
        });
      send();
      // The same rows again, changed: a merge.
      other.store.updateKnowledge(
        {
          projectRoot: root,
          knowledgeId: made.knowledge.id,
          appliesTo: this.patterns(elsewhere),
        },
        "agent",
      );
      other.store.updateSessionMetadata({ sessionId: session.id, completedAt: this.instant() });
      send();
    } finally {
      closeStore(other);
    }
  }

  private steps(): Array<readonly [number, string, () => unknown]> {
    const metadata = (id: string, fields: Record<string, unknown>) =>
      this.store.updateSessionMetadata({ sessionId: id, ...fields });
    const voided = (id: string, value: boolean) =>
      this.store.setSessionVoid({ sessionId: id, voided: value, reason: "x" });
    const live = "voided_at IS NULL";
    return [
      [20, "finalize", () => this.finalize()],
      [8, "record", () => this.record()],
      [
        8,
        "files",
        () =>
          this.onSession(
            (id, p) => metadata(id, { changedFiles: this.files(p), changedFilesMode: this.pick(["replace", "merge"]) }),
            live,
          ),
      ],
      [8, "retime", () => this.onSession((id) => metadata(id, { completedAt: this.instant() }), live)],
      [8, "void", () => this.onSession((id) => voided(id, true), live)],
      [6, "restore", () => this.onSession((id) => voided(id, false), "voided_at IS NOT NULL")],
      [3, "delete session", () => this.onSession((id) => this.store.deleteSession(id), "voided_at IS NOT NULL")],
      [4, "patterns", () => this.onRecord((project) => ({ appliesTo: this.patterns(project) }))],
      [
        4,
        "patterns queued",
        () => {
          const id = this.some("knowledge", "status = 'active'");
          return id === undefined ? false : writePatterns(this.db, id, this.patterns(this.pick(this.projects)));
        },
      ],
      [3, "supersede", () => this.record(true)],
      [4, "convention", () => this.convention(true)],
      [2, "convention unset", () => this.convention(false)],
      [
        3,
        "void a source",
        () =>
          this.onSession(
            (id) => voided(id, true),
            `${live} AND id IN (SELECT session_id FROM knowledge WHERE status = 'active')`,
          ),
      ],
      [3, "confirm", () => this.onRecord(() => ({ confirm: true }))],
      [
        3,
        "applied",
        () =>
          this.onSession((id, p) => {
            const k = this.some("knowledge", "project_id = ? AND status = 'active'", p.id);
            return k ? metadata(id, { appliedKnowledgeIds: [k] }) : false;
          }, live),
      ],
      [
        3,
        "contradicted",
        () =>
          this.onSession((id, p) => {
            const k = this.some("knowledge", "project_id = ? AND status = 'active'", p.id);
            return k ? metadata(id, { contradictedKnowledgeIds: [k] }) : false;
          }, live),
      ],
      [
        3,
        "withdraw",
        () => {
          const at = "FROM knowledge_feedback WHERE session_id IS NULL AND reversed_at IS NULL";
          if (all(this.db, `SELECT 1 ${at}`).length === 0) return false;
          run(this.db, `UPDATE knowledge_feedback SET reversed_at = occurred_at WHERE id = (SELECT MAX(id) ${at})`);
        },
      ],
      [2, "archive", () => this.onRecord(() => ({ status: "archived" }))],
      [2, "unarchive", () => this.onRecord(() => ({ status: "active" }), "status = 'archived'")],
      [
        4,
        "rename",
        () => {
          const p = this.pick(this.projects);
          p.name = this.pick(["src", "lib", `N\u0303 ${this.serial}`, p.name.normalize("NFD"), p.name]);
          if (this.projects.some((q) => q !== p && q.name === p.name)) p.name = `n${(this.serial += 1)}`;
          this.store.updateProject(p.id, { name: p.name });
        },
      ],
      [
        3,
        "move",
        () => {
          const p = this.pick(this.projects);
          const root = join(this.opened.directory, `me\u0301 ${(this.serial += 1)}`);
          mkdirSync(root);
          this.store.updateProjectLocation(p.id, root, true);
          p.root = root;
        },
      ],
      [1, "import", () => this.import()],
      [
        1,
        "delete project",
        () => {
          if (this.projects.length < 2) return false;
          const [p] = this.projects.splice(this.next(this.projects.length), 1);
          this.store.deleteProject(p!.id, p!.name);
          this.addProject();
        },
      ],
      [
        5,
        "files queued",
        () =>
          this.onSession((id, p) =>
            run(
              this.db,
              "UPDATE sessions SET changed_files_json = ? WHERE id = ?",
              JSON.stringify(this.files(p, true)),
              id,
            ),
          ),
      ],
      // Work amid a rename that is half taken in: some rows are compared by the old name, some by the new one.
      [
        4,
        "work amid a rename",
        () => {
          const p = this.pick(this.projects);
          p.name = this.pick(["src", "lib"]) + (this.projects.some(({ name }) => /^(src|lib)$/.test(name)) ? "2" : "");
          if (this.projects.some((q) => q !== p && q.name === p.name)) p.name = `n${(this.serial += 1)}`;
          this.store.updateProject(p.id, { name: p.name });
          slice(this.db, this.projection, "changes", 1);
          slice(this.db, this.projection, "walk", 1 + this.next(4));
          const id = this.some("sessions", "project_id = ? AND voided_at IS NULL", p.id);
          if (id) voided(id, true);
          else this.finalize(p);
          slice(this.db, this.projection, "changes", 1 + this.next(3));
        },
      ],
      // The rename there and back before the queue is read: the facts are as before, what was applied between is not.
      [
        3,
        "there and back",
        () => {
          const p = this.pick(this.projects);
          this.store.updateProject(p.id, { name: "src" + this.serial });
          const id = this.finalize(p);
          slice(this.db, this.projection, "changes", 1);
          this.store.updateProject(p.id, { name: p.name });
          return id;
        },
      ],
      [
        2,
        "patterns there and back",
        () => {
          const id = this.some("knowledge", "status = 'active'");
          if (!id) return false;
          const [k] = all<{ project_id: string; list: string }>(
            this.db,
            "SELECT project_id, applies_to_json AS list FROM knowledge WHERE id = ?",
            id,
          );
          const p = this.projects.find((q) => q.id === k!.project_id)!;
          // Straight into the facts, as an import writes them: an answered write takes its own change in, and the queue
          // would hold neither.
          const put = (appliesTo: string[]) => writePatterns(this.db, id, appliesTo);
          const changed = this.some("sessions", "project_id = ? AND voided_at IS NULL", p.id);
          if (changed) {
            this.db
              .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
              .run(JSON.stringify(this.files(p, true)), changed);
          }
          put(this.patterns(p));
          slice(this.db, this.projection, "changes", 1);
          put(JSON.parse(k!.list) as string[]);
        },
      ],
      [1, "reset", () => runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection))],
    ];
  }
}
