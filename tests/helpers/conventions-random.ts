import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "./agent-review-overturn.js";
import { ComputerTruth, imported, type RuleTruth } from "./conventions-truth.js";
import { IMPORT_PATHS, importInputThrough } from "./import-paths.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const STEPS = 20;
const RULES = 8;
const MACHINES = [0, 1, 2] as const;

interface Computer {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
}

type Act =
  | "mark"
  | "unmark"
  | "carry"
  | "edit"
  | "record"
  | "archive"
  | "agent archive"
  | "restore"
  | "overturn"
  | "replace"
  | "report"
  | "void";

/** How often each act is tried; one that nothing on the computer allows is another try. */
const WEIGHTS: Record<Act, number> = {
  ...{ mark: 6, unmark: 2, carry: 8, edit: 1, record: 1, archive: 1, "agent archive": 3 },
  ...{ restore: 4, overturn: 2, replace: 1, report: 1, void: 1 },
};
const ACTS = (Object.keys(WEIGHTS) as Act[]).flatMap((act) => Array<Act>(WEIGHTS[act]).fill(act));

const directory = makeTemporaryDirectory("wi-conventions-random-");
const computers: Computer[] = MACHINES.map(() => {
  const store = new WorkIntelligenceStore(":memory:");
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => vi.useRealTimers());

afterAll(() => {
  for (const { store } of computers) store.close();
  rmSync(directory, { recursive: true, force: true });
});

function numbers(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

/** One project on three computers, and beside each what was done there. */
class ConventionWorld {
  readonly truths = MACHINES.map(() => new ComputerTruth());
  readonly seen = { imports: 0, brought: 0, differ: 0, full: 0, restored: 0, kept: 0, overturned: 0 };
  private readonly next: (limit: number) => number;
  private readonly projectRoot: string;
  private readonly projectId: string;
  private written = 0;

  constructor(private readonly sequence: number) {
    this.next = numbers(sequence + 1);
    this.projectRoot = join(directory, `yard-${sequence}`);
    mkdirSync(this.projectRoot);
    const { store } = computers[0]!;
    this.projectId = store.addProject(`Yard ${sequence}`, this.projectRoot).id;
    store.updateProject(this.projectId, { status: "tracked" });
  }

  run(): void {
    for (let rule = 0; rule < RULES - 3; rule += 1) this.record(0);
    this.carry(0, 1);
    this.carry(0, 2);
    // Marks set before the computers hear of each other: enough for the limit to matter.
    for (let mark = 0; mark < RULES; mark += 1) this.mark(this.next(3), true);
    for (let step = 0; step < STEPS; step += 1) {
      while (!this.act(this.pick(ACTS)!, this.next(3)));
      for (const at of MACHINES) this.check(at, `step ${step}`);
    }
  }

  private act(act: Act, at: number): boolean {
    this.tick();
    switch (act) {
      case "mark":
        return this.mark(at, true);
      case "unmark":
        return this.mark(at, false);
      case "carry":
        return this.carry(at, (at + 1 + this.next(2)) % 3);
      case "edit":
        return this.edit(at);
      case "record":
        return this.record(at);
      case "archive":
        return this.archive(at, "user");
      case "agent archive":
        return this.archive(at, "agent");
      case "restore":
        return this.restore(at);
      case "overturn":
        return this.overturn(at);
      case "replace":
        return this.record(
          at,
          this.changeable(at, (id) => this.truths[at]!.shown(id)),
        );
      case "report":
        return this.report(at);
      case "void":
        return this.void(at);
    }
  }

  private pick<Item>(from: readonly Item[]): Item | undefined {
    return from[this.next(from.length)];
  }

  private tick(): void {
    vi.setSystemTime(Date.now() + 1_000);
  }

  /** A rule this computer may change: no other has a newer copy of it or of what the change touches. */
  private changeable(at: number, where: (id: string, rule: RuleTruth) => boolean): string | undefined {
    const newest = (id: string) =>
      this.truths.every(({ rules }) => (rules.get(id)?.changes ?? 0) <= this.truths[at]!.rules.get(id)!.changes);
    const { rules } = this.truths[at]!;
    return this.pick(
      [...rules]
        .filter(([id, rule]) => where(id, rule) && [id, ...this.truths[at]!.archivedBehind(id)].every(newest))
        .map(([id]) => id),
    );
  }

  private record(at: number, supersedesId?: string): boolean {
    if (this.written === RULES) return false;
    const number = this.written;
    const text = `Body ${number}, version 0.`;
    const result = computers[at]!.store.recordKnowledge(
      {
        ...{ projectRoot: this.projectRoot, idempotencyKey: `yard-${this.sequence}-${number}`, kind: "pattern" },
        ...{ title: `Yard ${this.sequence} rule ${number}`, body: text },
        ...(supersedesId && { supersedesId, review: this.reviewed(at, supersedesId) }),
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") return this.keptFromAgents(result, supersedesId);
    this.written += 1;
    this.truths[at]!.record(result.knowledge.id, text, supersedesId);
    return true;
  }

  private mark(at: number, confirmed: boolean): boolean {
    const truth = this.truths[at]!;
    const id = this.pick([...truth.rules.keys()].filter((rule) => confirmed || truth.rules.get(rule)!.mark))!;
    if (!id) return false;
    const { store } = computers[at]!;
    const input = { projectRoot: this.projectRoot, knowledgeId: id, confirmed };
    const result = store.setKnowledgeConvention(input);
    if (result.outcome !== "knowledge_updated") {
      expect(confirmed && (!truth.shown(id) || truth.reported(id) || truth.full())).toBe(true);
    } else if (!confirmed) truth.refuse(id);
    else if (!truth.rules.get(id)!.mark) truth.give(id, new Date().toISOString());
    return true;
  }

  /** A person who edits a text keeps its mark. */
  private edit(at: number): boolean {
    const truth = this.truths[at]!;
    const knowledgeId = this.changeable(at, (id) => truth.shown(id));
    if (!knowledgeId) return false;
    const rule = truth.rules.get(knowledgeId)!;
    rule.text = `${rule.text.split(",")[0]}, version ${rule.changes}.`;
    rule.changes += 1;
    const input = { projectRoot: this.projectRoot, knowledgeId, body: rule.text };
    expect(computers[at]!.store.updateKnowledgeByPerson(input).outcome).toBe("knowledge_updated");
    return true;
  }

  private archive(at: number, by: "user" | "agent"): boolean {
    const truth = this.truths[at]!;
    const knowledgeId = this.changeable(at, (id) => truth.shown(id));
    if (!knowledgeId) return false;
    const { store } = computers[at]!;
    const input = { projectRoot: this.projectRoot, knowledgeId, status: "archived" as const };
    const result =
      by === "user"
        ? store.updateKnowledgeByPerson(input)
        : store.updateKnowledge({ ...input, review: this.reviewed(at, knowledgeId) }, "agent");
    if (result.outcome !== "knowledge_updated") return this.keptFromAgents(result, knowledgeId);
    truth.archive(knowledgeId, by);
    return true;
  }

  private restore(at: number): boolean {
    const truth = this.truths[at]!;
    const knowledgeId = this.changeable(at, (id, { own }) => !own && !truth.hidden(id));
    if (!knowledgeId) return false;
    const result = computers[at]!.store.updateKnowledgeByPerson({
      ...{ projectRoot: this.projectRoot, knowledgeId, status: "active" },
    });
    const wanted = truth.restore(knowledgeId);
    expect(result, `sequence ${this.sequence}`).toMatchObject({ outcome: "knowledge_updated" });
    expect("convention" in result ? result.convention : undefined, `sequence ${this.sequence}, restored`).toBe(wanted);
    if (wanted === "restored") this.seen.restored += 1;
    else if (wanted) this.seen.kept += 1;
    return true;
  }

  /** A person overturns the last archive where an Agent's verdict made it. */
  private overturn(at: number): boolean {
    const truth = this.truths[at]!;
    const itemId = this.changeable(at, (id, { own }) => !own && !truth.hidden(id) && !truth.archivedBehind(id).length);
    if (!itemId) return false;
    const { store, db } = computers[at]!;
    const input = { projectRoot: this.projectRoot, itemKind: "knowledge" as const, itemId };
    const result = overturnAsListed(store, db, input);
    if (result.outcome !== "agent_review_overturned" || result.reviewedKnowledge?.action !== "restored") return true;
    expect(result.reviewedKnowledge.convention, `sequence ${this.sequence}, overturned`).toBe(truth.overturn(itemId));
    this.seen.overturned += 1;
    return true;
  }

  private report(at: number): boolean {
    const knowledgeId = this.pick([...this.truths[at]!.rules.keys()])!;
    const saved = computers[at]!.store.finalizeSession({
      ...{ projectRoot: this.projectRoot, idempotencyKey: `report-${this.sequence}-${Date.now()}` },
      ...{ title: "A fictional doubt", summary: "Fictional.", contradictedKnowledgeIds: [knowledgeId] },
    });
    if (!("session" in saved)) throw new Error(saved.outcome);
    this.truths[at]!.report(saved.session.id, knowledgeId);
    return true;
  }

  private void(at: number): boolean {
    const { reports } = this.truths[at]!;
    const newest = ([id, { changes }]: [string, { changes: number }]) =>
      this.truths.every((truth) => (truth.reports.get(id)?.changes ?? 0) <= changes);
    const sessionId = this.pick([...reports].filter((entry) => !entry[1].voided && newest(entry)))?.[0];
    if (!sessionId) return false;
    computers[at]!.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
    this.truths[at]!.void(sessionId);
    return true;
  }

  private carry(from: number, to: number): boolean {
    const { sequence, projectId, seen } = this;
    const bundle = computers[from]!.store.exportProjectData({ projectIds: [projectId] });
    const path = IMPORT_PATHS[sequence % IMPORT_PATHS.length]!;
    const strategy = this.next(3) === 0 ? "merge" : "newer-wins";
    const input = () => importInputThrough(path, bundle, { strategy });
    const wanted = imported(this.truths[to]!, this.truths[from]!, strategy === "newer-wins");
    const { store } = computers[to]!;
    const first = input();
    const preview = store.previewProjectDataImport(first);
    const result = store.importProjectData(first);
    this.truths[to] = wanted.after;
    store.updateProject(projectId, { status: "tracked" });
    this.check(to, `${strategy} from ${from} to ${to}`);
    for (const answer of [preview, result]) {
      expect(
        [answer.conventionsBrought ?? 0, answer.conventionsKeptLocal ?? 0],
        `sequence ${sequence}, ${strategy} from ${from} to ${to}`,
      ).toEqual([wanted.brought, wanted.differ]);
    }
    const before = this.stored(to);
    expect(store.importProjectData(input()).changed).toBe(false);
    expect(this.stored(to)).toEqual(before);
    seen.imports += 1;
    seen.brought += wanted.brought;
    seen.differ += wanted.differ;
    if (wanted.after.full()) seen.full += 1;
    return true;
  }

  private stored(at: number): Array<Record<string, string | null>> {
    return computers[at]!.db.prepare("SELECT * FROM knowledge WHERE project_id = ? ORDER BY id").all(
      this.projectId,
    ) as Array<Record<string, string | null>>;
  }

  private check(at: number, step: string): void {
    const truth = this.truths[at]!;
    expect(
      this.stored(at).map(({ id, convention_confirmed_at: mark, body, status }) => [id, mark, body, status]),
      `sequence ${this.sequence}, computer ${at}, ${step}`,
    ).toEqual(
      [...truth.rules]
        .sort(([left], [right]) => (left < right ? -1 : 1))
        .map(([id, { mark, text }]) => [id, mark ?? null, text, truth.shown(id) ? "active" : "archived"]),
    );
  }

  /** The state an Agent read before it gives a verdict on a rule. */
  private reviewed(at: number, knowledgeId: string) {
    const input = { projectRoot: this.projectRoot, knowledgeId, view: "current" as const };
    const read = computers[at]!.store.getKnowledgeHistory(input);
    if (read.outcome !== "knowledge_current") throw new Error(read.outcome);
    return { seen: read.seen, reason: "Fictional: outdated." };
  }

  /** What a person brought back is not an Agent's to archive or replace again. */
  private keptFromAgents(result: { outcome: string }, knowledgeId: string | undefined): true {
    expect(result, `sequence ${this.sequence}`).toMatchObject({
      ...{ outcome: "rejected", reason: "overturned_by_person", knowledgeId },
    });
    return true;
  }
}

/** One of the parts the sequences are run in, each in a file of its own so that they run beside each other. */
export function testRandomConventions(first: number, count: number): void {
  it(`keeps what people said of the marks through ${count} random sequences on three computers`, () => {
    const total: Record<string, number> = {};
    for (let sequence = first; sequence < first + count; sequence += 1) {
      const world = new ConventionWorld(sequence);
      world.run();
      for (const [what, times] of Object.entries(world.seen)) total[what] = (total[what] ?? 0) + times;
    }
    const { brought, differ, full, restored, kept, overturned } = total;
    expect(Math.min(brought!, differ!, full!), JSON.stringify(total)).toBeGreaterThan(count / 4);
    expect(Math.min(restored!, overturned!), JSON.stringify(total)).toBeGreaterThan(count / 10);
    expect(kept, JSON.stringify(total)).toBeGreaterThan(count / 50);
  }, 300_000);
}
