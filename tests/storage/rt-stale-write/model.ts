/*
 * Red team of #747: what the stored records must be after two tabs and an Agent wrote in turn, by a model that shares no
 * code with the product. A field is its value here; a mark or a status set again is told by a count of its writes. The
 * rule asked of every write a person sends:
 *
 *   it is stored <=> each field it rests on is now what the sender's screen showed;
 *   one that was stored, sent again, changes nothing.
 *
 * The product's answers are only compared with this; what a screen holds is read from the product as a browser would.
 */
import { randomUUID } from "node:crypto";
import type {
  KnowledgeSeen,
  SessionDecisionReviewStatus,
  UpdateKnowledgeInput,
} from "../../../packages/core/src/index.js";
import { expectOutcome, session, type World } from "../../helpers/write-retry-flows.js";

type Words = { kind: string; title: string; body: string; tags: string[]; references: string[]; appliesTo: string[] };
type Rule = Words & {
  status: "active" | "archived";
  marked: boolean;
  /** Counts each time the mark was set or taken away. */
  markWrites: number;
  confirmed: number;
};
type Item = { text: string; status: "pending" | "completed"; writes: number };
type Truth = {
  rules: Map<string, Rule>;
  items: Map<string, Item>;
  decisions: Map<string, SessionDecisionReviewStatus>;
};
/** One look of a tab: what was true, and what the product showed for it. */
type Look = { truth: Truth; seen: Map<string, KnowledgeSeen>; versions: Map<string, string> };
type Verdict = "stored" | "nothing";
/** `rests`: whether the write may be stored over `now`, by what `look` showed; `apply` is what it then leaves. */
type Operation = {
  what: string;
  rests(now: Truth): boolean;
  apply(now: Truth): void;
  /** Answers whether the product says it stored it. */
  send(): Verdict;
  done: boolean;
};

const KINDS = ["gotcha", "pattern"] as const;
const WORDS = ["dawn", "noon", "dusk"];
const PATHS = [["src/a.ts"], ["src/b.ts", "src/a.ts"], []];
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

/** A small seeded generator (mulberry32), so a run is one number. */
export function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return {
    below,
    pick: <T>(from: readonly T[]): T => from[below(from.length)]!,
    chance: (share: number) => next() < share,
  };
}

export type Tally = Record<string, number>;

export function interleave(world: World, seed: number, steps: number, tally: Tally): void {
  const { store, root } = world;
  const { below, pick, chance } = random(seed);
  const log: string[] = [];
  const changes = store.databaseHandle.prepare("SELECT total_changes() AS n");
  const written = () => (changes.get() as { n: number }).n;
  const at = { projectRoot: root };

  const truth: Truth = { rules: new Map(), items: new Map(), decisions: new Map() };
  for (let index = 0; index < 2; index += 1) {
    const words: Words = {
      kind: "gotcha",
      title: `t ${seed} ${index}`,
      body: "dawn",
      tags: ["x"],
      references: [],
      appliesTo: ["src/a.ts"],
    };
    const { knowledge } = expectOutcome(
      store.recordKnowledge({ ...at, ...words, kind: "gotcha", idempotencyKey: `${seed}-${index}` }, "agent"),
      "knowledge_recorded",
    );
    truth.rules.set(knowledge.id, { ...words, status: "active", marked: false, markWrites: 0, confirmed: 0 });
  }
  const { itemIds, decisionIds } = session(world, `s ${seed}`);
  const ofItem = store.databaseHandle.prepare("SELECT text, status FROM outstanding_items WHERE id = ?");
  for (const id of itemIds)
    truth.items.set(id, { text: (ofItem.get(id) as { text: string }).text, status: "pending", writes: 0 });
  for (const id of decisionIds) truth.decisions.set(id, "pending");
  const ruleIds = [...truth.rules.keys()];

  const look = (): Look => {
    const seen = new Map<string, KnowledgeSeen>();
    for (const id of ruleIds) {
      const answer = store.getKnowledgeHistory({ ...at, knowledgeId: id, limit: 1 });
      const { kind, title, body, tags, references, appliesTo, status, conventionConfirmedAt, conventionWithdrawal } =
        expectOutcome(answer, "knowledge_history").knowledge;
      seen.set(id, {
        ...{ kind, title, body, tags, references, appliesTo, status },
        ...(conventionConfirmedAt ? { conventionConfirmedAt } : {}),
        ...(conventionWithdrawal ? { conventionWithdrawal } : {}),
      } as KnowledgeSeen);
    }
    const versions = new Map<string, string>();
    for (const status of ["pending", "completed"] as const) {
      const listed = store.listOutstandingItems({ ...at, status, pageSize: 0 });
      if ("items" in listed) for (const item of listed.items) versions.set(item.id, item.version);
    }
    return { truth: structuredClone(truth), seen, versions };
  };

  const answered = (outcome: string, duplicate?: boolean): Verdict =>
    /_(updated|reviewed)$/.test(outcome) && !duplicate ? "stored" : "nothing";

  const onRule = (screen: Look): Operation => {
    const id = pick(ruleIds);
    const shown = screen.truth.rules.get(id)!;
    const operation = { operationId: randomUUID(), basedOn: screen.seen.get(id)! };
    const target = { ...at, knowledgeId: id };
    const unchanged = (now: Truth, fields: ReadonlyArray<keyof Rule>) =>
      fields.every((field) => same(now.rules.get(id)![field], shown[field]));
    const update = (change: Partial<UpdateKnowledgeInput>) => () => {
      const answer = store.updateKnowledgeByPerson({ ...target, ...change, ...operation });
      return answered(answer.outcome, "duplicate" in answer && answer.duplicate);
    };
    const what = pick(["edit", "edit", "confirm", "status", "convention"] as const);
    if (what === "edit") {
      const change: Partial<Words> = {};
      if (chance(0.5)) change.body = pick(WORDS);
      if (chance(0.3)) change.title = `${pick(WORDS)} ${seed}`;
      if (chance(0.3)) change.appliesTo = pick(PATHS);
      if (chance(0.3)) change.tags = pick([["x"], ["y", "x"], []]);
      if (chance(0.2)) change.references = pick([[], ["docs/a.md"]]);
      if (chance(0.2) || same(change, {})) change.kind = pick(KINDS);
      return {
        what: `edit ${id.slice(0, 4)} ${JSON.stringify(change)}`,
        rests: (now) => unchanged(now, Object.keys(change) as Array<keyof Words>),
        apply: (now) => void Object.assign(now.rules.get(id)!, change),
        send: update(change as Partial<UpdateKnowledgeInput>),
        done: false,
      };
    }
    if (what === "confirm")
      return {
        what: `confirm ${id.slice(0, 4)}`,
        rests: (now) => unchanged(now, ["title", "body", "appliesTo"]),
        apply: (now) => void (now.rules.get(id)!.confirmed += 1),
        send: update({ confirm: true, seenContradictions: [] }),
        done: false,
      };
    if (what === "status") {
      const status = shown.status === "active" ? "archived" : "active";
      return {
        what: `${status} ${id.slice(0, 4)}`,
        rests: (now) => unchanged(now, ["title", "body", "status"]),
        apply: (now) => archiveOrRestore(now.rules.get(id)!, status),
        send: update({ status }),
        done: false,
      };
    }
    const marked = !shown.marked;
    return {
      what: `mark ${marked} ${id.slice(0, 4)}`,
      // An archived rule takes no mark, whatever the screen showed.
      rests: (now) =>
        unchanged(now, ["title", "body", "appliesTo", "marked", "markWrites"]) &&
        !(marked && now.rules.get(id)!.status === "archived"),
      apply: (now) => void Object.assign(now.rules.get(id)!, { marked, markWrites: now.rules.get(id)!.markWrites + 1 }),
      send: () => {
        const answer = store.setKnowledgeConvention({ ...target, confirmed: marked, ...operation });
        return answered(answer.outcome, "duplicate" in answer && answer.duplicate);
      },
      done: false,
    };
  };

  const onItems = (screen: Look): Operation => {
    const from = pick(["pending", "completed"] as const);
    const chosen = itemIds.filter((id) => screen.truth.items.get(id)!.status === from && chance(0.7));
    if (!chosen.length) return onRule(screen);
    const status = from === "pending" ? "completed" : "pending";
    return {
      what: `items ${status} x${chosen.length}`,
      rests: (now) => chosen.every((id) => same(now.items.get(id), screen.truth.items.get(id))),
      apply: (now) => chosen.forEach((id) => setItem(now.items.get(id)!, status)),
      send: () => {
        const answer = store.batchUpdateOutstandingItemStatus({
          itemIds: chosen,
          status,
          expectedStatus: from,
          versions: Object.fromEntries(chosen.map((id) => [id, screen.versions.get(id)!])),
        });
        return answered(answer.outcome, "duplicate" in answer && answer.duplicate);
      },
      done: false,
    };
  };

  const onDecision = (screen: Look): Operation => {
    const id = pick(decisionIds);
    const reviewStatus = pick(["confirmed", "rejected"] as const);
    const shown = screen.truth.decisions.get(id)!;
    if (shown !== "pending") return onRule(screen);
    return {
      what: `decision ${reviewStatus}`,
      rests: (now) => now.decisions.get(id) === shown,
      apply: (now) => void now.decisions.set(id, reviewStatus),
      send: () => {
        const answer = store.reviewSessionDecision({ ...at, decisionId: id, reviewStatus, expectedStatus: shown });
        return answered(answer.outcome, "duplicate" in answer && answer.duplicate);
      },
      done: false,
    };
  };

  /** What an Agent changes, with no screen behind it; the product may refuse one, which then changed nothing. */
  const agent = (): void => {
    if (chance(0.4)) {
      const id = pick(itemIds);
      const status = pick(["pending", "completed"] as const);
      store.updateOutstandingItemStatus(id, status, "agent" as never);
      setItem(truth.items.get(id)!, status);
      log.push(`agent item ${status}`);
      return;
    }
    const id = pick(ruleIds);
    const change = pick([
      { body: pick(WORDS) },
      { appliesTo: pick(PATHS) },
      { tags: ["z"] },
      { status: "archived" as const },
    ]);
    const answer = store.updateKnowledge({ ...at, knowledgeId: id, ...change }, "agent");
    log.push(`agent ${id.slice(0, 4)} ${JSON.stringify(change)} ${answer.outcome}`);
    if (answer.outcome !== "knowledge_updated") return;
    const rule = truth.rules.get(id)!;
    if ("status" in change) archiveOrRestore(rule, "archived");
    else Object.assign(rule, change);
  };

  const tabs = [look(), look()];
  const sent: Operation[] = [];
  for (let step = 0; step < steps; step += 1) {
    const turn = below(10);
    if (turn < 2) {
      agent();
      check(world, truth, seed, log);
      continue;
    }
    const tab = below(2);
    if (turn < 4) {
      tabs[tab] = look();
      log.push(`tab ${tab} looks`);
      continue;
    }
    const again = sent.length > 0 && turn < 6;
    const operation = again ? pick(sent) : pick([onRule, onRule, onItems, onDecision])(tabs[tab]!);
    if (!again) sent.push(operation);
    const expected: Verdict = !operation.done && operation.rests(truth) ? "stored" : "nothing";
    const before = written();
    const verdict = operation.send();
    const wrote = written() !== before;
    log.push(`tab ${tab} ${again ? "again " : ""}${operation.what}: ${verdict}`);
    const kind = `${again ? (operation.done ? "sent again" : "refused, sent again") : "first"}: ${expected}`;
    tally[kind] = (tally[kind] ?? 0) + 1;
    if (verdict !== expected || wrote !== (expected === "stored"))
      throw new Error(
        `seed ${seed} step ${step}: expected ${expected}, answered ${verdict}, wrote ${wrote}\n${log.join("\n")}`,
      );
    if (expected === "stored") {
      operation.apply(truth);
      operation.done = true;
    }
    check(world, truth, seed, log);
  }
}

function archiveOrRestore(rule: Rule, status: Rule["status"]): void {
  if (status === "archived" && rule.status === "active" && rule.marked)
    Object.assign(rule, { marked: false, markWrites: rule.markWrites + 1 });
  rule.status = status;
}

function setItem(item: Item, status: Item["status"]): void {
  if (item.status !== status) Object.assign(item, { status, writes: item.writes + 1 });
}

/** Whether the rows are what the model holds. */
function check({ store }: World, truth: Truth, seed: number, log: string[]): void {
  const db = store.databaseHandle;
  const rules = db.prepare(
    `SELECT kind, title, body, tags_json, references_json, applies_to_json, status, convention_confirmed_at,
            (SELECT COUNT(*) FROM knowledge_audit a WHERE a.knowledge_id = k.id AND a.changed_fields_json LIKE '%lastConfirmedAt%') AS confirmed
     FROM knowledge k WHERE id = ?`,
  );
  for (const [id, rule] of truth.rules) {
    const row = rules.get(id) as Record<string, string | number | null>;
    const stored = [
      row.kind,
      row.title,
      row.body,
      row.tags_json,
      row.references_json,
      row.applies_to_json,
      row.status,
      Boolean(row.convention_confirmed_at),
      row.confirmed,
    ];
    const held = [
      ...[rule.kind, rule.title, rule.body, JSON.stringify(rule.tags), JSON.stringify(rule.references)],
      ...[JSON.stringify(rule.appliesTo), rule.status, rule.marked, rule.confirmed],
    ];
    if (!same(stored, held))
      throw new Error(
        `seed ${seed}: rule is ${JSON.stringify(stored)}, not ${JSON.stringify(held)}\n${log.join("\n")}`,
      );
  }
  for (const [id, item] of truth.items) {
    const row = db.prepare("SELECT status FROM outstanding_items WHERE id = ?").get(id) as { status: string };
    if (row.status !== item.status)
      throw new Error(`seed ${seed}: item is ${row.status}, not ${item.status}\n${log.join("\n")}`);
  }
  for (const [id, status] of truth.decisions) {
    const row = db.prepare("SELECT review_status AS s FROM session_decisions WHERE id = ?").get(id) as { s: string };
    if (row.s !== status) throw new Error(`seed ${seed}: decision is ${row.s}, not ${status}\n${log.join("\n")}`);
  }
}
