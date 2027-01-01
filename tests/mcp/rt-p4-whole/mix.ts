// A person, two Agents and two computers that take each other's files, in every order a seed gives. What a person
// wrote, what a tab was opened over and which changes a computer has seen are kept here, and never asked of the product.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  knowledgeContentOf,
  type ImportTake,
  type KnowledgeRecord,
  type KnowledgePersonWrite,
} from "../../../packages/core/src/index.js";
import { buildProjections } from "../../helpers/build-projections.js";
import { IMPORT_PATHS, importInputThrough } from "../../helpers/import-paths.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { base, fileOf, type Pc } from "../../storage/rt-p4-core/world.js";
import { random } from "../../storage/rt-stale-write/model.js";
import {
  agentAnswers,
  checkAnswers,
  personAnswers,
  recordText,
  rowsOf,
  type Answers,
  type ItemStatus,
  type Row,
} from "./mix-judge.js";

export interface Wrong {
  kind: string;
  text: string;
}
/** A write a person's tab holds ready. `basis` reads what it rests on; `shown` is that as the tab was opened. */
interface Press {
  what: string;
  side: Side;
  /** The record it is of, `table id`. */
  record: string;
  basis(): string;
  shown: string;
  /** Whether the product says it stored it. */
  send(): boolean;
  stored: boolean;
}
interface Side {
  pc: Pc;
  /** The words of a person that have to be found here. */
  words: Set<string>;
  /** By record: the changes of it that this computer has. */
  changes: Map<string, Set<number>>;
  purged: Set<string>;
}
interface Choice {
  record: string;
  asked: boolean;
  take: Exclude<ImportTake, "newer">;
}
interface Copies {
  here: ReadonlyMap<string, string>;
  file: ReadonlyMap<string, string>;
  now: ReadonlyMap<string, string>;
}

/** What a person decides or writes in a row of each table; other columns are the product's own. */
const DECIDED: Readonly<Record<string, readonly string[]>> = {
  sessions: ["title", "summary", "work_summary_json", "verification_json", "voided_at"],
  outstanding_items: ["status"],
  session_decisions: ["review_status", "reviewed_by"],
  knowledge: ["title", "body", "tags_json", "applies_to_json", "status"],
};
const COMPLETED = JSON.stringify(["completed"]);
const PAGES = "knowledge_pages";
const SLUG = "gates";
const VERIFIED = ["passed", "passed", "failed"] as const;
const TAKES: readonly ImportTake[] = ["local", "file", "newer", "undecided"];
const MAX_TABS = 6;
type Changes = ReadonlySet<number>;
const NONE: Changes = new Set();

const picked = (row: Row, columns: readonly string[]) => JSON.stringify(columns.map((column) => row[column]));
const wordsIn = (text: string): string[] => text.match(/HUMAN\d+x/g) ?? [];

/** By record: when what it says last changed on this computer. */
const changeTimes = (pc: Pc): Map<string, string> =>
  new Map(
    Object.keys(DECIDED).flatMap((table) =>
      rowsOf(pc, table).map(
        (row) => [`${table} ${row.id}`, String(row.content_updated_at ?? row.reviewed_at ?? row.updated_at)] as const,
      ),
    ),
  );

/** The steps in a copy of a Session, whose third decided column is its work summary. */
const stepsIn = (copy: string): string[] => {
  const [, , summary] = JSON.parse(copy) as string[];
  return (JSON.parse(summary ?? "{}") as { nextSteps?: string[] }).nextSteps ?? [];
};

type Copy = string | undefined;
function rightCopy(row: { mine: Copy; other: Copy; take: Choice["take"]; asked: boolean; newer: boolean }): Copy {
  const file = row.mine === undefined || (row.asked ? row.take === "file" : row.newer);
  return file ? row.other : row.mine;
}

const newerSide = (here = "", there = ""): Choice["take"] =>
  here === there ? "undecided" : here < there ? "file" : "local";

const seenOf = (record: KnowledgeRecord): NonNullable<KnowledgePersonWrite["basedOn"]> => ({
  ...knowledgeContentOf(record),
  ...(record.conventionConfirmedAt ? { conventionConfirmedAt: record.conventionConfirmedAt } : {}),
  ...(record.conventionWithdrawal ? { conventionWithdrawal: record.conventionWithdrawal } : {}),
});

export class Mix {
  readonly wrongs: Wrong[] = [];
  readonly seen: Record<string, number> = {};
  private readonly log: string[] = [];
  private readonly rnd: ReturnType<typeof random>;
  private readonly sides: [Side, Side];
  /** By a person's word: the record it was written in. */
  private readonly writtenIn = new Map<string, string>();
  private readonly tabs: Press[] = [];
  private made = 0;

  constructor(
    pcs: readonly [Pc, Pc],
    private readonly seed: number,
    private readonly wait: (ms: number) => void,
    private readonly canPurge: boolean,
  ) {
    this.rnd = random(seed);
    const [a, b] = pcs.map((pc): Side => {
      const root = join(base, `mix-${seed}`);
      return {
        pc: { ...pc, root },
        words: new Set(),
        changes: new Map(),
        purged: new Set(),
      };
    }) as [Side, Side];
    this.sides = [a, b];
    mkdirSync(a.pc.root, { recursive: true });
    a.pc.projectId = a.pc.store.addProject(`Mix ${seed}`, a.pc.root).id;
    a.pc.store.updateProject(a.pc.projectId, { status: "tracked" });
    b.pc.projectId = a.pc.projectId;
  }

  run(steps: number): void {
    const [a, b] = this.sides;
    this.step("both have it", () => {
      for (const act of [() => this.work(a), () => this.record(a), () => this.agentPage(a)]) this.act(a, act);
      this.imports(b, a);
    });
    for (let at = 0; at < steps && this.wrongs.length === 0; at += 1) {
      const side = this.rnd.pick(this.sides);
      const [name, act] = this.rnd.pick(this.acts(side));
      this.step(`${side.pc.name} ${name}`, act);
    }
  }

  /** What an Agent is told at the end, by a client of each computer. */
  async askAgents(clients: readonly Client[]): Promise<void> {
    for (const [at, { pc }] of this.sides.entries()) {
      buildProjections(pc.store);
      this.check(pc, await agentAnswers(pc, clients[at]!));
    }
  }

  private check(pc: Pc, answers: Answers): void {
    checkAnswers(pc, answers, (kind, text) => this.wrong(kind, text));
  }

  private step(name: string, act: () => unknown): void {
    this.wait(this.rnd.chance(0.1) ? 0 : 1_000 + this.rnd.below(60_000));
    this.log.push(name);
    this.count(name.replace(/^[AB] /, ""));
    act();
    for (const side of this.sides) {
      const text = recordText(side.pc);
      for (const word of side.words)
        if (!text.includes(word)) this.wrong("lost", `${word} of ${this.writtenIn.get(word)} on ${side.pc.name}`);
      this.check(side.pc, personAnswers(side.pc));
    }
  }

  private acts(side: Side): Array<[string, () => unknown]> {
    const local = (name: string, act: () => unknown): [string, () => unknown] => [name, () => this.act(side, act)];
    const [other] = this.sides.filter((one) => one !== side) as [Side];
    return [
      local("agent works", () => this.work(side)),
      local("agent works", () => this.work(side)),
      local("agent rewrites", () => this.rewrite(side)),
      local("agent rewrites", () => this.rewrite(side)),
      local("agent records", () => this.record(side)),
      local("agent updates a rule", () => this.agentKnowledge(side)),
      local("agent reviews items", () => this.cleanup(side)),
      local("agent reviews decisions", () => this.review(side)),
      local("agent saves a page", () => this.agentPage(side)),
      local("void or restore", () => this.voids(side)),
      local("void or restore", () => this.voids(side)),
      local("purge", () => this.purges(side)),
      ["tab opened", () => this.open(side)],
      ["tab opened", () => this.open(side)],
      ["fresh save", () => this.press(this.open(side))],
      ["fresh save", () => this.press(this.open(side))],
      ["fresh save", () => this.press(this.open(side))],
      ["old tab saves", () => this.press(this.pick(this.tabs))],
      ["old tab saves", () => this.press(this.pick(this.tabs))],
      ["import", () => this.imports(side, other)],
      ["import", () => this.imports(side, other)],
      ["import", () => this.imports(side, other)],
    ];
  }

  private wrong(kind: string, text: string): void {
    this.wrongs.push({ kind, text: `${text} (seed ${this.seed}: ${this.log.join(", ")})` });
  }
  private count(name: string): void {
    this.seen[name] = (this.seen[name] ?? 0) + 1;
  }
  /** Often the first, so that the acts of a sequence meet on one record. */
  private pick<T>(from: readonly T[]): T | undefined {
    return from.length === 0 || this.rnd.chance(0.5) ? from[0] : this.rnd.pick(from);
  }
  private key(): string {
    return `${this.seed}-${(this.made += 1)}`;
  }
  /** A word nobody else writes. A person's is looked for from then on. */
  private word(record?: string): string {
    this.made += 1;
    if (!record) return `Agent${this.made}x`;
    const word = `HUMAN${this.made}x`;
    this.writtenIn.set(word, record);
    return word;
  }

  /** By record: what is decided in it on this computer. */
  private copies({ pc }: Side): Map<string, string> {
    const tables = Object.entries(DECIDED).flatMap(([table, columns]) =>
      rowsOf(pc, table).map((row): [string, string] => [`${table} ${row.id}`, picked(row, columns)]),
    );
    const pages = rowsOf(pc, PAGES).map((row): [string, string] => [`${PAGES} ${row.id}`, String(row.sections_json)]);
    return new Map([...tables, ...pages]);
  }
  /** Does it, and notes which records it changed. */
  private act(side: Side, does: () => unknown): void {
    const before = this.copies(side);
    does();
    for (const [record, value] of this.copies(side)) if (before.get(record) !== value) this.changed(side, record);
  }
  private changed(side: Side, record: string): void {
    side.changes.set(record, new Set(side.changes.get(record)).add((this.made += 1)));
  }

  private live({ pc }: Side): Row[] {
    return rowsOf(pc, "sessions").filter(({ voided_at: voided }) => voided === null);
  }
  private pending(side: Side): Row[] {
    const live = new Set(this.live(side).map(({ id }) => id));
    return rowsOf(side.pc, "outstanding_items").filter(
      (row) => row.status === "pending" && live.has(row.source_session_id),
    );
  }
  private some(rows: readonly Row[], most: number): string[] {
    return rows.filter(() => this.rnd.chance(0.5)).slice(0, most).map(({ id }) => String(id)); // prettier-ignore
  }

  private work(side: Side): void {
    const steps = Array.from({ length: this.rnd.below(3) }, () => this.word());
    const rules = rowsOf(side.pc, "knowledge").filter(({ status }) => status === "active");
    const left = { origin: "user_requested", places: steps.slice(0, 1).map((place) => ({ place, nextStep: 0 })) };
    const result = side.pc.store.finalizeSession({
      projectRoot: side.pc.root,
      idempotencyKey: this.key(),
      title: this.word(),
      summary: this.word(),
      changedFiles: ["src/gate.ts"],
      verification: { status: this.rnd.pick(VERIFIED) },
      workSummary: {
        outcomes: [this.word()],
        scope: [],
        verification: [],
        decisions: [
          { text: this.word(), origin: "agent_autonomous" },
          ...(steps.length > 0 ? [{ text: this.word(), ...left, origin: "user_requested" as const }] : []),
        ],
        nextSteps: steps,
      },
      resolvedOutstandingItemIds: this.some(this.pending(side), 2),
      ...(this.rnd.chance(0.2) ? { contradictedKnowledgeIds: this.some(rules, 1) } : {}),
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
  }

  private rewrite(side: Side): void {
    const sessionId = String(this.pick(this.live(side))?.id ?? "");
    if (!sessionId) return;
    const { store } = side.pc;
    const lists = () => ({ [this.rnd.pick(["outcomes", "nextSteps", "decisions"] as const)]: [this.word()] });
    this.rnd.pick([
      () => store.updateSessionTitle({ sessionId, title: this.word() }),
      () => store.updateSessionSummary({ sessionId, idempotencyKey: this.key(), summary: this.word() }, "agent"),
      () =>
        store.updateSessionWorkSummary(
          { sessionId, idempotencyKey: this.key(), mode: "patch", workSummary: lists() },
          "agent",
        ),
    ])();
  }

  private record({ pc }: Side): void {
    const sessionId = this.pick(rowsOf(pc, "sessions").filter(({ voided_at: voided }) => voided === null))?.id;
    const result = pc.store.recordKnowledge(
      {
        projectRoot: pc.root,
        idempotencyKey: this.key(),
        kind: "gotcha",
        title: this.word(),
        body: this.word(),
        ...(sessionId ? { sessionId: String(sessionId) } : {}),
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(result));
  }
  private agentKnowledge({ pc }: Side): void {
    const rule = this.pick(rowsOf(pc, "knowledge"));
    if (!rule) return;
    const change = this.rnd.pick([{ body: this.word() }, { title: this.word() }, { status: "archived" as const }]);
    pc.store.updateKnowledge({ projectRoot: pc.root, knowledgeId: String(rule.id), ...change }, "agent");
  }

  private cleanup(side: Side): void {
    const { store, projectId } = side.pc;
    const items = this.some(this.pending(side), 2);
    const evidence = this.some(this.live(side), 2);
    if (items.length === 0 || evidence.length === 0) return;
    const made = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: this.key() });
    if (!("request" in made)) return;
    const status = this.rnd.pick(["completed", "not_needed"] as const);
    store.submitOutstandingCleanupProposals({
      requestId: made.request.id,
      idempotencyKey: this.key(),
      examinedItemIds: items,
      proposals: items.map((itemId) => ({ itemId, status, reason: this.word(), evidenceSessionIds: evidence })),
    });
  }
  private review({ pc }: Side): void {
    const asked = pc.store.requestAgentReview({ projectRoot: pc.root, idempotencyKey: this.key() });
    if (!("request" in asked)) return;
    const context = pc.store.getAgentReviewContext({ requestId: asked.request.id });
    if (context.outcome !== "agent_review_context") return;
    const verdicts = rowsOf(pc, "session_decisions").flatMap(({ id }) => {
      const item = context.items.find((one) => one.kind === "decision" && one.id === id);
      if (!item?.seen || this.rnd.chance(0.5)) return [];
      const verdict = { itemKind: "decision", verdict: "reject", reason: this.word() } as const;
      return [{ ...verdict, itemId: item.id, seen: item.seen }];
    });
    if (verdicts.length === 0) return;
    pc.store.submitAgentReviewVerdicts({ requestId: asked.request.id, idempotencyKey: this.key(), verdicts });
  }

  private agentPage(side: Side): void {
    const page = { projectRoot: side.pc.root, slug: SLUG };
    side.pc.store.requestKnowledgePageUpdate({ ...page, title: "Gates", question: "Which gates are there?" });
    const cited = this.pick(this.live(side));
    if (!cited) return;
    const sections = [{ heading: "Gates", content: this.word(), sourceSessionIds: [String(cited.id)] }];
    const saved = side.pc.store.saveKnowledgePage({ ...page, idempotencyKey: this.key(), sections });
    this.count(saved.outcome);
  }

  private voids({ pc }: Side): void {
    const session = this.pick(rowsOf(pc, "sessions"));
    if (!session) return;
    const voided = session.voided_at === null;
    pc.store.setSessionVoid({ sessionId: String(session.id), voided, ...(voided ? { reason: this.word() } : {}) });
  }
  private purges(side: Side): void {
    const session = this.pick(rowsOf(side.pc, "sessions").filter(({ voided_at: voided }) => voided !== null));
    if (!session || !this.canPurge) return;
    const { outcome } = side.pc.store.deleteSession(String(session.id));
    this.count(outcome);
    side.purged.add(String(session.id));
    for (const word of side.words) if (this.writtenIn.get(word) === `sessions ${session.id}`) side.words.delete(word);
  }

  /** A tab on some record, and the write it will send. */
  private open(side: Side): Press | undefined {
    const press = this.rnd.pick([
      () => this.sessionTab(side),
      () => this.sessionTab(side),
      () => this.itemTab(side),
      () => this.itemTab(side),
      () => this.decisionTab(side),
      () => this.knowledgeTab(side),
      () => this.knowledgeTab(side),
      () => this.pageTab(side),
    ])();
    if (!press) return undefined;
    this.tabs.push(press);
    if (this.tabs.length > MAX_TABS) this.tabs.shift();
    return press;
  }
  private tab(side: Side, record: string, columns: readonly string[], send: () => boolean, what: string): Press {
    const [table, id] = record.split(" ") as [string, string];
    const read = side.pc.db.prepare(`SELECT * FROM ${table} WHERE id = ?`);
    const basis = () => {
      const row = read.get(id) as Row | undefined;
      return row ? picked(row, columns) : "gone";
    };
    return { what, side, record, basis, shown: basis(), send, stored: false };
  }

  private sessionTab(side: Side): Press | undefined {
    const row = this.pick(this.live(side));
    if (!row) return undefined;
    const sessionId = String(row.id);
    const record = `sessions ${sessionId}`;
    const { session } = side.pc.store.getSessionDetail(sessionId)!;
    const steps = session.workSummary?.nextSteps ?? [];
    const words = this.rnd.pick([
      () => ({ title: this.word(record) }),
      () => ({ summary: this.word(record) }),
      () => ({ workSummary: { outcomes: [this.word(record)] } }),
      () => ({ workSummary: { nextSteps: [...steps.slice(1), this.word(record)] } }),
    ])();
    const sent = { sessionId, idempotencyKey: this.key(), baseVersion: session.writeRevision!, ...words };
    const send = () => side.pc.store.saveSessionEdits(sent, "web").outcome === "session_edits_saved";
    return this.tab(side, record, DECIDED.sessions!, send, Object.keys(words).join());
  }

  private itemTab(side: Side): Press | undefined {
    const row = this.pick(rowsOf(side.pc, "outstanding_items"));
    if (!row) return undefined;
    const [id, status] = [String(row.id), row.status as ItemStatus];
    const list = side.pc.store.listOutstandingItems({ projectId: side.pc.projectId, status, pageSize: 200 });
    const version = "items" in list ? list.items.find((item) => item.id === id)?.version : undefined;
    if (!version) return undefined;
    const next = this.rnd.pick((["pending", "completed", "not_needed"] as const).filter((one) => one !== status));
    const seen = { expectedStatus: status, versions: { [id]: version } };
    const send = () =>
      side.pc.store.updateOutstandingItemStatus(id, next, "web", seen).outcome === "outstanding_item_updated";
    return this.tab(side, `outstanding_items ${id}`, ["text", "status", "updated_at"], send, next);
  }

  private decisionTab(side: Side): Press | undefined {
    const row = this.pick(rowsOf(side.pc, "session_decisions").filter(({ origin }) => origin === "agent_autonomous"));
    if (!row) return undefined;
    const sent = {
      projectRoot: side.pc.root,
      decisionId: String(row.id),
      reviewStatus: this.rnd.pick(["confirmed", "rejected"] as const),
      expectedStatus: row.review_status as "pending" | "confirmed" | "rejected",
    };
    const send = () => side.pc.store.reviewSessionDecision(sent).outcome === "session_decision_reviewed";
    return this.tab(side, `session_decisions ${row.id}`, ["review_status"], send, sent.reviewStatus);
  }

  private knowledgeTab(side: Side): Press | undefined {
    const row = this.pick(rowsOf(side.pc, "knowledge"));
    if (!row) return undefined;
    const { store, root: projectRoot } = side.pc;
    const target = { projectRoot, knowledgeId: String(row.id) };
    const record = `knowledge ${row.id}`;
    const answer = store.getKnowledgeHistory({ ...target, limit: 1 });
    if (answer.outcome !== "knowledge_history") return undefined;
    const says = { basedOn: seenOf(answer.knowledge), operationId: randomUUID() };
    const update = (change: object) => () =>
      store.updateKnowledgeByPerson({ ...target, ...change, ...says }).outcome === "knowledge_updated";
    const archived = row.status === "archived";
    const mark = () =>
      store.setKnowledgeConvention({ ...target, confirmed: row.convention_confirmed_at === null, ...says }).outcome ===
      "knowledge_updated";
    return this.rnd.pick([
      () => this.tab(side, record, ["body"], update({ body: this.word(record) }), "body"),
      () => this.tab(side, record, ["title"], update({ title: this.word(record) }), "title"),
      () => this.tab(side, record, ["title", "body", "applies_to_json"], update({ confirm: true }), "confirm"),
      () =>
        this.tab(
          side,
          record,
          ["title", "body", "status"],
          update({ status: archived ? "active" : "archived" }),
          archived ? "restore" : "archive",
        ),
      () => this.tab(side, record, ["title", "body", "applies_to_json", "convention_confirmed_at"], mark, "convention"),
    ])();
  }

  private pageTab(side: Side): Press | undefined {
    const [row] = rowsOf(side.pc, PAGES);
    const cited = this.pick(this.live(side));
    if (!row || !cited || row.version === 0) return undefined;
    const record = `${PAGES} ${row.id}`;
    const sections = [{ heading: "Gates", content: this.word(record), sourceSessionIds: [String(cited.id)] }];
    const sent = { pageId: String(row.id), sections, baseVersion: Number(row.version) };
    const send = () => side.pc.store.updateKnowledgePage(sent).outcome === "knowledge_page_updated";
    return this.tab(side, record, ["title", "sections_json"], send, "page");
  }

  /** Stored only over what the tab showed; a refusal, and a write sent again, leave everything as it was. */
  private press(tab: Press | undefined): void {
    if (!tab) return;
    const { side, record } = tab;
    this.log.push(`(${side.pc.name} ${record.slice(0, 14)} ${tab.what})`);
    const [now, before, words] = [tab.basis(), recordText(side.pc), wordsIn(this.copies(side).get(record) ?? "")];
    let answered = false;
    this.act(side, () => (answered = tab.send()));
    const wrote = recordText(side.pc) !== before;
    if (tab.stored && wrote) this.wrong("resend", `${tab.what} of ${record} changed something`);
    if (!answered && wrote) this.wrong("refused", `${tab.what} of ${record} wrote something`);
    if (tab.stored) return;
    if (wrote && now !== tab.shown) this.wrong("stale", `${tab.what} of ${record}: ${tab.shown} was ${now}`);
    this.count(answered ? "stored" : now === tab.shown ? `refused over the same ${tab.what}` : "refused as stale");
    if (!answered) return;
    tab.stored = true;
    this.replaced(side, record, words);
  }
  /** The words a person took away are theirs to lose; those they wrote are looked for from now on. */
  private replaced(side: Side, record: string, before: readonly string[]): void {
    const now = wordsIn(this.copies(side).get(record) ?? "");
    for (const word of before) if (!now.includes(word)) side.words.delete(word);
    for (const word of now) side.words.add(word);
  }

  private imports(to: Side, from: Side): void {
    const [here, file] = [this.copies(to), this.copies(from)];
    const [take, path] = [this.rnd.pick(TAKES), this.rnd.pick(IMPORT_PATHS)];
    this.log.push(`(${take})`);
    const input = importInputThrough(path, fileOf(from.pc), { strategy: "newer-wins" });
    const marks = this.marked(to);
    const [changedHere, changedThere] = [changeTimes(to.pc), changeTimes(from.pc)];
    const { asked, conventionsWithdrawn } = importChoosing(to.pc.store, input, take);
    const lost = marks.filter((id) => !this.marked(to).includes(id)).length;
    if (lost > (conventionsWithdrawn ?? 0)) this.wrong("mark", `${lost} went, ${conventionsWithdrawn} told`);
    to.pc.store.updateProject(to.pc.projectId, { status: "tracked" });
    const chosen = new Set(asked.map(({ table, id }) => `${table} ${id}`));
    this.seen.asked = (this.seen.asked ?? 0) + chosen.size;
    const copies = { here, file, now: this.copies(to) };
    for (const record of file.keys()) {
      const newer = newerSide(changedHere.get(record), changedThere.get(record));
      this.settle(to, from, copies, { record, asked: chosen.has(record), take: take === "newer" ? newer : take });
    }
    this.carried(to, from, copies);
  }

  /** A record that came with the file brings every word of it, its history's too. */
  private carried(to: Side, from: Side, { here, file, now }: Copies): void {
    const text = recordText(to.pc);
    for (const word of from.words) {
      const record = this.writtenIn.get(word)!;
      const taken = now.get(record) === file.get(record) && now.get(record) !== here.get(record);
      if (text.includes(word)) to.words.add(word);
      else if (taken) this.wrong("not carried", `${word} of ${record}`);
    }
  }
  private marked({ pc }: Side): string[] {
    return rowsOf(pc, "knowledge").flatMap(({ id, convention_confirmed_at: at }) => (at === null ? [] : [String(id)]));
  }

  /** What one record has to be after a file came: of the side that had seen the other's changes, or the one chosen. */
  private settle(to: Side, from: Side, copies: Copies, choice: Choice): void {
    const { record, asked, take } = choice;
    if (record.startsWith(PAGES) || !copies.now.has(record)) return;
    const [ours, theirs] = [to, from].map(({ changes }) => changes.get(record) ?? NONE) as [Changes, Changes];
    const news = [...theirs].some((change) => !ours.has(change));
    const own = [...ours].some((change) => !theirs.has(change));
    const [mine, other, is] = [copies.here, copies.file, copies.now].map((copy) => copy.get(record));
    const right = rightCopy({ mine, other, take, asked, newer: news && !own });
    const unasked = news && own && !asked && mine !== other;
    if (unasked || is !== right) this.notRight(from, copies, choice, `${is} for ${right}`);
    if (asked && take === "undecided") return;
    if (news || asked) to.changes.set(record, new Set([...ours, ...theirs]));
    if (![mine, other].includes(is)) this.changed(to, record);
  }

  /** Wrong, but for a status that leaving the list gave or took: only that may go without a question. */
  private notRight(from: Side, { here, file, now }: Copies, { record, asked, take }: Choice, text: string): void {
    const concluded = now.get(record) !== COMPLETED && [here.get(record), file.get(record)].includes(COMPLETED);
    if (!asked && !concluded && this.goesWithItsText(from, record, here)) return;
    this.wrong("import", `${record} ${asked ? take : "unasked"}: ${text}`);
  }

  /**
   * An item that one side closed only by leaving the step out of its text: that is nobody's conclusion, so it goes with
   * the text of the Session that stands, and a status somebody gave stands before it.
   */
  private goesWithItsText(from: Side, record: string, here: ReadonlyMap<string, string>): boolean {
    const [table, id] = record.split(" ");
    if (table !== "outstanding_items") return false;
    const item = rowsOf(from.pc, table).find((row) => row.id === id)!;
    const session = `sessions ${item.source_session_id}`;
    const texts = [here.get(session), this.copies(from).get(session)];
    return texts.some((text) => text !== undefined && !stepsIn(text).includes(String(item.text)));
  }
}
