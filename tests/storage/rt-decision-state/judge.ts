// The judge of the red team of #747. It never reads `left_json`, the item events or the product's formula. Each write
// of a Session carries a tag in its outcomes, and each change of an item a time of its own, so the tag a computer holds
// says which write stands there and `updated_at` which change of an item does; what they meant is kept here.
import { createHash } from "node:crypto";
import type { DecisionFollowUpState, ProjectDataExport, ProjectDataRow } from "../../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { randomFrom } from "../../helpers/random-text.js";

/** A step by its words, or a part nobody spoke for. */
type Part = string | null;
interface Said {
  rule: boolean;
  parts: Part[];
}
/** What a write left standing: the list, and of each decision every answer that may be read of it. */
interface Standing {
  steps: string[];
  decisions: Map<string, Said[]>;
}
type Gain = "open" | "closed" | "none";
interface Change {
  status: "pending" | "completed" | "not_needed";
  by: "hand" | "list" | "left" | "session";
  actor?: string;
}
export interface Pc {
  store: WorkIntelligenceStore;
  projectId: string;
  root: string;
}
interface Known {
  /** By Session: the tag of the write that stands here, and what it said. */
  standing: Map<string, Standing>;
}

const RANK = ["done", "not_needed", "unknown", "open"] as const;
type Plain = (typeof RANK)[number];

/** Words that no two steps share, so none reads as another one reworded. */
const words = (name: string) =>
  createHash("sha256")
    .update(name)
    .digest("hex")
    .slice(0, 27)
    .replace(/(.{9})/g, "$1 ")
    .trim();

const withoutLeft = (bundle: ProjectDataExport): ProjectDataExport =>
  ({
    ...bundle,
    tables: {
      ...bundle.tables,
      session_decisions: bundle.tables.session_decisions.map(({ left_json: _, ...row }: ProjectDataRow) => row),
    },
  }) as ProjectDataExport;

export interface Options {
  seed: number;
  tick: () => number;
}

export class History {
  private readonly upTo: (count: number) => number;
  private readonly known: Known[];
  /** The changes of an item by the time they were given: `words of the step` + `updated_at`. */
  private readonly changes = new Map<string, Change>();
  private names = 0;
  public readonly told: string[] = [];
  public compared = 0;
  public readonly reached = new Set<string>();

  public constructor(
    private readonly pcs: readonly Pc[],
    private readonly options: Options,
  ) {
    this.upTo = randomFrom(options.seed);
    this.known = pcs.map(() => ({ standing: new Map() }));
  }

  /** The draws of this history, for who plays it. */
  public draw = (count: number) => this.upTo(count);
  private chance = (share: number) => this.upTo(1_000) < share * 1_000;
  private one = <T>(list: readonly T[]): T => list[this.upTo(list.length)]!;
  private some = <T>(list: readonly T[], share: number): T[] => list.filter(() => this.chance(share));
  private name = (kind: string) => `${kind}${this.options.seed}.${(this.names += 1)}`;
  private db = (at: number) => this.pcs[at]!.store.databaseHandle;

  private items(at: number) {
    return this.db(at)
      .prepare(
        `SELECT i.id, i.text, i.status, i.updated_at AS changed, i.retired_at IS NULL AS listed, i.source_session_id AS session,
                s.voided_at IS NOT NULL AS voided FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
         WHERE i.project_id = ? ORDER BY i.source_session_id, i.position`,
      )
      .all(this.pcs[at]!.projectId) as Array<{
      id: string;
      text: string;
      status: Change["status"];
      changed: string;
      listed: number;
      session: string;
      voided: number;
    }>;
  }

  private sessions(at: number) {
    return this.db(at)
      .prepare(
        "SELECT id, voided_at IS NOT NULL AS voided, work_summary_json AS json FROM sessions WHERE project_id = ? ORDER BY completed_at, id",
      )
      .all(this.pcs[at]!.projectId)
      .map((row) => ({
        id: String(row.id),
        voided: row.voided === 1,
        tag: String((JSON.parse(String(row.json ?? "{}")) as { outcomes?: string[] }).outcomes?.[0]),
        steps: ((JSON.parse(String(row.json ?? "{}")) as { nextSteps?: string[] }).nextSteps ?? []) as string[],
      }));
  }

  /** Learns the time of every change made since `before` on this computer. */
  private learn(at: number, before: ReturnType<History["items"]>, changeOf: (text: string, session: string) => Change) {
    const old = new Map(before.map((item) => [item.id, `${item.status} ${item.changed}`]));
    for (const item of this.items(at)) {
      if (old.get(item.id) === `${item.status} ${item.changed}`) continue;
      const change = changeOf(item.text, item.session);
      if (change.status !== item.status)
        throw new Error(`${item.text} is ${item.status}, told ${JSON.stringify(change)}`);
      this.changes.set(`${item.id} ${item.changed}`, change);
    }
  }

  private saying(steps: readonly string[], share: number): Said | undefined {
    if (!this.chance(share)) return undefined;
    return { rule: this.chance(0.25), parts: [...this.some(steps, 0.45), ...(this.chance(0.06) ? [null] : [])] };
  }

  private sent(text: string, said: Said | undefined, steps: readonly string[]) {
    if (!said)
      return this.chance(0.3) ? { text, origin: "user_requested", rule: true } : { text, origin: "user_requested" };
    const places = said.parts.map((part) => ({ place: "A place", nextStep: part === null ? 19 : steps.indexOf(part) }));
    return {
      text,
      origin: "user_requested",
      places: said.rule && places.length === 0 && this.chance(0.5) ? [] : [{ place: "A finished place" }, ...places],
      ...(said.rule ? { rule: true } : {}),
    };
  }

  private newDecisions(steps: readonly string[]) {
    return Array.from({ length: 1 + this.upTo(3) }, () => ({
      text: this.name("Decision "),
      said: this.saying(steps, 0.8),
    }));
  }

  private summary(tag: string, decisions: Array<{ text: string; said?: Said | undefined }>, steps: string[]) {
    return {
      outcomes: [tag],
      scope: [],
      verification: [],
      decisions: decisions.map(({ text, said }) => this.sent(text, said, steps)),
      nextSteps: steps,
    };
  }

  /** The time just after the last of the Sessions some items are of, or of the first Session of all for no item. */
  private justAfter(at: number, items: ReturnType<History["items"]>): string | undefined {
    const all = this.db(at)
      .prepare("SELECT id, completed_at AS time FROM sessions WHERE project_id = ? ORDER BY completed_at")
      .all(this.pcs[at]!.projectId);
    const theirs = all.filter(({ id }) => items.some((item) => item.session === id));
    const last = theirs.at(-1) ?? all[0];
    return last && new Date(Date.parse(String(last.time)) + 1).toISOString();
  }

  public save(at: number): void {
    const { store, root } = this.pcs[at]!;
    const steps = Array.from({ length: this.upTo(4) }, () => words(this.name("step")));
    const decisions = this.newDecisions(steps);
    const key = this.name("key");
    const tag = this.name("tag");
    const open = this.items(at).filter(({ status, voided }) => status === "pending" && !voided);
    const closed = this.some(open, 0.35);
    const replaced = steps.length > 0 ? this.some(closed, 0.3) : [];
    const resolved = closed.filter((item) => !replaced.includes(item));
    const before = this.items(at);
    // Work done a while ago and only recorded now: after the Sessions whose items it closes, before much of the rest.
    const completedAt = this.chance(0.3) ? this.justAfter(at, closed) : undefined;
    const finalize = (over: object) => {
      this.options.tick();
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: "Fictional work.",
        changedFiles: [],
        verification: { status: "passed" },
        ...(completedAt ? { completedAt } : {}),
        ...over,
      } as never);
      if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
      return result.session.id;
    };
    // A start record of another list, which the save completes.
    if (this.chance(0.15))
      finalize({
        verification: { status: "in_progress" },
        workSummary: this.summary(tag, [{ text: decisions[0]!.text }], []),
      });
    const request = {
      workSummary: this.summary(tag, decisions, steps),
      resolvedOutstandingItemIds: resolved.map(({ id }) => id),
      supersededOutstandingItemIds: replaced.map(({ id }) => id),
    };
    const session = finalize(request);
    this.told.push(
      `${at} save ${JSON.stringify({ session, completedAt, steps, decisions, resolved: resolved.map((i) => i.text), replaced: replaced.map((i) => i.text) })}`,
    );
    this.learn(at, before, (text) =>
      steps.includes(text)
        ? { status: "pending", by: "list" }
        : {
            status: replaced.some((item) => item.text === text) ? "not_needed" : "completed",
            by: "session",
            actor: session,
          },
    );
    this.known[at]!.standing.set(session, {
      steps,
      decisions: new Map(decisions.map(({ text, said }) => [text, [said ?? { rule: false, parts: [null] }]])),
    });
    if (this.chance(0.1)) finalize(request);
  }

  public rewrite(at: number): void {
    const { store } = this.pcs[at]!;
    const session = this.one(this.sessions(at).filter(({ voided }) => !voided));
    if (!session) return this.save(at);
    const held = this.known[at]!.standing.get(session.id)!;
    const rows = this.items(at).filter((item) => item.session === session.id);
    const kept = session.steps.filter(() => this.chance(0.75));
    // Common words are what two computers may write apart, or a list may take back.
    const more = this.chance(0.45)
      ? [this.chance(0.4) ? words(`common ${session.id} ${this.upTo(2)}`) : words(this.name("step"))]
      : [];
    const back = this.chance(0.15)
      ? rows
          .filter(({ listed }) => !listed)
          .slice(0, 1)
          .map(({ text }) => text)
      : [];
    const steps = [...new Set([...more, ...back, ...(this.chance(0.3) ? kept.reverse() : kept)])];
    const share = this.chance(0.5) ? 0.7 : 0;
    const texts = [...held.decisions.keys()].filter((_, place) => place === 0 || !this.chance(0.1));
    const decisions = texts.map((text) => ({
      text: this.chance(0.08) ? this.name("Decision ") : text,
      said: this.saying(steps, share),
    }));
    if (this.chance(0.1)) decisions.push(...this.newDecisions(steps).slice(0, 1));
    const quiet = share === 0 && this.chance(0.6);
    const tag = this.name("tag");
    const whole = this.summary(tag, decisions, steps);
    const workSummary = quiet ? { outcomes: whole.outcomes, nextSteps: steps } : whole;
    const way = this.upTo(4);
    const before = this.items(at);
    this.options.tick();
    const base = { sessionId: session.id, idempotencyKey: this.name("key") };
    const write = () =>
      way < 3
        ? store.updateSessionWorkSummary(
            { ...base, mode: quiet ? "patch" : this.names % 2 ? "patch" : "replace", workSummary } as never,
            way === 2 ? "web" : "agent",
          ).outcome
        : store.saveSessionEdits(
            {
              ...base,
              baseVersion: store.getSessionDetail(session.id)!.session.writeRevision,
              workSummary,
            } as never,
            "web",
          ).outcome;
    const outcome = write();
    if (!["work_summary_updated", "session_edits_saved"].includes(outcome)) throw new Error(outcome);
    this.told.push(
      `${at} rewrite ${JSON.stringify({ session: session.id, way, quiet, steps, decisions: quiet ? "-" : decisions })}`,
    );
    this.learn(at, before, (text) =>
      steps.includes(text)
        ? { status: "pending", by: "list" }
        : { status: "not_needed", by: "left", actor: session.id },
    );
    const gain = this.gain(at, session.id, session.steps, steps);
    const said = new Map(
      quiet
        ? [...held.decisions.keys()].map((text) => [text, undefined])
        : decisions.map((each) => [each.text, each.said]),
    );
    this.known[at]!.standing.set(session.id, {
      steps,
      decisions: new Map(
        [...said].map(([text, answer]) => [text, answer ? [answer] : this.silent(held.decisions.get(text), gain)]),
      ),
    });
    if (this.chance(0.1) && way < 3) write();
  }

  /** What a list has now that it had not: open work, only steps that are closed already, or nothing. */
  private gain(at: number, session: string, before: readonly string[], after: readonly string[]): Gain {
    const more = after.filter((text) => !before.includes(text));
    const open = this.items(at).filter((item) => item.session === session && item.listed && item.status === "pending");
    if (more.some((text) => open.some((item) => item.text === text))) return "open";
    return more.length > 0 ? "closed" : "none";
  }

  /**
   * A write that says nothing of a decision: it keeps its value, in doubt where the list has an open step more. A step
   * that comes back closed leaves nothing to do, so with it either answer is right.
   */
  private silent(before: Said[] | undefined, gain: Gain): Said[] {
    if (!before) return [{ rule: false, parts: [null] }];
    if (gain === "none") return before;
    const doubted = before.map(({ rule, parts }) => ({ rule, parts: [...parts, null] }));
    return gain === "open" ? doubted : [...doubted, ...before];
  }

  public byHand(at: number): void {
    const before = this.items(at);
    const items = before.filter(({ voided }) => !voided);
    if (items.length === 0) return this.save(at);
    const picked = this.chance(0.7) ? [this.one(items)] : this.some(items, 0.3).slice(0, 5);
    const status = this.one(["completed", "completed", "not_needed", "pending"] as const);
    if (picked.length === 0) return;
    this.options.tick();
    const { store } = this.pcs[at]!;
    if (picked.length === 1) store.updateOutstandingItemStatus(picked[0]!.id, status, "web");
    else store.batchUpdateOutstandingItemStatus({ itemIds: picked.map(({ id }) => id), status });
    this.told.push(`${at} hand ${status} ${picked.map(({ text }) => text).join(", ")}`);
    this.learn(at, before, () => ({ status, by: "hand" }));
  }

  /** A saved Session closes items afterwards. */
  public resolve(at: number): void {
    const sessions = this.sessions(at).filter(({ voided }) => !voided);
    const actor = sessions.at(-1);
    const open = this.items(at).filter(({ status, voided }) => status === "pending" && !voided);
    if (!actor || open.length === 0) return this.save(at);
    const item = this.one(open);
    const before = this.items(at);
    this.options.tick();
    this.pcs[at]!.store.resolveOutstandingItems({
      sessionId: actor.id,
      resolvedOutstandingItemIds: [item.id],
    } as never);
    this.told.push(`${at} resolve ${item.text} by ${actor.id}`);
    this.learn(at, before, () => ({ status: "completed", by: "session", actor: actor.id }));
  }

  public takeBack(at: number): void {
    const { store } = this.pcs[at]!;
    const sessions = this.sessions(at);
    if (sessions.length < 2) return this.save(at);
    const picked = this.one(sessions);
    this.options.tick();
    if (picked.voided && this.chance(0.4)) {
      const { outcome } = store.deleteSession(picked.id);
      if (outcome !== "session_deleted") throw new Error(outcome);
      this.known[at]!.standing.delete(picked.id);
      this.told.push(`${at} purge ${picked.id}`);
    } else {
      store.setSessionVoid({ sessionId: picked.id, voided: !picked.voided, reason: "Fictional." } as never);
      this.told.push(`${at} void ${picked.id} ${!picked.voided}`);
    }
  }

  /** `from`'s file, imported by `to`; twice, where the second changes nothing. */
  public send(
    from: number,
    to: number,
    { old = false, take = "newer" as "newer" | "file" | "local" | "undecided", strategy = "newer-wins" } = {},
  ): void {
    const bundle = this.pcs[from]!.store.exportProjectData({ projectIds: [this.pcs[from]!.projectId] });
    this.take(to, old ? withoutLeft(bundle) : bundle, { take, strategy });
    this.told.push(`${from} -> ${to} ${JSON.stringify({ old, take, strategy })}`);
    const [theirs, mine] = [this.known[from]!, this.known[to]!];
    const next = new Map<string, Standing>();
    for (const { id, steps } of this.sessions(to)) {
      const [ours, brought] = [mine.standing.get(id), theirs.standing.get(id)];
      const candidates = [ours, brought].filter((each) => each !== undefined);
      const here = candidates.filter((each) => each.steps.join() === steps.join());
      if (here.length === 0) throw new Error(`No side wrote ${steps.join()}`);
      const gain = this.gain(to, id, ours?.steps ?? [], steps);
      next.set(id, this.standingAfter(this.sideOf(to, id, ours, brought), { ours, brought, old, gain }));
    }
    mine.standing = next;
  }

  private readonly tags = new Map<Standing, string>();
  /** Which side's write stands: the one whose tag the Session has. */
  private sideOf(
    at: number,
    id: string,
    ours: Standing | undefined,
    brought: Standing | undefined,
  ): "ours" | "brought" | "both" {
    const { tag } = this.sessions(at).find((session) => session.id === id)!;
    const [mine, theirs] = [ours && this.tags.get(ours), brought && this.tags.get(brought)];
    if (mine === theirs) return "both";
    return tag === theirs ? "brought" : "ours";
  }

  private standingAfter(
    side: "ours" | "brought" | "both",
    {
      ours,
      brought,
      old,
      gain,
    }: { ours?: Standing | undefined; brought?: Standing | undefined; old: boolean; gain: Gain },
  ): Standing {
    if (side === "ours" || !brought) return ours!;
    if (!ours) return this.tagged(old ? this.unsaid(brought) : brought, brought);
    if (side === "both") {
      const decisions = new Map(
        [...ours.decisions].map(([text, said]) => [
          text,
          old ? said : [...said, ...(brought.decisions.get(text) ?? [])],
        ]),
      );
      return this.tagged({ steps: ours.steps, decisions }, brought);
    }
    if (!old) return brought;
    const decisions = new Map(
      [...brought.decisions.keys()].map((text) => [text, this.silent(ours.decisions.get(text), gain)]),
    );
    return this.tagged({ steps: brought.steps, decisions }, brought);
  }

  private tagged(standing: Standing, like: Standing): Standing {
    this.tags.set(standing, this.tags.get(like)!);
    return standing;
  }

  private unsaid = ({ steps, decisions }: Standing): Standing => ({
    steps,
    decisions: new Map([...decisions.keys()].map((text) => [text, [{ rule: false, parts: [null] }]])),
  });

  /** Notes the tag of every write that is new on a computer. */
  public noteTags(at: number): void {
    for (const { id, tag } of this.sessions(at)) {
      const standing = this.known[at]!.standing.get(id);
      if (standing && !this.tags.has(standing)) this.tags.set(standing, tag);
    }
  }

  private take(
    to: number,
    bundle: ProjectDataExport,
    { take, strategy }: { take: "newer" | "file" | "local" | "undecided"; strategy: string },
  ): void {
    const { store, projectId } = this.pcs[to]!;
    const bring = () => {
      const { planDigest } = store.previewProjectDataImport({ bundle, strategy } as never);
      const { asked } = importChoosing(store, { bundle, strategy, expectedPlanDigest: planDigest } as never, take);
      store.updateProject(projectId, { status: "tracked" });
      return asked.length;
    };
    this.options.tick();
    bring();
    const once = this.stored(to);
    this.options.tick();
    // An answer about a Session can bring the question of its items only the next time, as before #747.
    const asked = bring();
    const twice = this.stored(to);
    if (twice !== once && asked === 0) {
      const [before, after] = [once, twice].map((text) =>
        (JSON.parse(text) as object[][]).flat().map((row) => JSON.stringify(row)),
      );
      const changed = after!.filter((row) => !before!.includes(row));
      const was = before!.filter((row) => !after!.includes(row));
      throw new Error(
        `The second import of one file changed a row (${take}, ${strategy}): ${was.join()} to ${changed.join()}`,
      );
    }
  }

  /** Every row an import can write that a state is read from. */
  public stored(at: number): string {
    const { projectId } = this.pcs[at]!;
    const rows = (sql: string) => this.db(at).prepare(sql).all(projectId);
    return JSON.stringify([
      rows("SELECT * FROM session_decisions WHERE project_id = ? ORDER BY id"),
      rows("SELECT * FROM outstanding_items WHERE project_id = ? ORDER BY id"),
      rows("SELECT id, work_summary_json, voided_at, vv FROM sessions WHERE project_id = ? ORDER BY id"),
    ]);
  }

  /**
   * Whether the computers say the same of every decision, but for the IDs of the rows. A Session one of them deleted for
   * good stays with the others: no file takes it away, as before #747.
   */
  public endsAlike(): boolean {
    const held = this.pcs.map((_, at) => new Set(this.sessions(at).map(({ id }) => id)));
    const answers = this.pcs.map((_, at) => this.answers(at, (id) => held.every((ids) => ids.has(id))));
    return new Set(answers).size === 1;
  }

  private answers(at: number, everywhere: (sessionId: string) => boolean): string {
    const { store, projectId } = this.pcs[at]!;
    const page = store.listSessionDecisions({ projectId, origin: "user_requested", status: "all", limit: 200 });
    if (page.outcome !== "session_decisions") throw new Error(page.outcome);
    const left = this.db(at).prepare("SELECT left_json FROM session_decisions WHERE id = ?");
    return page.items
      .filter(({ sessionId }) => everywhere(sessionId))
      .map(({ id, text, followUp }) => JSON.stringify([text, followUp, left.get(id)!.left_json]))
      .sort()
      .join("\n");
  }

  private stateOfStep(at: number, session: string, text: string): Plain[] {
    const rows = this.items(at).filter((item) => item.session === session && item.text === text);
    const listed = rows.filter((row) => row.listed);
    const standing = new Map(this.sessions(at).map(({ id, voided }) => [id, voided]));
    if (rows.length === 0) return ["unknown"];
    return (listed.length > 0 ? listed : rows).flatMap((row): Plain[] | Plain => {
      if (row.status === "pending") return "open";
      const change = this.changes.get(`${row.id} ${row.changed}`);
      // Only an import writes at a time nobody wrote here: one side closed the item by taking it off its list.
      if (!change && row.status === "not_needed") return "unknown";
      if (!change) throw new Error(`Nobody told of ${text} as ${row.status} at ${row.changed}`);
      if (change.actor !== undefined && standing.get(change.actor) !== false) return "unknown";
      if (row.status === "completed") return "done";
      return change.by === "hand" ? "not_needed" : "unknown";
    });
  }

  private statesOf(at: number, session: string, answers: readonly Said[]): Set<DecisionFollowUpState> {
    const states = new Set<DecisionFollowUpState>();
    for (const { rule, parts } of answers) {
      let levels = new Set([0]);
      for (const part of parts) {
        const its = part === null ? (["unknown"] as const) : this.stateOfStep(at, session, part);
        levels = new Set([...levels].flatMap((level) => its.map((state) => Math.max(level, RANK.indexOf(state)))));
      }
      for (const level of levels) states.add(level === 0 && rule ? "rule" : RANK[level]!);
    }
    return states;
  }

  /** Every decision of the user reads as what was told of it, and the counts and pages as the decisions. */
  public judge(at: number, pages = false): void {
    const { store, projectId } = this.pcs[at]!;
    const read = (more: object) => {
      const page = store.listSessionDecisions({
        projectId,
        origin: "user_requested",
        status: "all",
        limit: 200,
        ...more,
      } as never);
      if (page.outcome !== "session_decisions") throw new Error(JSON.stringify(page));
      return page;
    };
    const { items, total, followUpCounts } = read({});
    const standing = this.sessions(at).filter(({ voided }) => !voided);
    const expected = standing.flatMap(({ id }) =>
      [...this.known[at]!.standing.get(id)!.decisions].map(([text, answers]) => ({ id, text, answers })),
    );
    if (total !== items.length || expected.length !== items.length)
      throw new Error(`${total} counted, ${items.length} listed, ${expected.length} told.`);
    const byText = new Map(items.map((item) => [`${item.sessionId} ${item.text}`, item]));
    for (const { id, text, answers } of expected) {
      const item = byText.get(`${id} ${text}`);
      const allowed = this.statesOf(at, id, answers);
      this.compared += 1;
      if (item) this.reached.add(item.followUp!.state);
      if (!item || !allowed.has(item.followUp!.state))
        throw new Error(`${text} reads ${JSON.stringify(item?.followUp)}, told ${[...allowed].join("|")}`);
    }
    if (!pages) return;
    const counted = Object.entries(followUpCounts!).filter(([state]) => state !== "doneSelfReported");
    if (counted.reduce((sum, [, count]) => sum + count, 0) !== total)
      throw new Error("The states do not add up to the total.");
    for (const [state, count] of counted) {
      const ids: string[] = [];
      let cursor: string | undefined;
      do {
        const page = read({ followUp: state, limit: 2, ...(cursor ? { cursor } : {}) });
        if (!cursor && page.total !== count)
          throw new Error(`${state}: ${page.total} on its first page, ${count} counted.`);
        ids.push(...page.items.map((item) => item.id));
        cursor = "nextCursor" in page.completeness ? (page.completeness.nextCursor as string) : undefined;
      } while (cursor);
      const all = items.filter((item) => item.followUp!.state === state).map((item) => item.id);
      if (ids.join() !== all.join() || ids.length !== count) throw new Error(`${state} is not the same page by page.`);
    }
    const self = items.filter((item) => item.followUp!.selfReported).length;
    if (self !== followUpCounts!.doneSelfReported) throw new Error("Those done on their own word are miscounted.");
    for (const { id } of standing) {
      for (const decision of store.getSessionDetail(id)!.decisions) {
        const listed = items.find((item) => item.id === decision.id);
        if (listed && JSON.stringify(listed.followUp) !== JSON.stringify(decision.followUp))
          throw new Error("The Session and the list differ.");
      }
    }
  }
}
