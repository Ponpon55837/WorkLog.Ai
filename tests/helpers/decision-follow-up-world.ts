// Histories of what decisions leave, told to real databases through the entries a person and an Agent have. A step
// names decisions, items and Sessions by names of its own; `Machine` keeps which row each one is.
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { DecisionFollowUpState, ProjectDataExport, ProjectDataRow } from "../../packages/core/src/index.js";
import { newVersionAuthor } from "../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export interface Says {
  rule: boolean;
  /** The items it left, each in the list of the same write; `null` for a place whose item the write does not hold. */
  left: Array<string | null>;
}
export interface WriteStep {
  kind: "write";
  computer: string;
  session: string;
  decisions: Array<{ id: string; says?: Says | undefined }>;
  nextSteps: string[];
  closes: Array<{ item: string; status: "completed" | "not_needed" }>;
  /** Which of the steps it writes in other words than before. */
  reworded: string[];
}
export type Step =
  | WriteStep
  | { kind: "byHand"; computer: string; item: string; status: "pending" | "completed" | "not_needed" }
  | { kind: "void" | "purge"; computer: string; session: string }
  | { kind: "oldFile"; computer: string }
  | { kind: "sync"; between: [string, string] };

/** Words no two items share, so that none reads as another one reworded; an item keeps them where it is reworded. */
const wordsOf = (item: string, times: number): string => {
  const hash = createHash("sha256").update(item).digest("hex");
  return `${hash.slice(0, 9)} ${hash.slice(9, 18)} ${hash.slice(18, 27)}${times ? ` reworded ${times}` : ""}`;
};
const decisionText = (id: string): string => `Fictional decision ${id}.`;

/** The export of 1.8.0 before the column: neither the table's columns nor its rows name it. */
export function withoutLeft(bundle: ProjectDataExport): ProjectDataExport {
  const decisions = bundle.tables.session_decisions.map(({ left_json: _left, ...row }: ProjectDataRow) => row);
  return { ...bundle, tables: { ...bundle.tables, session_decisions: decisions } } as ProjectDataExport;
}

class Machine {
  public readonly store: WorkIntelligenceStore;
  public projectId = "";
  private writes = 0;
  /** How often this computer has written each item in other words. */
  private readonly reworded = new Map<string, number>();

  public constructor(
    private readonly name: string,
    path: string,
    private readonly root: string,
    private readonly names: Map<string, string>,
  ) {
    this.store = new WorkIntelligenceStore(path);
    this.store.databaseHandle.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  }

  private wordsOf = (item: string) => wordsOf(item, this.reworded.get(item) ?? 0);

  public write(step: WriteStep): void {
    for (const item of step.reworded) this.reworded.set(item, (this.reworded.get(item) ?? 0) + 1);
    const known = this.names.get(step.session);
    const decisions = step.decisions.map(({ id, says }) => ({
      text: decisionText(id),
      origin: "user_requested" as const,
      ...(says
        ? {
            places: [
              { place: "A finished place" },
              ...says.left.map((item) => ({
                place: "An open place",
                nextStep: item === null ? step.nextSteps.length : step.nextSteps.indexOf(item),
              })),
            ],
            ...(says.rule ? { rule: true as const } : {}),
          }
        : {}),
    }));
    const workSummary = { decisions, nextSteps: step.nextSteps.map((item) => this.wordsOf(item)) };
    if (known === undefined || step.closes.length > 0) this.finalize(step, workSummary);
    else this.rewrite(known, workSummary, step);
    this.learnItems(step.nextSteps);
  }

  private finalize(step: WriteStep, workSummary: object): void {
    const closed = (status: string) =>
      step.closes.filter((close) => close.status === status).map(({ item }) => this.names.get(item)!);
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: step.session,
      title: `Session ${step.session}`,
      summary: "Fictional work.",
      workSummary: { outcomes: [], scope: [], verification: [], ...workSummary },
      changedFiles: [],
      verification: { status: "passed" },
      resolvedOutstandingItemIds: closed("completed"),
      supersededOutstandingItemIds: closed("not_needed"),
    } as never);
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    this.names.set(step.session, result.session.id);
  }

  /** The entries a written Session is written through, in turn. */
  private rewrite(sessionId: string, workSummary: { decisions: object[]; nextSteps: string[] }, step: WriteStep): void {
    const idempotencyKey = `${this.name}-${(this.writes += 1)}`;
    const quiet = step.decisions.every(({ says }) => says === undefined);
    const stored = this.store.getSessionDetail(sessionId)!.decisions.filter(({ retiredAt }) => !retiredAt);
    const same = stored.map(({ text }) => text).join() === step.decisions.map(({ id }) => decisionText(id)).join();
    const patch = quiet && same ? { nextSteps: workSummary.nextSteps } : workSummary;
    const outcome = [
      () =>
        this.store.updateSessionWorkSummary(
          { sessionId, idempotencyKey, mode: "patch", workSummary: patch } as never,
          "web",
        ).outcome,
      () =>
        this.store.saveSessionEdits(
          {
            sessionId,
            idempotencyKey,
            workSummary: patch,
            baseVersion: this.store.getSessionDetail(sessionId)!.session.writeRevision,
          } as never,
          "web",
        ).outcome,
    ][this.writes % 2]!();
    if (!["work_summary_updated", "session_edits_saved"].includes(outcome)) throw new Error(outcome);
  }

  private learnItems(items: readonly string[]): void {
    const read = this.store.databaseHandle.prepare("SELECT id FROM outstanding_items WHERE text = ?");
    for (const item of items) {
      if (!this.names.has(item)) this.names.set(item, String(read.get(this.wordsOf(item))!.id));
    }
  }

  public take(step: Exclude<Step, { kind: "sync" }>): void {
    if (step.kind === "write") this.write(step);
    else if (step.kind === "byHand") {
      this.store.updateOutstandingItemStatus(this.names.get(step.item)!, step.status, "web");
    } else if (step.kind === "void") {
      this.store.setSessionVoid({ sessionId: this.names.get(step.session)!, voided: true, reason: "Fictional." });
    } else if (step.kind === "purge") {
      const result = this.store.deleteSession(this.names.get(step.session)!);
      if (result.outcome !== "session_deleted") throw new Error(JSON.stringify(result));
    } else this.import(withoutLeft(this.file()));
  }

  public file(): ProjectDataExport {
    return this.store.exportProjectData({ projectIds: [this.projectId] });
  }

  /** Every difference takes the copy that was changed last. */
  public import(bundle: ProjectDataExport): void {
    const { planDigest } = this.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
    importChoosing(this.store, { bundle, strategy: "newer-wins", expectedPlanDigest: planDigest }, "newer");
    this.store.updateProject(this.projectId, { status: "tracked" });
  }

  /** What the list says of every decision, and that the page of each state and the counts agree with it. */
  public states(): Map<string, DecisionFollowUpState> {
    const read = (more: object) => {
      const page = this.store.listSessionDecisions({ origin: "user_requested", status: "all", limit: 200, ...more });
      if (page.outcome !== "session_decisions") throw new Error(JSON.stringify(page));
      return page;
    };
    const { items, followUpCounts, total } = read({});
    const states = new Map<string, DecisionFollowUpState>(items.map((item) => [item.id, item.followUp!.state]));
    if (total !== items.length) throw new Error("The total is not the rows.");
    for (const state of new Set(states.values())) {
      const page = read({ followUp: state });
      const ids = items.filter(({ id }) => states.get(id) === state).map(({ id }) => id);
      if (page.items.map(({ id }) => id).join() !== ids.join())
        throw new Error(`The page of ${state} is not its rows.`);
      if (page.total !== ids.length || followUpCounts![state] !== ids.length)
        throw new Error(`${state} is miscounted.`);
    }
    return new Map(items.map((item) => [item.text.slice("Fictional decision ".length, -1), item.followUp!.state]));
  }
}

/** Computers with the same project, `step` by `step`. */
export class FollowUpWorld {
  private readonly directory = makeTemporaryDirectory("follow-up-");
  private readonly names = new Map<string, string>();
  private readonly machines: Record<string, Machine> = {};
  private clock = Date.UTC(2026, 0, 5);

  public constructor(names: readonly string[], template: (path: string) => void = () => undefined) {
    vi.useFakeTimers({ toFake: ["Date"] });
    const root = makeTemporaryDirectory("root-", this.directory);
    for (const name of names) {
      this.tick();
      const path = join(this.directory, `${name}.sqlite`);
      template(path);
      const machine = new Machine(name, path, root, this.names);
      const from = Object.values(this.machines)[0];
      if (from) {
        machine.projectId = from.projectId;
        machine.import(from.file());
      } else {
        machine.projectId = machine.store.addProject("Fictional", root).id;
        machine.store.updateProject(machine.projectId, { status: "tracked" });
      }
      this.machines[name] = machine;
    }
  }

  private tick(): void {
    vi.setSystemTime((this.clock += 1_000));
  }

  public take(step: Step): void {
    this.tick();
    if (step.kind !== "sync") return this.machines[step.computer]!.take(step);
    const [one, other] = step.between.map((name) => this.machines[name]!) as [Machine, Machine];
    const file = one.file();
    one.import(other.file());
    this.tick();
    other.import(file);
  }

  public states(computer: string): Map<string, DecisionFollowUpState> {
    return this.machines[computer]!.states();
  }

  public close(): void {
    for (const { store } of Object.values(this.machines)) store.close();
    vi.useRealTimers();
    rmSync(this.directory, { recursive: true, force: true });
  }
}
