// The newest change after a rule (#659): the truth, Session by Session from the facts, and random histories over the
// product's own writers. Whenever the path projection is current, `knowledge_latest` must equal the truth.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathExact, pathKey } from "../../packages/core/src/path-key.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  isProjectionCurrent,
  resetProjection,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { IN_DOUBT_SQL } from "../../packages/storage/src/knowledge-feedback.js";
import { normalizePath } from "../../packages/storage/src/search-text.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { referenceGlobMatches } from "./glob-reference.js";
import { all } from "./projector-toy.js";
import { closeStore, openStore, settle, slice, type Opened } from "./session-paths-world.js";

export interface Latest {
  knowledge_id: string;
  completed_at: number;
  session_id: string;
}

/** Whole segments of the path anywhere in it, or the path is the pattern's own tail; a glob covers the whole path. */
function covers(pattern: string, path: string): boolean {
  if (/[*?]/.test(pattern)) return referenceGlobMatches(pattern, path);
  return `/${path}/`.includes(`/${pattern}/`) || (path !== "" && `/${pattern}`.endsWith(`/${path}`));
}

/** O(records x Sessions x files): no index, no bound, nothing shared with the projection but the path forms. */
export function latestTruth(db: DatabaseSync): Latest[] {
  const projects = new Map(
    all<{ id: string; name: string; root_path: string }>(db, "SELECT id, name, root_path FROM projects").map((row) => [
      row.id,
      [{ name: pathKey(row.name), rootPath: pathKey(row.root_path) }],
    ]),
  );
  const sessions = all<{ id: string; project_id: string; completed_at: string; walk_seq: number; files: string }>(
    db,
    "SELECT id, project_id, completed_at, walk_seq, changed_files_json AS files FROM sessions WHERE voided_at IS NULL",
  ).map((row) => ({ ...row, names: JSON.parse(row.files) as string[] }));
  const found: Latest[] = [];
  for (const k of all<{ id: string; project_id: string; session_id: string | null; patterns: string }>(
    db,
    "SELECT id, project_id, session_id, applies_to_json AS patterns FROM knowledge ORDER BY id",
  )) {
    const contexts = projects.get(k.project_id)!;
    const form = (text: string) => normalizePath(pathKey(text), contexts);
    const patterns = (JSON.parse(k.patterns) as string[]).map(form).filter(Boolean);
    let best: (typeof sessions)[number] | undefined;
    for (const s of sessions) {
      if (s.project_id !== k.project_id || s.id === k.session_id || s.names.length > 20) continue;
      if (
        best &&
        (best.completed_at > s.completed_at || (best.completed_at === s.completed_at && best.walk_seq > s.walk_seq))
      )
        continue;
      const paths = s.names.flatMap((name) => pathExact(name) ?? []).map(form);
      if (paths.some((path) => patterns.some((pattern) => covers(pattern, path)))) best = s;
    }
    if (best) found.push({ knowledge_id: k.id, completed_at: Date.parse(best.completed_at), session_id: best.id });
  }
  return found;
}

export function latestHeld(db: DatabaseSync): Latest[] {
  return all<Latest>(
    db,
    "SELECT knowledge_id, completed_at, session_id FROM knowledge_latest ORDER BY knowledge_id",
  ).map((row) => ({ ...row }));
}

/** What the released comparison flags, for the records whose list is of today's spelling rules. */
function flaggedToday(store: WorkIntelligenceStore, db: DatabaseSync): string[] {
  const roots = all<{ id: string }>(db, "SELECT id FROM projects WHERE status = 'tracked'");
  return roots
    .flatMap(({ id }) => {
      const page = store.searchKnowledge({ projectId: id, possiblyStale: true, pageSize: 100 } as never);
      return "items" in page ? page.items.filter((item) => item.possiblyStale).map((item) => item.id) : [];
    })
    .sort();
}

function flaggedByLatest(store: WorkIntelligenceStore, db: DatabaseSync): string[] {
  const items = all<{ id: string; created_at: string; completed_at: number }>(
    db,
    `SELECT k.id, k.created_at, l.completed_at FROM knowledge k JOIN knowledge_latest l ON l.knowledge_id = k.id
     JOIN projects p ON p.id = k.project_id WHERE k.status = 'active' AND p.status = 'tracked'`,
  );
  return items
    .filter(({ id, created_at, completed_at }) => {
      const root = all<{ root_path: string }>(
        db,
        "SELECT p.root_path FROM projects p JOIN knowledge k ON k.project_id = p.id WHERE k.id = ?",
        id,
      )[0]!.root_path;
      const now = store.getKnowledgeHistory({ projectRoot: root, knowledgeId: id, view: "current" });
      const last = now.outcome === "knowledge_current" ? now.knowledge.lastConfirmedAt : undefined;
      return completed_at > Math.max(Date.parse(created_at), last ? Date.parse(last) : 0);
    })
    .map(({ id }) => id)
    .sort();
}

/** In doubt implies a row of the partial index, so the records in doubt are found from the index alone. */
export function checkInDoubt(db: DatabaseSync): number {
  const every = all(db, `SELECT k.id FROM knowledge AS k WHERE ${IN_DOUBT_SQL("k")} ORDER BY k.id`);
  const fromIndex = all(
    db,
    `SELECT k.id FROM (SELECT DISTINCT knowledge_id AS id FROM knowledge_feedback
       INDEXED BY idx_knowledge_feedback_against WHERE kind = 'contradicted' AND reversed_at IS NULL) AS against
     CROSS JOIN knowledge AS k ON k.id = against.id WHERE ${IN_DOUBT_SQL("k")} ORDER BY k.id`,
  );
  assert.deepStrictEqual(fromIndex, every);
  return every.length;
}

export function checkLatest(db: DatabaseSync): void {
  assert.deepStrictEqual(latestHeld(db), latestTruth(db));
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

/** Two stores apart from `Date.now`: completion times fall before, among and after the records' own times. */
export class LatestHistory {
  readonly counts: Record<string, number> = {};
  checks = 0;
  private readonly next: (n: number) => number;
  private opened: Opened;
  private readonly projects: Array<{ id: string; name: string; root: string }> = [];
  private serial = 0;

  constructor(
    seed: number,
    private readonly projection: ProjectionDefinition = SESSION_PATHS,
    private readonly againstToday = false,
  ) {
    this.next = random(seed);
    this.opened = openStore();
    this.addProject();
    this.addProject();
    for (let i = 0; i < 4; i += 1) this.record();
  }

  run(steps: number): void {
    for (let i = 0; i < steps; i += 1) this.step();
    this.settled();
    // A rebuild from the facts finds the same.
    if (this.next(3) === 0) {
      runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection));
      this.settled();
    }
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

  private settled(): void {
    settle(this.db, this.projection, 1 + this.next(9));
    checkLatest(this.db);
    this.counts["in doubt"] = (this.counts["in doubt"] ?? 0) + checkInDoubt(this.db);
    if (this.againstToday)
      assert.deepStrictEqual(flaggedByLatest(this.store, this.db), flaggedToday(this.store, this.db));
    this.checks += 1;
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
      checkLatest(this.db);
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

  private files({ name, root }: { name: string; root: string }): string[] {
    const spell = (file: string) => this.pick([file, file, file, `${root}/${file}`, `${name}/${file}`, `${file}:12`]);
    const wide = this.next(8) === 0 ? 18 + this.next(5) : 0;
    return [
      ...new Set([
        ...Array.from({ length: this.next(4) }, () => spell(this.pick(FILES))),
        ...Array.from({ length: wide }, (_, i) => `wide/${i}.ts`),
      ]),
    ];
  }

  private patterns(): string[] {
    const picked = Array.from({ length: 1 + this.next(2) }, () => this.pick(PATTERNS));
    // The released comparison tells a decomposed spelling from a composed one; the projection does not.
    return this.againstToday ? picked.map((pattern) => pattern.normalize("NFC")) : picked;
  }

  private addProject(): void {
    const name = `p${(this.serial += 1)}`;
    const root = join(this.opened.directory, name);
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
    });
    assert.equal(saved.outcome, "finalized");
    return (saved as { session: { id: string } }).session.id;
  }

  private record(): void {
    const project = this.pick(this.projects);
    const own = this.next(2) ? this.some("sessions", "project_id = ? AND voided_at IS NULL", project.id) : undefined;
    const saved = this.store.recordKnowledge({
      projectRoot: project.root,
      idempotencyKey: `r${(this.serial += 1)}`,
      kind: "gotcha",
      title: `Rule ${this.serial}`,
      body: "Synthetic.",
      appliesTo: this.patterns(),
      ...(own ? { sessionId: own } : {}),
    });
    assert.equal(saved.outcome, "knowledge_recorded");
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

  private onRecord(fields: () => Record<string, unknown>): unknown {
    const id = this.some("knowledge", "status = 'active'");
    if (id === undefined) return false;
    const [row] = all<{ project_id: string }>(this.db, "SELECT project_id FROM knowledge WHERE id = ?", id);
    const { root } = this.projects.find((project) => project.id === row!.project_id)!;
    return this.store.updateKnowledge({ projectRoot: root, knowledgeId: id, ...fields() });
  }

  private import(): void {
    const target = this.pick(this.projects);
    const other = openStore();
    try {
      const root = join(other.directory, "elsewhere");
      mkdirSync(root);
      const { id } = other.store.addProject("elsewhere", root);
      other.store.updateProject(id, { status: "tracked" });
      const save = () =>
        other.store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `o${(this.serial += 1)}`,
          title: "S",
          summary: "S.",
          changedFiles: this.files({ name: "elsewhere", root }),
          completedAt: this.instant(),
        }) as { session: { id: string } };
      const { session } = save();
      const made = other.store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: `q${(this.serial += 1)}`,
        kind: "gotcha",
        title: "R",
        body: "R.",
        appliesTo: this.patterns(),
        sessionId: session.id,
      }) as { knowledge: { id: string } };
      save();
      const send = () =>
        this.store.importProjectData({
          bundle: JSON.parse(JSON.stringify(other.store.exportProjectData({ type: "project", projectId: id }))),
          remap: [{ from: root, to: target.root }],
          strategy: "newer-wins",
        });
      send();
      // The same rows again, changed: a merge.
      other.store.updateKnowledge({ projectRoot: root, knowledgeId: made.knowledge.id, appliesTo: this.patterns() });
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
      [7, "patterns", () => this.onRecord(() => ({ appliesTo: this.patterns() }))],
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
      [2, "archive", () => this.onRecord(() => ({ status: "archived" }))],
      [
        4,
        "rename",
        () => {
          const p = this.pick(this.projects);
          p.name = this.pick(["src", "lib", `n${this.serial}`, p.name]);
          if (this.projects.some((q) => q !== p && q.name === p.name)) p.name = `n${(this.serial += 1)}`;
          this.store.updateProject(p.id, { name: p.name });
        },
      ],
      [
        3,
        "move",
        () => {
          const p = this.pick(this.projects);
          const root = join(this.opened.directory, `m${(this.serial += 1)}`);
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
          const put = (appliesTo: string[]) =>
            this.store.updateKnowledge({ projectRoot: p.root, knowledgeId: id, appliesTo });
          this.finalize(p);
          put(this.patterns());
          slice(this.db, this.projection, "changes", 1);
          put(JSON.parse(k!.list) as string[]);
        },
      ],
      [1, "reset", () => runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection))],
    ];
  }
}
