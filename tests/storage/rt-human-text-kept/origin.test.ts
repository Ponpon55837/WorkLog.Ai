// Whose each item is, asked of the entries themselves: few words, so the same one goes and comes back by another hand,
// on two computers that take in each other's files. The judge remembers who put a word there last and reads no mark.
// RT_SEGMENTS and RT_FROM as in random.test.ts.
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ImportTake } from "../../../packages/core/src/index.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { cleanup, fileOf, finalize, type Pc } from "../rt-p4-core/world.js";
import { pairOf, randomOf } from "./play.js";

const SEGMENTS = Number(process.env.RT_SEGMENTS ?? 40);
const FROM = Number(process.env.RT_FROM ?? 1);
const PER_WORLD = 25;
const WORDS = ["ash", "birch", "cedar", "fir", "oak"];
const FIELDS = ["title", "summary", "verification", "outcomes", "scope", "k.title", "k.body", "k.tags"] as const;
type Field = (typeof FIELDS)[number];
type Writer = "agent" | "web";
const isList = (field: Field) => field === "outcomes" || field === "scope" || field === "k.tags";
/** The name a receipt gives the field. */
const NAMES: Partial<Record<Field, string>> = { outcomes: "workSummary.outcomes", scope: "workSummary.scope" };
const nameOf = (field: Field) => NAMES[field] ?? field.replace("k.", "");

let now = 0;
beforeEach(() => {
  now = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => void vi.useRealTimers());
afterAll(cleanup);

interface Side {
  pc: Pc;
  /** Who put each word there last; both where the two computers say it of two. */
  origin: Map<string, ReadonlySet<Writer>>;
  /** The words a person ever put there, as far as this computer's history goes: it cannot tell the last from the first. */
  persons: Set<string>;
  /** The words a file put there: no mark of this computer has them, so an Agent is told of one. */
  foreign: Set<string>;
}

interface Judged {
  answer: object;
  call: () => object;
  /** Who put each lost word there. */
  lost: ReadonlyArray<ReadonlySet<Writer>>;
  /** Whether a lost word came from a file. */
  strange: boolean;
  /** Whether a person ever put a lost word there. */
  once: boolean;
}

class Grove {
  public readonly wrongs: string[] = [];
  public readonly seen = { due: 0, told: 0, clean: 0, unsure: 0, extra: 0, back: 0 };
  private readonly rnd: (n: number) => number;
  private readonly field: Field;
  private readonly sides: [Side, Side];
  private readonly log: string[] = [];
  private readonly session: string;
  private readonly knowledge: string;
  private keys = 0;

  public constructor(
    [one, two]: readonly [Pc, Pc],
    private readonly seed: number,
  ) {
    this.rnd = randomOf(seed * 6_700_417);
    this.field = FIELDS[seed % FIELDS.length]!;
    const root = `${one.root}-g${seed}`;
    const at = (pc: Pc): Side => ({
      pc: { ...pc, root, projectId: "" },
      origin: new Map(),
      persons: new Set(),
      foreign: new Set(),
    });
    this.sides = [at(one), at(two)];
    const [{ pc: a }, b] = this.sides;
    a.projectId = a.store.addProject(`Fictional ${seed}`, root).id;
    a.store.updateProject(a.projectId, { status: "tracked" });
    const first = this.next([]);
    const lists = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
    this.session = finalize(a, {
      idempotencyKey: `${seed} work`,
      diagrams: [],
      workSummary: lists,
      verification: { status: "passed", summary: "elm" },
      ...(this.field === "title" || this.field === "summary" ? { [this.field]: first[0] } : {}),
      ...(this.field === "outcomes" || this.field === "scope"
        ? { workSummary: { ...lists, [this.field]: first } }
        : {}),
      ...(this.field === "verification" ? { verification: { status: "passed", summary: first[0] } } : {}),
    });
    const made = a.store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `${seed} k`,
        kind: "gotcha",
        title: this.field === "k.title" ? first[0]! : "elm",
        body: this.field === "k.body" ? first[0]! : "elm",
        tags: this.field === "k.tags" ? first : [],
      },
      "agent",
    );
    if (made.outcome !== "knowledge_recorded") throw new Error(made.outcome);
    this.knowledge = made.knowledge.id;
    for (const word of this.read(this.sides[0])) this.sides[0].origin.set(word, new Set(["agent"]));
    b.pc.projectId = a.projectId;
    this.take(b, this.sides[0], "file");
  }

  public run(steps: number): void {
    for (let step = 0; step < steps && this.wrongs.length === 0; step += 1) {
      vi.setSystemTime((now += [0, 1, 60_000][this.rnd(3)]!));
      const at = this.rnd(2);
      const side = this.sides[at]!;
      if (this.rnd(6) === 0)
        this.take(side, this.sides[1 - at]!, (["file", "local", "undecided"] as const)[this.rnd(3)]!);
      else this.write(side, this.rnd(2) ? "agent" : "web");
    }
  }

  private next(old: readonly string[]): string[] {
    if (!isList(this.field)) return [WORDS.filter((word) => word !== old[0])[this.rnd(old.length ? 4 : 5)]!];
    return WORDS.filter(() => this.rnd(2) === 0);
  }
  private read({ pc }: Side): string[] {
    const { session } = pc.store.getSessionDetail(this.session)!;
    const row = pc.db.prepare("SELECT title, body, tags_json FROM knowledge WHERE id = ?").get(this.knowledge) as
      { title: string; body: string; tags_json: string } | undefined;
    const now: Record<Field, readonly string[]> = {
      title: [session.title],
      summary: [session.summary],
      verification: [session.verification!.summary!],
      outcomes: session.workSummary?.outcomes ?? [],
      scope: session.workSummary?.scope ?? [],
      "k.title": [row!.title],
      "k.body": [row!.body],
      "k.tags": JSON.parse(row!.tags_json) as string[],
    };
    return [...now[this.field]];
  }

  private send({ pc }: Side, by: Writer, to: readonly string[]): () => { replaced?: ReadonlyArray<{ field: string }> } {
    const { store } = pc;
    const key = { sessionId: this.session, idempotencyKey: `${this.seed}-${(this.keys += 1)}` };
    const text = to[0]!;
    if (this.field.startsWith("k.")) {
      const name = nameOf(this.field);
      const sent = { projectRoot: pc.root, knowledgeId: this.knowledge, [name]: name === "tags" ? [...to] : text };
      return () => this.done(by === "web" ? store.updateKnowledgeByPerson(sent) : store.updateKnowledge(sent, "agent"));
    }
    if (this.field === "title") return () => this.done(store.updateSessionTitle({ ...key, title: text }, by));
    if (this.field === "summary") return () => this.done(store.updateSessionSummary({ ...key, summary: text }, by));
    if (this.field === "verification") {
      const verification = { status: "passed" as const, summary: text };
      return () => this.done(store.updateSessionMetadata({ sessionId: this.session, verification }, undefined, by));
    }
    const workSummary = { [this.field]: [...to] };
    return () => this.done(store.updateSessionWorkSummary({ ...key, mode: "patch", workSummary }, by));
  }
  private done(result: { outcome: string; replaced?: ReadonlyArray<{ field: string }> }) {
    if (!/updated$/.test(result.outcome)) throw new Error(JSON.stringify(result).slice(0, 400));
    return result;
  }

  private write(side: Side, by: Writer): void {
    const old = this.read(side);
    const to = this.next(old);
    this.log.push(`${side === this.sides[0] ? "A" : "B"} ${by} [${to.join()}]`);
    if (JSON.stringify(to) === JSON.stringify(old)) return;
    const call = this.send(side, by, to);
    const answer = call();
    const now = this.read(side);
    if (JSON.stringify([...now].sort()) !== JSON.stringify([...to].sort())) throw new Error(`stored ${now.join()}`);
    const origin = side.origin;
    const lost = old.filter((word) => !now.includes(word)).map((word) => origin.get(word)!);
    side.origin = new Map(now.map((word) => [word, old.includes(word) ? origin.get(word)! : new Set([by])]));
    const strange = old.some((word) => !now.includes(word) && side.foreign.has(word));
    const once = old.some((word) => !now.includes(word) && side.persons.has(word));
    if (by === "web") for (const word of now) if (!old.includes(word)) side.persons.add(word);
    if (by === "agent") this.judge({ answer, call, lost, strange, once });
    for (const word of side.foreign) if (!now.includes(word)) side.foreign.delete(word);
  }
  private judge({ answer, call, lost, strange, once }: Judged): void {
    const told = JSON.stringify((answer as { replaced?: object }).replaced ?? []);
    const says = told !== "[]";
    const due = lost.some((by) => by.size === 1 && by.has("web"));
    const unsure = !due && lost.some((by) => by.has("web"));
    if (due) this.seen.due += 1;
    else if (unsure) this.seen.unsure += 1;
    else if (says) this.seen.extra += 1;
    else this.seen.clean += 1;
    if (says) this.seen.told += 1;
    if (due && !says) this.wrong("not told");
    // A Knowledge item is told by its history, exactly; a Session by its marks, which no file has.
    const excused = this.field.startsWith("k.") ? once : strange;
    if (says && !due && !unsure && !excused) this.wrong("told of an Agent's own");
    if (!says && once && this.field.startsWith("k.")) this.wrong("not told of a word a person once put there");
    if (says && lost.length === 0) this.wrong("told of nothing lost");
    for (const again of [call(), call()]) {
      const said = JSON.stringify((again as { replaced?: object }).replaced ?? []);
      if (said !== told) this.wrong(`first ${told}, again ${said}`);
    }
  }
  private wrong(kind: string): void {
    this.wrongs.push(`${kind} ${this.field}: seed ${this.seed} ⇐ ${this.log.join("; ")}`);
  }

  private take(to: Side, from: Side, take: ImportTake): void {
    this.log.push(`${to === this.sides[0] ? "A" : "B"} takes (${take})`);
    const old = to.origin.size > 0 ? this.read(to) : [];
    importChoosing(to.pc.store, { bundle: fileOf(from.pc), strategy: "newer-wins" }, take);
    to.pc.store.updateProject(to.pc.projectId, { status: "tracked" });
    const both = (word: string) => new Set([...(to.origin.get(word) ?? []), ...(from.origin.get(word) ?? [])]);
    const now = this.read(to);
    to.origin = new Map(
      now.map((word) => [word, old.includes(word) ? both(word) : (from.origin.get(word) ?? new Set())]),
    );
    for (const word of from.persons) to.persons.add(word);
    if (now.some((word) => old.includes(word))) this.seen.back += 1;
    for (const word of now) if (!old.includes(word)) to.foreign.add(word);
    for (const word of to.foreign) if (!now.includes(word)) to.foreign.delete(word);
  }
}

it("tells every loss of a word a person put there last, and a repeat the same", () => {
  const wrongs: string[] = [];
  const seen: Record<string, number> = {};
  let pcs: [Pc, Pc] | undefined;
  for (let seed = FROM; seed < FROM + SEGMENTS; seed += 1) {
    if ((seed - FROM) % PER_WORLD === 0) {
      for (const { store } of pcs ?? []) store.close();
      pcs = pairOf() as [Pc, Pc];
    }
    const grove = new Grove(pcs!, seed);
    grove.run(14);
    wrongs.push(...grove.wrongs);
    for (const [name, count] of Object.entries(grove.seen)) seen[name] = (seen[name] ?? 0) + count;
  }
  console.log(`${SEGMENTS} groves from ${FROM}: ${JSON.stringify(seen)}; ${wrongs.length} wrong`);
  expect(wrongs.slice(0, 12)).toEqual([]);
}, 3_000_000);
