// Random histories of saves, edits, closings, voids, old files and imports, told to one or two real databases and to a
// model of plain maps. After every step each database gives each decision the state the model gives it:
//   state(d) = max over left(d) of s(item),   done < not_needed < unknown < open,   s(nobody spoke for it) = unknown.
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DecisionFollowUpState } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { FollowUpWorld, type Says, type Step, type WriteStep } from "../helpers/decision-follow-up-world.js";
import { randomFrom } from "../helpers/random-text.js";

const HISTORIES = Number(process.env.FOLLOW_UP_HISTORIES ?? 48);
const FIRST_SEED = Number(process.env.FOLLOW_UP_SEED ?? 1);
const PARTS = 4;

const ORDER = ["done", "not_needed", "unknown", "open"] as const;

interface Item {
  session: string;
  status: "pending" | "completed" | "not_needed";
  /** Who gave it that status: a person, its own Session's list, or another Session. */
  by: "person" | "list" | "session";
  closer?: string;
  at: number;
}
interface Session {
  computer: string;
  at: number;
  nextSteps: string[];
  decisions: Array<{ id: string } & Says>;
  voided: boolean;
}

/** One computer: what each decision was said to leave, and how each item stands. */
class Model {
  public sessions = new Map<string, Session>();
  public items = new Map<string, Item>();

  public take(step: Exclude<Step, { kind: "sync" }>, at: number): void {
    if (step.kind === "write") this.write(step, at);
    else if (step.kind === "byHand") {
      Object.assign(this.items.get(step.item)!, { status: step.status, by: "person", closer: undefined, at });
    } else if (step.kind === "void") this.sessions.get(step.session)!.voided = true;
    else if (step.kind === "purge") {
      this.sessions.delete(step.session);
      for (const [id, { session }] of this.items) if (session === step.session) this.items.delete(id);
    }
  }

  private write({ computer, session, decisions, nextSteps, closes }: WriteStep, at: number): void {
    const before = this.sessions.get(session);
    const added = nextSteps.filter((id) => !this.items.has(id));
    for (const id of added) this.items.set(id, { session, status: "pending", by: "list", at });
    for (const id of before?.nextSteps ?? []) {
      const item = this.items.get(id)!;
      if (!nextSteps.includes(id) && item.status === "pending")
        Object.assign(item, { status: "not_needed", by: "list", closer: session, at });
    }
    for (const { item, status } of closes)
      Object.assign(this.items.get(item)!, { status, by: "session", closer: session, at });
    const said = decisions.map(({ id, says }) => {
      const kept = before?.decisions.find((decision) => decision.id === id) ?? { rule: false, left: [null] };
      const doubt = added.length > 0 && !kept.left.includes(null) ? [null] : [];
      return { id, ...(says ?? { rule: kept.rule, left: [...kept.left, ...doubt] }) };
    });
    this.sessions.set(session, { computer, at, nextSteps, decisions: said, voided: false });
  }

  /** A Session comes whole by its own time, an item's status by the item's. */
  public import(other: Model): void {
    for (const [from, into] of [
      [other.sessions, this.sessions],
      [other.items, this.items],
    ] as Array<[Map<string, { at: number }>, Map<string, { at: number }>]>) {
      for (const [id, row] of from) if ((into.get(id)?.at ?? 0) < row.at) into.set(id, structuredClone(row));
    }
  }

  private stateOf(id: string | null): (typeof ORDER)[number] {
    const item = id === null ? undefined : this.items.get(id);
    if (!item) return "unknown";
    if (item.status === "pending") return "open";
    if (item.closer !== undefined && this.sessions.get(item.closer)?.voided !== false) return "unknown";
    if (item.status === "completed") return "done";
    return item.by === "person" ? "not_needed" : "unknown";
  }

  public states(): Map<string, DecisionFollowUpState> {
    const standing = [...this.sessions.values()].filter(({ voided }) => !voided);
    return new Map(
      standing.flatMap(({ decisions }) =>
        decisions.map(({ id, rule, left }) => {
          const state = ORDER[Math.max(0, ...left.map((item) => ORDER.indexOf(this.stateOf(item))))]!;
          return [id, rule && state === "done" ? "rule" : state] as const;
        }),
      ),
    );
  }
}

/** What people and Agents do next, drawn from what the computer it happens on knows. */
class Teller {
  private readonly upTo: (count: number) => number;
  private names = 0;
  public readonly computers: string[];
  public readonly models: Record<string, Model>;

  public constructor(seed: number) {
    this.upTo = randomFrom(seed);
    this.computers = this.chance(0.5) ? ["A", "B"] : ["A"];
    this.models = Object.fromEntries(this.computers.map((name) => [name, new Model()]));
  }

  private chance = (share: number) => this.upTo(1_000) < share * 1_000;
  private one = <T>(list: readonly T[]): T => list[this.upTo(list.length)]!;
  private some = <T>(list: readonly T[], share: number): T[] => list.filter(() => this.chance(share));
  private named = (kind: string, count: number) => Array.from({ length: count }, () => `${kind}${(this.names += 1)}`);

  private saying(nextSteps: readonly string[], share: number): Says | undefined {
    if (!this.chance(share)) return undefined;
    return { rule: this.chance(0.25), left: [...this.some(nextSteps, 0.5), ...(this.chance(0.08) ? [null] : [])] };
  }

  private write(computer: string): Step {
    const { items, sessions } = this.models[computer]!;
    const nextSteps = this.named("i", this.upTo(3));
    const waiting = [...items].filter(
      ([, { session, status }]) => status === "pending" && !sessions.get(session)!.voided,
    );
    const closes = this.some(waiting, 0.4).map(([item]) => {
      const status = nextSteps.length > 0 && this.chance(0.35) ? ("not_needed" as const) : ("completed" as const);
      return { item, status };
    });
    const decisions = this.named("d", 1 + this.upTo(3)).map((id) => ({ id, says: this.saying(nextSteps, 0.8) }));
    return { kind: "write", computer, session: this.named("s", 1)[0]!, decisions, nextSteps, closes };
  }

  private rewrite(computer: string): Step {
    const { items, sessions } = this.models[computer]!;
    const own = [...sessions].filter(([, session]) => session.computer === computer && !session.voided);
    if (own.length === 0) return this.write(computer);
    const [session, kept] = this.one(own);
    const pending = kept.nextSteps.filter((id) => items.get(id)!.status === "pending");
    const dropped = pending.length > 0 && this.chance(0.35) ? this.one(pending) : undefined;
    const added = this.chance(0.35) ? this.named("i", 1) : [];
    const nextSteps = [...added, ...kept.nextSteps.filter((id) => id !== dropped)];
    const reworded = this.chance(0.2) ? this.upTo(kept.decisions.length) : -1;
    const share = this.chance(0.5) ? 0.8 : 0;
    const decisions = kept.decisions.map(({ id }, at) => ({
      id: at === reworded ? this.named("d", 1)[0]! : id,
      says: this.saying(nextSteps, share),
    }));
    return { kind: "write", computer, session, decisions, nextSteps, closes: [] };
  }

  private byHand(computer: string): Step {
    const { items, sessions } = this.models[computer]!;
    const status = this.one(["completed", "not_needed", "pending"] as const);
    const choices = [...items].filter(
      ([, item]) =>
        !sessions.get(item.session)!.voided && item.status === (status === "pending" ? "completed" : "pending"),
    );
    return choices.length > 0 ? { kind: "byHand", computer, item: this.one(choices)[0], status } : this.write(computer);
  }

  private takeBack(computer: string): Step[] {
    const standing = [...this.models[computer]!.sessions].filter(([, { voided }]) => !voided);
    if (this.computers.length > 1 || standing.length < 2) return [this.write(computer)];
    const [session] = this.one(standing);
    return [
      { kind: "void", computer, session },
      ...(this.chance(0.4) ? [{ kind: "purge" as const, computer, session }] : []),
    ];
  }

  /** The next steps, each to be taken before the turn after them is drawn. */
  public turn(): Step[] {
    const computer = this.one(this.computers);
    const kind = this.upTo(10);
    if (kind < 3) return [this.write(computer)];
    if (kind < 5) return [this.rewrite(computer)];
    if (kind < 7) return [this.byHand(computer)];
    if (kind === 7) return this.takeBack(computer);
    return [kind === 8 || this.computers.length === 1 ? { kind: "oldFile", computer } : { kind: "sync" }];
  }

  public take(step: Step, at: number): void {
    if (step.kind !== "sync") return this.models[step.computer]!.take(step, at);
    const { A, B } = this.models as { A: Model; B: Model };
    const file = structuredClone({ sessions: A.sessions, items: A.items }) as Model;
    A.import(B);
    return B.import(file);
  }
}

describe("the state of every decision, against a model of plain maps", () => {
  const directory = mkdtempSync(join(tmpdir(), "follow-up-model-"));
  const template = join(directory, "empty.sqlite");
  beforeAll(() => new WorkIntelligenceStore(template).close());
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  const reached = new Set<string>();
  let compared = 0;

  it.each(Array.from({ length: PARTS }, (_, part) => part))("agrees after every step, part %i", (part) => {
    for (let seed = FIRST_SEED + part; seed < FIRST_SEED + HISTORIES; seed += PARTS) {
      const teller = new Teller(seed);
      const world = new FollowUpWorld(teller.computers, (path) => copyFileSync(template, path));
      try {
        const told: Step[] = [];
        const turns = 5 + (seed % 8);
        for (let turn = 0; turn <= turns; turn += 1) {
          const last = turn === turns && teller.computers.length > 1;
          for (const step of last ? [{ kind: "sync" } as const] : teller.turn()) {
            told.push(step);
            world.take(step);
            teller.take(step, told.length);
            for (const computer of teller.computers) {
              const expected = teller.models[computer]!.states();
              for (const state of expected.values()) reached.add(state);
              compared += expected.size;
              const sorted = (states: Map<string, string>) => [...states].sort(([a], [b]) => (a < b ? -1 : 1));
              expect(sorted(world.states(computer)), `seed ${seed}, ${computer}: ${JSON.stringify(told)}`).toEqual(
                sorted(expected),
              );
            }
          }
        }
      } finally {
        world.close();
      }
    }
  });

  it("compared every state", () => {
    console.info(`Decision follow-up: ${HISTORIES} histories, ${compared} states compared`);
    expect([...reached].sort()).toEqual(["done", "not_needed", "open", "rule", "unknown"]);
  });
});
