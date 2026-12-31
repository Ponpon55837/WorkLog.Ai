// Red team of #747: a person, Agent Sessions and imports take turns on two computers. What is right is told here by a
// ledger of who typed what and who closed what, never by a rule or a mark of the product.
import type {
  ImportTake,
  OutstandingItemStatus,
  ProjectDataImportStrategy,
  WorkSummarySections,
} from "../../../packages/core/src/index.js";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { fileOf, openPc, type Pc } from "../rt-p4-core/world.js";

export const SECTIONS = ["outcomes", "scope", "decisions", "verification", "nextSteps"] as const;
type Section = (typeof SECTIONS)[number];
const KNOWLEDGE = ["title", "body", "tags", "appliesTo"] as const;
type Texts = Record<string, string[]>;
type Row = Record<string, string | number | null>;
/** Who gave an item its status: the Session, for an Agent. */
interface Act {
  by: "user" | "source_session" | "self_reported" | "later_session" | "edit";
  actor?: string;
}
interface Item {
  id: string;
  text: string;
  status: OutstandingItemStatus;
  updated: string;
  retired: string | null;
}
interface Side {
  pc: Pc;
  /** A person's words that this computer has to find again. */
  owed: Set<string>;
  acts: Map<string, Act>;
  /** The items a person added or opened again, as far as this computer has read. */
  wanted: Set<string>;
}
export interface Wrong {
  kind: string;
  text: string;
}

/** mulberry32: the same steps for the same seed. */
export function randomOf(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** The fields a receipt names as replaced; a refusal names none. */
const fieldsOf = (result: { replaced?: ReadonlyArray<{ field: string }> }): string[] =>
  (result.replaced ?? []).map(({ field }) => field);
const listed = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : String(item.text))) : [];
const outcomeOf = (result: { outcome: string }, wanted: string) => {
  if (result.outcome !== wanted) throw new Error(JSON.stringify(result).slice(0, 400));
};

/** The closed items as the list tells them, whose Sessions are not voided. */
export const closedItems = ({ store, projectId }: Pc) =>
  (["completed", "not_needed"] as const).flatMap((status) => {
    const page = store.listOutstandingItems({ projectId, status, pageSize: 100 });
    if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
    return page.items;
  });

export class Play {
  public readonly wrongs: Wrong[] = [];
  public readonly seen: Record<string, number> = {};
  private readonly log: string[] = [];
  private readonly rnd: (n: number) => number;
  private readonly human = new Set<string>();
  private readonly sides: [Side, Side];
  private words = 0;
  private keys = 0;
  private owner = "";
  private closers: string[] = [];
  private knowledge = "";
  /** The fields this sequence writes: few, so the writers meet in them. */
  private readonly focus: { section: Section; text: "title" | "summary"; knowledge: (typeof KNOWLEDGE)[number] };

  public constructor(
    pcs: readonly [Pc, Pc],
    private readonly seed: number,
    private readonly later: (ms: number) => void,
  ) {
    this.rnd = randomOf(seed * 7919 + 1);
    this.focus = {
      section: this.pick(SECTIONS),
      text: this.pick(["title", "summary"] as const),
      knowledge: this.pick(KNOWLEDGE),
    };
    const root = `${pcs[0].root}-${seed}`;
    const at = (pc: Pc): Side => ({
      pc: { ...pc, root, projectId: "" },
      owed: new Set(),
      acts: new Map(),
      wanted: new Set(),
    });
    this.sides = [at(pcs[0]), at(pcs[1])];
    this.begin();
  }

  public run(steps: number): void {
    for (let step = 0; step < steps; step += 1) {
      this.later([0, 1, 60_000][this.rnd(3)]!);
      const side = this.sides[this.rnd(2)]!;
      const name = this.pick(Object.keys(this.moves));
      this.log.push(`${side === this.sides[0] ? "A" : "B"} ${name}`);
      this.seen[name] = (this.seen[name] ?? 0) + 1;
      const found = this.wrongs.length;
      this.moves[name]!(side);
      this.checkFound(side);
      this.checkClosers(side);
      if (this.wrongs.length > found) return;
    }
  }

  private readonly moves: Record<string, (side: Side) => void> = {
    personText: (side) => this.personText(side),
    personList: (side) => this.personList(side),
    personItem: (side) => this.personItem(side),
    personVerification: (side) => this.edit(side, { verification: { status: "failed", summary: this.word("P") } }),
    personKnowledge: (side) => this.writeKnowledge(side, "web"),
    agentText: (side) => this.agentText(side),
    agentList: (side) => this.agentList(side),
    agentListAgain: (side) => this.agentList(side),
    agentVerification: (side) => this.agentVerification(side),
    agentKnowledge: (side) => this.writeKnowledge(side, "agent"),
    closes: (side) => this.closes(side),
    voids: (side) => this.voids(side),
    imports: (side) => this.imports(side),
  };

  private pick<T>(from: readonly T[]): T {
    return from[this.rnd(from.length)]!;
  }
  private word(who: "P" | "Z"): string {
    this.words += 1;
    const text = `${who}${this.seed.toString(36)}q${this.words.toString(36)}${who === "P" ? "hand" : "tool"}`;
    if (who === "P") this.human.add(text);
    return text;
  }
  private key(): string {
    this.keys += 1;
    return `${this.seed}-${this.keys}`;
  }
  private wrong(kind: string, text: string): void {
    this.wrongs.push({ kind, text: `seed ${this.seed}: ${text} ⇐ ${this.log.join(", ")}` });
  }

  private begin(): void {
    const [a, b] = this.sides;
    a.pc.projectId = a.pc.store.addProject(`Fictional ${this.seed}`, a.pc.root).id;
    a.pc.store.updateProject(a.pc.projectId, { status: "tracked" });
    this.owner = this.session(a, "owner", { nextSteps: [this.word("Z"), this.word("Z")] });
    this.closers = ["one", "two"].map((name) => this.session(a, name, { nextSteps: [this.word("Z")] }));
    const made = a.pc.store.recordKnowledge(
      {
        projectRoot: a.pc.root,
        idempotencyKey: this.key(),
        kind: "gotcha",
        title: this.word("Z"),
        body: this.word("Z"),
        tags: [this.word("Z")],
      },
      "agent",
    );
    if (made.outcome !== "knowledge_recorded") throw new Error(made.outcome);
    this.knowledge = made.knowledge.id;
    b.pc.projectId = a.pc.projectId;
    importChoosing(b.pc.store, { bundle: fileOf(a.pc), strategy: "newer-wins" });
    b.pc.store.updateProject(b.pc.projectId, { status: "tracked" });
  }
  private session({ pc }: Side, name: string, lists: Partial<WorkSummarySections>): string {
    this.later(60_000);
    const result = pc.store.finalizeSession({
      projectRoot: pc.root,
      idempotencyKey: `${this.seed} ${name}`,
      title: this.word("Z"),
      summary: this.word("Z"),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...lists },
      changedFiles: [],
      verification: { status: "passed", summary: this.word("Z") },
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session.id;
  }

  /** The texts of the Session as a reader gets them, by field. */
  private texts({ pc }: Side): Texts {
    const { session } = pc.store.getSessionDetail(this.owner)!;
    const one = (value: string | undefined) => (value ? value.split("\n\n") : []);
    return {
      title: one(session.title),
      summary: one(session.summary),
      verification: one(session.verification?.summary),
      ...Object.fromEntries(SECTIONS.map((name) => [`workSummary.${name}`, listed(session.workSummary?.[name])])),
    };
  }
  private knowledgeTexts({ pc }: Side): Texts {
    const row = pc.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(this.knowledge) as Row;
    return {
      title: [String(row.title)],
      body: [String(row.body)],
      tags: JSON.parse(String(row.tags_json)) as string[],
      appliesTo: JSON.parse(String(row.applies_to_json ?? "[]")) as string[],
    };
  }
  /** A person's words that were in a field and are not any more. */
  private lost(before: Texts, after: Texts): Array<{ field: string; word: string }> {
    return Object.entries(before).flatMap(([field, words]) =>
      words.filter((word) => this.human.has(word) && !after[field]!.includes(word)).map((word) => ({ field, word })),
    );
  }

  /** An Agent's write: what it took away has to be told now, and found from now on. */
  private asAgent(side: Side, read: (side: Side) => Texts, write: () => object): void {
    const before = read(side);
    const told = fieldsOf(write());
    const after = read(side);
    for (const { field, word } of this.lost(before, after)) {
      side.owed.add(word);
      this.seen.replacedHuman = (this.seen.replacedHuman ?? 0) + 1;
      if (!told.includes(field)) this.wrong("not told", `${field} ${word}`);
    }
    for (const field of told) {
      if (before[field]!.every((word) => after[field]!.includes(word))) this.wrong("told of nothing lost", field);
      if (!before[field]!.some((word) => this.human.has(word))) this.seen.toldInVain = (this.seen.toldInVain ?? 0) + 1;
    }
  }

  private edit({ pc }: Side, fields: object): void {
    const { writeRevision } = pc.store.getSessionDetail(this.owner)!.session;
    const sent = { sessionId: this.owner, idempotencyKey: this.key(), baseVersion: writeRevision!, ...fields };
    outcomeOf(pc.store.saveSessionEdits(sent, "web"), "session_edits_saved");
  }
  private personText(side: Side): void {
    this.edit(side, { [this.focus.text]: this.word("P") });
  }
  /** The person drops, adds or puts in place one item, or writes the list anew. */
  private changed(old: readonly string[], who: "P" | "Z"): string[] {
    const at = this.rnd(old.length + 1);
    const ways = [
      () => [...old, this.word(who)],
      () => old.filter((_, index) => index !== at),
      () => old.map((word, index) => (index === at ? this.word(who) : word)),
      () => [this.word(who)],
      () => [],
      () => [this.word(who), ...old].reverse(),
    ];
    return ways[this.rnd(ways.length)]!().slice(-6);
  }
  private personList(side: Side): void {
    const name: Section = this.rnd(3) ? this.focus.section : "nextSteps";
    const before = this.items(side);
    this.edit(side, { workSummary: { [name]: this.changed(this.texts(side)[`workSummary.${name}`]!, "P") } });
    for (const item of this.items(side).values()) {
      const old = before.get(item.id);
      if (item.status === "pending" && old?.status !== "pending") side.wanted.add(item.id);
      if (old?.status !== item.status) side.acts.set(item.id, { by: "edit" });
    }
  }
  private personItem(side: Side): void {
    const item = this.pick([...this.items(side).values()]);
    if (!item) return;
    const status = this.pick(["pending", "completed", "not_needed"] as const);
    if (status === item.status) return;
    side.pc.store.updateOutstandingItemStatus(item.id, status, "web");
    if (this.items(side).get(item.id)!.status !== status) return;
    side.acts.set(item.id, { by: "user" });
    if (status === "pending") side.wanted.add(item.id);
  }

  private agentText(side: Side): void {
    const { store } = side.pc;
    const base = { sessionId: this.owner };
    const title = () => {
      const sent = { ...base, title: this.word("Z") };
      const write = () => store.updateSessionTitle(sent);
      return this.sameAgain("title", write(), write);
    };
    const summary = () => this.summary(side, this.pick(["replace", "append"] as const));
    this.asAgent(side, (at) => this.texts(at), this.focus.text === "title" ? title : summary);
  }
  private summary({ pc }: Side, mode: "replace" | "append") {
    const sent = { sessionId: this.owner, idempotencyKey: this.key(), mode, summary: this.word("Z") };
    const first = pc.store.updateSessionSummary(sent, "agent");
    outcomeOf(first, "summary_updated");
    return this.sameAgain("summary", first, () => pc.store.updateSessionSummary(sent, "agent"));
  }
  private agentVerification(side: Side): void {
    const verification = { status: "passed" as const, summary: this.word("Z") };
    const write = () => side.pc.store.updateSessionMetadata({ sessionId: this.owner, verification });
    this.asAgent(
      side,
      (at) => this.texts(at),
      () => this.sameAgain("verification", write(), write),
    );
  }
  /** The call sent again, twice, tells what the first told. */
  private sameAgain<T extends object>(what: string, first: T, send: () => T): T {
    const told = (result: object) => JSON.stringify(fieldsOf(result));
    for (const again of [send(), send()])
      if (told(again) !== told(first)) this.wrong("resend", `${what} ${told(first)} then ${told(again)}`);
    return first;
  }

  private agentList(side: Side): void {
    const name: Section = this.rnd(3) ? this.focus.section : "nextSteps";
    const list = this.changed(this.texts(side)[`workSummary.${name}`]!, "Z");
    const before = this.items(side);
    this.asAgent(
      side,
      (at) => this.texts(at),
      () => {
        const sent = {
          sessionId: this.owner,
          idempotencyKey: this.key(),
          mode: "patch" as const,
          workSummary: { [name]: list },
        };
        const first = side.pc.store.updateSessionWorkSummary(sent, "agent");
        outcomeOf(first, "work_summary_updated");
        if (first.outcome === "work_summary_updated" && name === "nextSteps") this.checkItems(side, before, first);
        return this.sameAgain("list", first, () => side.pc.store.updateSessionWorkSummary(sent, "agent"));
      },
    );
  }
  /** The counts of the receipt against the rows before and after. */
  private checkItems(
    side: Side,
    before: ReadonlyMap<string, Item>,
    receipt: { outstandingItems?: { created: number; closed: number; held?: number } },
  ): void {
    const now = [...this.items(side).values()].filter(({ id }) => this.isOwn(side, id));
    const was = (item: Item) => before.get(item.id);
    const closed = now.filter((item) => was(item)?.status === "pending" && item.status === "not_needed");
    const held = now.filter(
      (item) => was(item)?.retired === null && item.retired !== null && item.status === "pending",
    );
    const created = now.filter((item) => !was(item));
    for (const item of now)
      if (was(item)?.status !== item.status) side.acts.set(item.id, { by: "source_session", actor: this.owner });
    const right = [created.length, closed.length, held.length];
    const { created: c = 0, closed: d = 0, held: h = 0 } = receipt.outstandingItems ?? {};
    if (right.join() !== [c, d, h].join()) this.wrong("item counts", `${[c, d, h].join()} for ${right.join()}`);
    for (const { id, text } of closed) if (side.wanted.has(id)) this.wrong("closed what a person wants", text);
  }

  private writeKnowledge(side: Side, who: "web" | "agent"): void {
    const field = this.focus.knowledge;
    const old = this.knowledgeTexts(side)[field]!;
    const list = field === "tags" || field === "appliesTo";
    const value = list ? this.changed(old, who === "web" ? "P" : "Z") : this.word(who === "web" ? "P" : "Z");
    const sent = { projectRoot: side.pc.root, knowledgeId: this.knowledge, [field]: value };
    const write = () => {
      const result = side.pc.store.updateKnowledge(sent, who === "web" ? "user" : "agent");
      outcomeOf(result, "knowledge_updated");
      return result;
    };
    // A call that finds what it sends cannot be told from the last one sent again, and answers as that one did.
    const changesNothing = JSON.stringify(list ? value : [value]) === JSON.stringify(old);
    if (who === "web" || changesNothing) write();
    else
      this.asAgent(
        side,
        (at) => this.knowledgeTexts(at),
        () => this.sameAgain("knowledge", write(), write),
      );
  }

  private items({ pc }: Side): Map<string, Item> {
    const rows = pc.db
      .prepare(
        "SELECT id, text, status, updated_at AS updated, retired_at AS retired FROM outstanding_items WHERE project_id = ? ORDER BY id",
      )
      .all(pc.projectId) as unknown as Item[];
    return new Map(rows.map((row) => [row.id, row]));
  }
  private isOwn({ pc }: Side, id: string, session = this.owner): boolean {
    const row = pc.db.prepare("SELECT source_session_id AS source FROM outstanding_items WHERE id = ?").get(id);
    return row!.source === session;
  }
  private closes(side: Side): void {
    const actor = this.pick([this.owner, ...this.closers]);
    const item = this.pick([...this.items(side).values()]);
    if (!item || this.isVoided(side, actor)) return;
    const status = this.pick(["completed", "not_needed"] as const);
    const list = status === "completed" ? "resolvedOutstandingItemIds" : "supersededOutstandingItemIds";
    const result = side.pc.store.resolveOutstandingItems({ sessionId: actor, [list]: [item.id] });
    if (result.outcome !== "outstanding_items_resolved") throw new Error(JSON.stringify(result));
    const now = this.items(side).get(item.id)!;
    const act = side.acts.get(item.id);
    const did = [...result.resolvedOutstandingItemIds, ...result.supersededOutstandingItemIds].length > 0;
    const applied = (result.alreadyAppliedIds ?? []).length > 0;
    if (did !== (item.status !== now.status)) this.wrong("says closed", `${item.text} ${item.status} ${now.status}`);
    const mine = item.status === status && act?.actor === actor;
    if (applied !== mine && !this.twins(side, item)) this.wrong("already applied", `${applied} for ${item.text}`);
    if (did) {
      const own = status === "completed" ? "self_reported" : "source_session";
      side.acts.set(item.id, { by: this.isOwn(side, item.id, actor) ? own : "later_session", actor });
    }
  }
  private isVoided({ pc }: Side, id: string): boolean {
    return pc.db.prepare("SELECT voided_at AS at FROM sessions WHERE id = ?").get(id)!.at !== null;
  }
  private voids(side: Side): void {
    const sessionId = this.pick(this.closers);
    const voided = !this.isVoided(side, sessionId);
    outcomeOf(side.pc.store.setSessionVoid({ sessionId, voided, reason: "A test." }), "session_void_updated");
  }

  private imports(to: Side): void {
    const from = this.sides.find((side) => side !== to)!;
    const [before, file, was, knew] = [this.items(to), this.items(from), this.texts(to), this.knowledgeTexts(to)];
    const take: ImportTake = this.pick(["local", "file", "undecided"]);
    const strategy: ProjectDataImportStrategy = this.pick(["newer-wins", "newer-wins", "merge"]);
    this.log.push(`(${take}, ${strategy})`);
    importChoosing(to.pc.store, { bundle: fileOf(from.pc), strategy }, take);
    to.pc.store.updateProject(to.pc.projectId, { status: "tracked" });
    for (const { word } of [...this.lost(was, this.texts(to)), ...this.lost(knew, this.knowledgeTexts(to))]) {
      this.seen.importReplacedHuman = (this.seen.importReplacedHuman ?? 0) + 1;
      to.owed.add(word);
    }
    for (const id of from.wanted) to.wanted.add(id);
    for (const [id, now] of this.items(to)) this.takeAct(to, from, { now, here: before.get(id), there: file.get(id) });
  }
  /** The row is one of the two copies, so who closed it is who closed that copy. */
  private takeAct(to: Side, from: Side, { now, here, there }: { now: Item; here?: Item; there?: Item }): void {
    const same = (copy?: Item) => copy !== undefined && copy.status === now.status;
    const exact = (copy?: Item) => same(copy) && copy!.updated === now.updated;
    if (exact(here) || (same(here) && !exact(there))) return;
    const act = same(there) ? from.acts.get(now.id) : undefined;
    if (act) to.acts.set(now.id, act);
    else to.acts.delete(now.id);
  }

  /** Every word owed is in what the readers of the Session and the Knowledge get. */
  private checkFound(side: Side): void {
    const { store } = side.pc;
    const detail = store.getSessionDetail(this.owner);
    const history = store.getKnowledgeHistory({ projectRoot: side.pc.root, knowledgeId: this.knowledge, limit: 200 });
    const read = JSON.stringify([detail, history]);
    for (const word of side.owed) if (!read.includes(word)) this.wrong("not found", word);
  }
  /** Two acts of one instant that gave the item the status it has: nothing in the rows tells which one it was. */
  private twins({ pc }: Side, { id, status }: Item): boolean {
    const events = pc.db
      .prepare(
        "SELECT created_at AS at, source, actor_session_id AS actor FROM outstanding_item_events WHERE item_id = ? AND to_status = ?",
      )
      .all(id, status) as Row[];
    const kinds = new Map<string, Set<string>>();
    for (const { at, source, actor } of events) {
      const of = kinds.get(String(at)) ?? new Set();
      kinds.set(String(at), of.add(`${source} ${actor}`));
    }
    return [...kinds.values()].some((of) => of.size > 1);
  }
  /** Who closed each item, in the list, and in what voiding each closer would leave closed. */
  private checkClosers(side: Side): void {
    const items = this.items(side);
    for (const { id, status, closedBy } of closedItems(side.pc)) {
      this.seen.closersRead = (this.seen.closersRead ?? 0) + 1;
      const act = side.acts.get(id);
      const right = status === "pending" || !act ? undefined : act.by === "edit" ? "user" : act.by;
      const item = items.get(id)!;
      if (closedBy === right || (this.twins(side, item) && closedBy === "unknown")) continue;
      if (this.twins(side, item)) this.seen.twinNamed = (this.seen.twinNamed ?? 0) + 1;
      this.wrong("closed by", `${item.text} ${status}: ${closedBy} for ${right}`);
    }
    for (const session of this.closers) this.checkVoidImpact(side, items, session);
  }
  private checkVoidImpact(side: Side, items: ReadonlyMap<string, Item>, session: string): void {
    const impact = side.pc.store.getSessionVoidImpact(session);
    if (impact.outcome !== "session_void_impact") return;
    const closed = [...items.values()].filter(
      ({ id, status }) =>
        status !== "pending" && side.acts.get(id)?.actor === session && !this.isOwn(side, id, session),
    );
    const unsure = [...items.values()].some((item) => this.twins(side, item));
    if (impact.outstandingItems.closed !== closed.length && !unsure)
      this.wrong("void impact", `${impact.outstandingItems.closed} for ${closed.length}`);
  }
}

/** The two computers a run of segments shares. */
export const pairOf = (): [Pc, Pc] => [inMemory("A"), inMemory("B")];
/** In memory, so an import makes no backup file of its own first: that is two thirds of the time of a sequence. */
function inMemory(name: string): Pc {
  const pc = openPc(name, ":memory:", "");
  pc.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  return pc;
}
