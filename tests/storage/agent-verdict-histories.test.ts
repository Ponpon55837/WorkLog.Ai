// #698, #608: random histories on two computers: reads, edits, verdicts, general tools, people and imports interleaved.
// The truth is kept beside the product, from what each step was and what the rows show after it; it asks the product's
// judgement nothing. F1: only what was read is judged. F2: what a person confirmed or reversed changes only by a listed
// verdict, its title and body never in place. F3: an overturn takes back only what its verdict made.
// I1: it moves no rule but the item's that someone else has taken over. I2: a refused one stores nothing. I3: a done one
// moves only the item and the rule the verdict created.
// HISTORIES (default 96, a few seconds; thousands by hand) split over the cases below; SEED moves them, ONLY replays one, COUNTS names a file for how
// often each case came up.
import { appendFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReviewItemKind, AgentReviewVerdict } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { LAST_CONFIRMATION_SQL } from "../../packages/storage/src/knowledge-feedback.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { fixture } from "../helpers/repro-fixture.js";
import { MCP_BUDGET } from "../helpers/review-budget.js";
import { importChoosing } from "../helpers/import-choices.js";

const TOTAL = Number(process.env.HISTORIES ?? 96);
const SEED = Number(process.env.SEED ?? 1);
const PARTS = 12;
const STEPS = 28;
const counts: Record<string, number> = {};
const count = (name: string) => (counts[name] = (counts[name] ?? 0) + 1);

function random(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 2 ** 32;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

type Row = Record<string, unknown>;
interface Truth {
  /** The row last seen, and the step its content last changed in. */
  row: string;
  changed: number;
  status: string;
  /** The request whose verdict made the status, or the step that did. */
  by: string;
}
interface Read {
  requestId: string;
  kind: AgentReviewItemKind;
  id: string;
  whole: boolean;
  step: number;
  seen: string | undefined;
}
interface Computer {
  name: string;
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  root: string;
  projectId: string;
  truth: Map<string, Truth>;
  /** Steps in which a person confirmed the Knowledge, here or in a file imported since. */
  person: Map<string, number>;
  verdictStep: Map<string, number>;
  /** Knowledge whose status, title or body a write that was no verdict has changed, here or in a file imported since. */
  taken: Set<string>;
  reads: Read[];
}
interface Outcome {
  named?: string;
  by?: string;
  actor: "agent" | "person" | "import";
  seenStep?: number;
  /** A general tool stored something. */
  wrote?: boolean;
  note?: string;
}

// What a person confirmed. Tags, references, paths and kind only say where it applies.
const CONTENT = ["title", "body", "status"];
const TABLES = { knowledge: "knowledge", decision: "session_decisions", candidate: "knowledge_candidates" } as const;

function history(seed: number, pair: Array<ReturnType<typeof fixture>>) {
  const { chance, pick } = random(seed);
  const log: string[] = [];
  const fail = (rule: string, detail: unknown) => {
    throw new Error(`${rule} seed=${seed}\n${log.join("\n")}\n${JSON.stringify(detail)}`);
  };
  const owner = pair[0]!.project(`p${seed}`);
  let step = 0;
  let keys = 0;
  const key = () => `h${seed}-${++keys}`;
  const computer = (name: string, f: ReturnType<typeof fixture>, projectId: string): Computer => ({
    name,
    store: f.store,
    db: f.db,
    root: owner.root,
    projectId,
    truth: new Map(),
    person: new Map(),
    verdictStep: new Map(),
    taken: new Set(),
    reads: [],
  });
  const a = computer("A", pair[0]!, owner.id);
  const rows = (c: Computer, kind: keyof typeof TABLES): Row[] =>
    kind === "decision"
      ? (c.db
          .prepare("SELECT * FROM session_decisions WHERE session_id IN (SELECT id FROM sessions WHERE project_id = ?)")
          .all(c.projectId) as Row[])
      : (c.db
          .prepare(
            `SELECT r.*${kind === "knowledge" ? `, ${LAST_CONFIRMATION_SQL("r")}` : ""} FROM ${TABLES[kind]} r WHERE r.project_id = ?`,
          )
          .all(c.projectId) as Row[]);
  const statusOf = (row: Row) => String(row.status ?? row.review_status);
  /** What a record says itself: a status only shown over it follows the version that replaces it. */
  const said = (row: Row, column: string) => (column === "status" && row.status_overridden ? "active" : row[column]);
  const plain = (row: Row) => JSON.stringify({ ...row, change_seq: 0, walk_seq: 0, content_seq: 0, vv: "" });
  const all = (c: Computer) => (["knowledge", "decision", "candidate"] as const).flatMap((kind) => rows(c, kind));
  const snapshot = (c: Computer) => new Map(all(c).map((row) => [String(row.id), row]));
  const overturned = (c: Computer) =>
    new Set(
      (
        c.db
          .prepare("SELECT item_id FROM agent_review_request_items WHERE project_id = ? AND overturned_at IS NOT NULL")
          .all(c.projectId) as Array<{ item_id: string }>
      ).map((r) => r.item_id),
    );
  const verdicts = (c: Computer) =>
    c.db
      .prepare(
        "SELECT id, request_id, item_id, verdict FROM agent_review_request_items WHERE project_id = ? AND outcome = 'applied'",
      )
      .all(c.projectId) as Array<{ id: string; request_id: string; item_id: string; verdict: string }>;
  const stands = (c: Computer, row: Row) =>
    c.person.has(String(row.id)) || (row as { convention_confirmed_at?: unknown }).convention_confirmed_at != null;

  const version = (row: string) => {
    const parsed = JSON.parse(row) as Row;
    return String(parsed.updated_at ?? parsed.reviewed_at ?? parsed.decided_at);
  };
  /** Brings the truth up to what the step wrote; `from`: an import, whose rows bring the other computer's truth. */
  const observe = (c: Computer, outcome: Outcome, from?: Computer) => {
    for (const row of all(c)) {
      const id = String(row.id);
      const now = plain(row);
      const held = c.truth.get(id);
      if (held?.row === now) continue;
      const status = statusOf(row);
      let by = held?.by ?? `create`;
      if (from) {
        // The other computer's row, or this one's, which the import may have archived behind an imported replacement.
        const theirs = from.truth.get(id);
        if (theirs && version(theirs.row) === version(now)) by = theirs.by;
        // A row kept here, to which the import added only the other's confirmation, stays its writer's.
        else if (held?.status !== status || (theirs && theirs.status !== status && version(held.row) !== version(now)))
          by = `import ${step}`;
      } else if (held ? held.status !== status : false)
        by = outcome.named === id && outcome.by ? outcome.by : `step ${step}`;
      c.truth.set(id, { row: now, changed: step, status, by });
    }
  };

  const long = () => pick(["short", "short", "x ".repeat(1_400) + "TAIL", '"'.repeat(16_000) + "TAIL"]);
  const finalize = (c: Computer, input: { decisions?: string[]; contradicted?: string[] } = {}) => {
    const result = c.store.finalizeSession({
      projectRoot: c.root,
      idempotencyKey: key(),
      title: "Session",
      summary: "Session.",
      workSummary: {
        outcomes: ["Outcome"],
        scope: [],
        verification: [],
        nextSteps: [],
        decisions: (input.decisions ?? []).map((text) => ({ text, origin: "agent_autonomous" as const })),
      },
      changedFiles: [],
      verification: { status: "passed" },
      ...(input.contradicted ? { contradictedKnowledgeIds: input.contradicted } : {}),
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const propose = (c: Computer) => {
    const sourceSessionId = finalize(c);
    const asked = c.store.requestKnowledgeCandidates(c.root);
    if (asked.outcome !== "knowledge_candidate_request") return;
    c.store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: [
        {
          sourceSessionId,
          kind: "gotcha",
          title: `Candidate ${key()}`,
          body: long(),
          appliesTo: [],
          rationale: "Seen.",
        },
      ],
    });
  };
  const readAll = (c: Computer) => {
    const opened = c.store.requestAgentReview({ projectRoot: c.root, idempotencyKey: key() });
    if (opened.outcome !== "agent_review_request") return;
    let cursor: string | undefined;
    // Now and then the Agent stops after a page.
    do {
      const context = c.store.getAgentReviewContext({
        requestId: opened.request.id,
        budget: MCP_BUDGET,
        ...(cursor ? { cursor } : {}),
      });
      if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
      const held = snapshot(c);
      for (const item of context.items) {
        if (item.state !== "open") continue;
        const row = held.get(item.id)!;
        const whole =
          item.itemKind === "decision"
            ? item.text === row.text
            : item.title === row.title &&
              item.body === row.body &&
              JSON.stringify(item.appliesTo ?? []) === row.applies_to_json;
        const seen = (item as { seen?: string }).seen;
        if (!whole) count("read cut");
        if (!whole && seen !== undefined) fail("F1 seen on a cut item", item.id);
        c.reads.push({ requestId: opened.request.id, kind: item.itemKind, id: item.id, whole, step, seen });
      }
      cursor = (context.completeness as { nextCursor?: string }).nextCursor;
    } while (cursor && chance(0.8));
  };

  const general = (c: Computer, id: string, change: object, actor: "user" | "agent") => {
    const result = c.store.updateKnowledge({ projectRoot: c.root, knowledgeId: id, ...change } as never, actor);
    return result.outcome === "rejected" ? `rejected ${result.reason}` : result.outcome;
  };
  /** Mostly one record and what replaced it, so that steps meet: rare orders need several writes to one row. */
  const target = (c: Computer) => {
    const held = rows(c, "knowledge");
    const first = held.reduce((oldest, row) => (String(row.title) < String(oldest.title) ? row : oldest));
    const near = held.filter((row) => row.id === first.id || row.supersedes_id === first.id);
    return String(pick(chance(0.75) ? [first, ...near] : held).id);
  };
  const heldSeen = new Map<string, { seen: string; step: number }>();
  const readOne = (c: Computer, id: string) => {
    const read = c.store.getKnowledgeHistory({ knowledgeId: id, view: "current" } as never) as { seen?: string };
    if (read.seen) heldSeen.set(`${c.name}/${id}`, { seen: read.seen, step });
  };

  for (const title of ["One", "Two", "Three"]) {
    const result = a.store.recordKnowledge(
      {
        projectRoot: a.root,
        idempotencyKey: key(),
        kind: "gotcha",
        title: `${title} ${seed}`,
        body: long().slice(0, 20_000),
        appliesTo: [],
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error(result.outcome);
  }
  finalize(a, { decisions: [`Decision one ${seed}`, `Decision two ${seed} ${"y ".repeat(1_200)}`] });
  propose(a);
  observe(a, { actor: "person" });

  const move = (from: Computer, to: ReturnType<typeof fixture>, strategy: "newer-wins" | "merge") => {
    const result = importChoosing(to.store, {
      bundle: from.store.exportProjectData({ projectIds: [from.projectId] }),
      strategy,
    } as never) as { outcome: string };
    if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 1_500));
  };
  move(a, pair[1]!, "newer-wins");
  const other = pair[1]!.db
    .prepare("SELECT id FROM projects WHERE root_path = ?")
    .get(canonicalizeProjectRoot(a.root)) as { id: string };
  pair[1]!.store.updateProject(other.id, { status: "tracked" });
  const b = computer("B", pair[1]!, other.id);
  observe(b, { actor: "import" }, a);

  const decide = (c: Computer, read: Read, verdict: string): Outcome => {
    const row = snapshot(c).get(read.id);
    const draft =
      verdict === "promote" || verdict === "supersede"
        ? { knowledge: { kind: "gotcha", title: `Draft ${key()}`, body: "Draft." } }
        : {};
    const before = c.truth.get(read.id);
    const known = overturned(c).has(read.id) && read.kind === "knowledge";
    const answer = c.store.submitAgentReviewVerdicts({
      requestId: read.requestId,
      idempotencyKey: key(),
      verdicts: [
        {
          itemKind: read.kind,
          itemId: read.id,
          verdict,
          reason: "Evidence.",
          seen: read.seen ?? "none",
          ...draft,
        } as unknown as AgentReviewVerdict,
      ],
    });
    if (answer.outcome !== "agent_review_verdicts_submitted") return { actor: "agent", note: answer.outcome };
    const outcome = answer.results[0]!.outcome;
    const applied = outcome === "applied" && !answer.duplicate;
    count(`${read.kind} ${outcome}`);
    const unchanged = before !== undefined && before.changed <= read.step;
    if (applied && !(read.whole && unchanged)) fail("F1 decided what it did not read", { read, before, outcome });
    if (applied && known) fail("F2 decided what a person overturned", { read });
    if (
      !applied &&
      read.whole &&
      unchanged &&
      read.kind !== "knowledge" &&
      row &&
      ["pending", "proposed"].includes(statusOf(row)) &&
      !overturned(c).has(read.id) &&
      outcome === "not_read"
    )
      fail("F1 refused what it read", { read, outcome });
    if (applied) c.verdictStep.set(`${read.requestId}/${read.id}`, step);
    return {
      actor: "agent",
      note: `${read.kind} ${verdict} ${outcome}`,
      ...(applied ? { named: read.id, by: read.requestId } : {}),
    };
  };

  const operations: Record<string, (c: Computer) => Outcome | undefined> = {
    read: (c) => {
      readAll(c);
      return { actor: "agent" };
    },
    propose: (c) => {
      if (chance(0.5)) propose(c);
      else finalize(c, { decisions: [`Decision ${key()}`] });
      return { actor: "agent" };
    },
    // The whole of a review of the record in doubt, so that what follows meets its verdict.
    review: (c) => {
      const id = target(c);
      finalize(c, { contradicted: [id] });
      readAll(c);
      observe(c, { actor: "agent" });
      const read = c.reads.filter((item) => item.id === id && item.step === step).at(-1);
      if (!read) return undefined;
      return decide(c, read, pick(["archive", "archive", "supersede", "confirm"]));
    },
    doubt: (c) => {
      finalize(c, { contradicted: [target(c)] });
      return { actor: "agent" };
    },
    verdict: (c) => {
      const known0 = overturned(c);
      const open = new Set(
        (
          c.db
            .prepare(
              "SELECT request_id || item_id AS k FROM agent_review_request_items WHERE project_id = ? AND outcome IS NULL",
            )
            .all(c.projectId) as Array<{ k: string }>
        ).map((r) => r.k),
      );
      // Mostly items still undecided, Knowledge first.
      const undecided = c.reads.filter((read) => open.has(read.requestId + read.id));
      const items = chance(0.9)
        ? undecided.filter((read) => (read.kind === "knowledge" && !known0.has(read.id)) || chance(0.4))
        : c.reads;
      if (items.length === 0) return undefined;
      const read = chance(0.7) ? items.at(-1)! : pick(items);
      const verdict =
        read.kind === "decision"
          ? pick(["confirm", "reject", "promote"])
          : read.kind === "candidate"
            ? pick(["accept", "reject"])
            : pick(["confirm", "archive", "archive", "supersede"]);
      return decide(c, read, verdict);
    },
    agentUpdate: (c) => {
      const id = target(c);
      if (chance(0.5)) readOne(c, id);
      const held = heldSeen.get(`${c.name}/${id}`);
      const review = held && chance(0.7) ? { review: { seen: held.seen, reason: "Evidence." } } : {};
      const change = pick<object>([
        { status: "archived" },
        { status: "archived" },
        { status: "active" },
        { confirm: true },
        { body: `Edited ${key()}` },
        { status: "archived", body: `Edited ${key()}` },
        { tags: [`tag-${key()}`] },
      ]);
      const earlier = new Set(verdicts(c).map((row) => row.id));
      const note = general(c, id, { ...change, ...review }, "agent");
      const made = verdicts(c).find((row) => !earlier.has(row.id));
      if (made) c.verdictStep.set(`${made.request_id}/${id}`, step);
      return {
        actor: "agent",
        named: id,
        note: `${id.slice(0, 4)} ${JSON.stringify(change)} ${note}`,
        wrote: note === "knowledge_updated",
        ...(made ? { by: made.request_id } : {}),
        ...("review" in review ? { seenStep: held!.step } : {}),
      };
    },
    agentReplace: (c) => {
      const id = target(c);
      if (chance(0.5)) readOne(c, id);
      const held = heldSeen.get(`${c.name}/${id}`);
      const review = held && chance(0.7) ? { review: { seen: held.seen, reason: "Evidence." } } : {};
      const earlier = new Set(verdicts(c).map((row) => row.id));
      const result = c.store.recordKnowledge(
        {
          projectRoot: c.root,
          idempotencyKey: key(),
          kind: "gotcha",
          title: `Replacement ${key()}`,
          body: "Replacement.",
          appliesTo: [],
          supersedesId: id,
          ...review,
        } as never,
        "agent",
      );
      const made = verdicts(c).find((row) => !earlier.has(row.id));
      if (made) c.verdictStep.set(`${made.request_id}/${id}`, step);
      return {
        actor: "agent",
        named: id,
        note: `${id.slice(0, 4)} ${result.outcome}`,
        wrote: result.outcome === "knowledge_recorded",
        ...(made ? { by: made.request_id } : {}),
        ...("review" in review ? { seenStep: held!.step } : {}),
      };
    },
    // Knowledge no person confirmed, read, changed by another write, then sent with that seen.
    agentStale: (c) => {
      const reversed = overturned(c);
      const free = rows(c, "knowledge").filter((row) => !stands(c, row) && !reversed.has(String(row.id)));
      if (free.length === 0) return undefined;
      const id = String(pick(free).id);
      readOne(c, id);
      const seen = heldSeen.get(`${c.name}/${id}`)?.seen;
      if (!seen) return undefined;
      general(c, id, { body: `Between ${key()}` }, "user");
      c.taken.add(id);
      observe(c, { actor: "person" });
      const review = { seen, reason: "Evidence." };
      const earlier = new Set(verdicts(c).map((row) => row.id));
      const change = pick<object | "replace">([
        { status: "archived" },
        { confirm: true },
        { tags: [`tag-${key()}`] },
        "replace",
      ]);
      const result =
        change === "replace"
          ? c.store.recordKnowledge(
              {
                projectRoot: c.root,
                idempotencyKey: key(),
                kind: "gotcha",
                title: `Replacement ${key()}`,
                body: "Replacement.",
                appliesTo: [],
                supersedesId: id,
                review,
              },
              "agent",
            ).outcome
          : general(c, id, { ...change, review }, "agent");
      const made = verdicts(c).find((row) => !earlier.has(row.id));
      if (made) c.verdictStep.set(`${made.request_id}/${id}`, step);
      return {
        actor: "agent",
        named: id,
        note: `${id.slice(0, 4)} stale ${JSON.stringify(change)} ${result}`,
        wrote: result === "knowledge_recorded" || result === "knowledge_updated",
        // Read before the write between, which is of this step.
        seenStep: step - 0.5,
        ...(made ? { by: made.request_id } : {}),
      };
    },
    personUpdate: (c) => {
      const id = target(c);
      const change = pick<object>([
        { status: "archived" },
        { status: "active" },
        { status: "active" },
        { confirm: true },
        { body: `Written ${key()}` },
      ]);
      const note = general(c, id, change, "user");
      if ("confirm" in change && note === "knowledge_updated") c.person.set(id, step);
      return { actor: "person", note: `${id.slice(0, 4)} ${JSON.stringify(change)} ${note}` };
    },
    // What a person thinks better of, and then does after all.
    personFlip: (c) => {
      const id = target(c);
      const is = statusOf(snapshot(c).get(id)!);
      const note = general(c, id, { status: is === "active" ? "archived" : "active" }, "user");
      return { actor: "person", note: `${id.slice(0, 4)} from ${is} ${note}` };
    },
    convention: (c) => {
      c.store.setKnowledgeConvention({
        projectRoot: c.root,
        knowledgeId: target(c),
        confirmed: chance(0.7),
      });
      return { actor: "person" };
    },
    // A person takes over a rule a verdict created: what the overturn of that verdict has to leave alone.
    personOnCreated: (c) => {
      const made = c.db
        .prepare(
          `SELECT knowledge_id AS id FROM session_decisions WHERE reviewed_by = 'agent' AND knowledge_id IS NOT NULL
           UNION SELECT knowledge_id FROM knowledge_candidates
                 WHERE project_id = @projectId AND reviewed_by = 'agent' AND knowledge_id IS NOT NULL
           UNION SELECT knowledge_id FROM agent_review_request_items
                 WHERE project_id = @projectId AND item_kind = 'knowledge' AND verdict = 'supersede'
                   AND outcome = 'applied' AND overturned_at IS NULL AND knowledge_id IS NOT NULL`,
        )
        .all({ projectId: c.projectId }) as Array<{ id: string }>;
      const held = snapshot(c);
      const here = made.filter((row) => held.has(row.id));
      if (here.length === 0) return undefined;
      const id = pick(here).id;
      const what = pick(["body", "flip", "confirm", "convention", "agent tags"]);
      if (what === "body") general(c, id, { body: `Written ${key()}` }, "user");
      if (what === "flip") for (const status of ["archived", "active"]) general(c, id, { status }, "user");
      if (what === "flip") c.taken.add(id);
      if (what === "confirm" && general(c, id, { confirm: true }, "user") === "knowledge_updated")
        c.person.set(id, step);
      if (what === "convention")
        c.store.setKnowledgeConvention({ projectRoot: c.root, knowledgeId: id, confirmed: true });
      if (what === "agent tags") general(c, id, { tags: [`tag-${key()}`] }, "agent");
      return { actor: what === "agent tags" ? "agent" : "person", note: `${id.slice(0, 4)} ${what}` };
    },
    personDecide: (c) => {
      const decision = pick(rows(c, "decision"));
      c.store.reviewSessionDecision({
        projectRoot: c.root,
        sessionId: String(decision.session_id),
        decisionId: String(decision.id),
        reviewStatus: pick(["confirmed", "rejected"]),
      } as never);
      return { actor: "person" };
    },
    overturn: (c) => {
      const before = snapshot(c);
      const kind = pick<AgentReviewItemKind>(["knowledge", "knowledge", "knowledge", "decision", "candidate"]);
      const effective =
        kind === "knowledge"
          ? new Set(
              (
                c.store.listAgentReviewedKnowledge({ projectRoot: c.root }) as {
                  items: Array<{ knowledge: { id: string } }>;
                }
              ).items.map((item) => item.knowledge.id),
            )
          : new Set(
              rows(c, kind)
                .filter((row) => row.reviewed_by === "agent")
                .map((row) => String(row.id)),
            );
      if (effective.size === 0) return undefined;
      const verdictOf = new Map(verdicts(c).map((row) => [row.item_id, row.verdict]));
      const archives = [...effective].filter((item) => ["archive", "supersede"].includes(verdictOf.get(item) ?? ""));
      const id = pick(archives.length > 0 && chance(0.8) ? archives : [...effective]);
      const marked = new Set(
        verdicts(c)
          .filter((row) => row.item_id === id)
          .map((row) => row.id),
      );
      const isOverturned = c.db.prepare("SELECT overturned_at FROM agent_review_request_items WHERE id = ?");
      const was = new Map(
        [...marked].map((d) => [d, (isOverturned.get(d) as { overturned_at: unknown }).overturned_at]),
      );
      const revision = () => (c.db.prepare("SELECT data_revision AS n FROM change_revisions").get() as { n: number }).n;
      const written = revision();
      const gone = overturned(c);
      const taken = new Set(
        [...before.values()]
          .filter((row) => c.taken.has(String(row.id)) || stands(c, row) || gone.has(String(row.id)))
          .map((row) => String(row.id)),
      );
      const creates = new Set(
        kind === "knowledge"
          ? (
              c.db
                .prepare(
                  "SELECT knowledge_id AS k FROM agent_review_request_items WHERE item_id = ? AND knowledge_id IS NOT NULL",
                )
                .all(id) as Array<{ k: string }>
            ).map((row) => row.k)
          : [String(before.get(id)!.knowledge_id)],
      );
      const result = overturnAsListed(c.store, c.db, { projectRoot: c.root, itemKind: kind, itemId: id });
      count(`overturn ${kind} ${result.outcome === "rejected" ? result.reason : result.outcome}`);
      const undone = verdicts(c).find(
        (row) =>
          row.item_id === id &&
          was.get(row.id) === null &&
          (isOverturned.get(row.id) as { overturned_at: unknown }).overturned_at !== null,
      );
      const after = snapshot(c);
      if (result.outcome === "rejected" && revision() !== written) fail("I2 a refused overturn stored", { result });
      for (const row of rows(c, "knowledge")) {
        const other = String(row.id);
        if (other === id || before.get(other)?.change_seq === row.change_seq) continue;
        if (taken.has(other)) fail("I1 an overturn wrote over a rule someone took over", { kind, id, other, result });
        if (!creates.has(other)) fail("I3 an overturn wrote a rule its verdict did not create", { kind, id, other });
        count("overturn wrote the created rule");
      }
      if (result.outcome === "rejected" && result.reason === "created_knowledge_kept") {
        count(`kept ${kind}`);
        return { actor: "person", note: `${kind} ${id.slice(0, 4)} kept` };
      }
      const truth = c.truth.get(id)!;
      const note = `${kind} ${id.slice(0, 4)} ${undone?.verdict} by=${truth.by} d=${undone?.request_id} ${result.outcome}`;
      const created =
        undone && undone.verdict !== "confirm" && undone.verdict !== "archive" && undone.verdict !== "reject";
      const was2 = statusOf(before.get(id)!);
      const is = statusOf(after.get(id)!);
      if (!undone) {
        for (const [other, row] of after)
          if (statusOf(before.get(other)!) !== statusOf(row)) fail("F3 a refused overturn wrote", { note, result });
        if (kind !== "knowledge" && truth.by !== "create" && before.get(id)!.review_request_id !== null)
          fail("F3 cannot be overturned", { note, result });
        return { actor: "person", note };
      }
      if (kind === "knowledge" && undone.verdict !== "confirm") {
        const active = [...after.values()].some((row) => row.supersedes_id === id && row.status === "active");
        const own = truth.by === undone.request_id && was2 === "archived";
        // An earlier version active again was chosen after the verdict; restoring this one would archive it.
        const chosen = own && hasActivePredecessor(before, id);
        // Another computer wrote the same version with the same status: nothing stored tells the two writes apart.
        const twin = c.db
          .prepare(
            `SELECT 1 FROM knowledge_audit d JOIN knowledge_audit o ON o.knowledge_id = d.knowledge_id AND o.id <> d.id
             WHERE d.id = ? AND json_extract(o.after_json, '$.updatedAt') = json_extract(d.after_json, '$.updatedAt')
               AND json_extract(o.after_json, '$.status') = json_extract(d.after_json, '$.status')`,
          )
          .get(undone.id);
        if (own && is !== "active" && twin) count("overturn unclaimed: two writes of one version");
        if (own && !chosen && !twin && is !== "active" && !hasActiveSuccessor(after, id))
          fail("F3 did not restore its own state", {
            note,
            active,
            result,
            rows: [...after.values()].map((r) => [r.id, r.status, r.supersedes_id, r.superseded_by_id, r.updated_at]),
            audit: c.db
              .prepare(
                "SELECT id, action, occurred_at, json_extract(before_json,'$.updatedAt') b, json_extract(after_json,'$.updatedAt') a FROM knowledge_audit WHERE knowledge_id = ? ORDER BY sequence",
              )
              .all(id),
          });
        // An active item that was only hidden behind the version the verdict made shows again once that one is gone.
        const hidden = before.get(id)!.status_overridden === 1 && !hasActiveSuccessor(after, id);
        if (!own && is !== (hidden ? "active" : was2)) fail("F3 took back a state it did not make", { note });
        if (own && is === "active") count("overturn restored");
        else count("overturn left another state");
      }
      if (kind === "knowledge" && undone.verdict === "confirm") {
        const mine = c.verdictStep.get(`${undone.request_id}/${id}`);
        const theirs = c.person.get(id);
        if (is !== was2) fail("F3 a confirmation changed the status", { note });
        if (
          mine !== undefined &&
          theirs !== undefined &&
          theirs > mine &&
          after.get(id)!.last_confirmation === null &&
          before.get(id)!.last_confirmation !== null
        )
          fail("F3 took back a person's confirmation", { note });
        count("overturn of a confirmation");
      }
      if (kind !== "knowledge") {
        if (truth.by !== undone.request_id) fail("F3 took back another verdict", { note });
        if (!["pending", "proposed"].includes(is)) fail("F3 did not put it back", { note });
      }
      for (const [other, row] of after) {
        if (other === id || statusOf(before.get(other)!) === statusOf(row)) continue;
        if (!created) fail("F3 changed another record", { note, other });
      }
      return { actor: "person", note };
    },
    move: (c) => {
      const from = c === a ? b : a;
      const strategy = pick<"newer-wins" | "merge">(["newer-wins", "newer-wins", "merge"]);
      move(from, { store: c.store } as never, strategy);
      observe(c, { actor: "import" }, from);
      // Feedback rows are only ever added, so a person's confirmation arrives with either strategy.
      const has = c.db.prepare("SELECT 1 FROM knowledge WHERE id = ?");
      for (const [id, when] of from.person) if (has.get(id)) c.person.set(id, Math.max(when, c.person.get(id) ?? 0));
      for (const [verdict, when] of from.verdictStep) c.verdictStep.set(verdict, when);
      for (const id of from.taken) if (has.get(id)) c.taken.add(id);
      return { actor: "import", note: strategy };
    },
  };
  function hasActivePredecessor(held: Map<string, Row>, id: string): boolean {
    const earlier = held.get(String(held.get(id)?.supersedes_id));
    return !!earlier && (earlier.status === "active" || hasActivePredecessor(held, String(earlier.id)));
  }
  function hasActiveSuccessor(held: Map<string, Row>, id: string): boolean {
    return [...held.values()].some(
      (row) => row.supersedes_id === id && (row.status === "active" || hasActiveSuccessor(held, String(row.id))),
    );
  }

  const often = (name: string, times: number) => Array.from({ length: times }, () => name);
  const plan = [
    ...often("read", 3),
    ...often("propose", 1),
    ...often("doubt", 3),
    ...often("verdict", 5),
    ...often("review", 4),
    ...often("agentUpdate", 3),
    ...often("agentReplace", 2),
    ...often("agentStale", 2),
    ...often("personUpdate", 2),
    ...often("personFlip", 5),
    ...often("convention", 1),
    ...often("personDecide", 1),
    ...often("overturn", 5),
    ...often("personOnCreated", 3),
    ...often("move", 3),
  ];
  for (step = 1; step <= STEPS; step += 1) {
    const c = chance(0.6) ? a : b;
    vi.setSystemTime(Date.now() + pick([0, 0, 1, 60_000]));
    const name = pick(plan);
    const before = snapshot(c);
    const standing = new Set([...before.values()].filter((row) => stands(c, row)).map((row) => String(row.id)));
    const gone = overturned(c);
    const listedBefore = verdicts(c).length;
    // Computer B's clock is five minutes behind.
    const real = Date.now();
    if (c === b) vi.setSystemTime(real - 300_000);
    log.push(`${step} ${c.name} ${name}`);
    const outcome = operations[name]!(c);
    vi.setSystemTime(real);
    log[log.length - 1] += ` ${outcome?.note ?? ""}`;
    if (!outcome) continue;
    count(name);
    if (outcome.seenStep !== undefined) {
      const stale = c.truth.get(outcome.named!)!.changed > outcome.seenStep;
      if (stale && outcome.wrote) fail("F1 wrote with an old seen", { outcome });
      if (stale && !standing.has(outcome.named!)) count("old seen of an unconfirmed record");
    }
    if (outcome.actor === "agent" && name !== "read") {
      const after = snapshot(c);
      for (const [id, row] of before) {
        const now = after.get(id)!;
        if (row.supersedes_id === undefined || !CONTENT.some((column) => said(row, column) !== said(now, column)))
          continue;
        if (gone.has(id)) fail("F2 wrote over a person's reversal", { id });
        if (!standing.has(id)) continue;
        count("person-confirmed record judged");
        if (id !== outcome.named || !outcome.by)
          fail("F2 changed a person's record without a verdict", { id, outcome });
        if (CONTENT.some((column) => column !== "status" && row[column] !== now[column]))
          fail("F2 rewrote a person's text, which no overturn brings back", { id });
        if (verdicts(c).length !== listedBefore + 1) fail("F2 not on the list", { id });
        if (
          !["verdict", "review"].includes(name) &&
          !(outcome.seenStep !== undefined && c.truth.get(id)!.changed <= outcome.seenStep)
        )
          fail("F1 a general tool judged what it did not read", { id, outcome });
      }
      if (standing.has(outcome.named ?? "") && outcome.note?.includes("review_needed")) count("review_needed");
    }
    // By the audit rows, a write that was no verdict: a person's, or a general tool's that recorded none.
    if (outcome.actor === "person" || (outcome.actor === "agent" && !outcome.by)) {
      const after = snapshot(c);
      for (const [id, row] of before)
        if (row.supersedes_id !== undefined && CONTENT.some((column) => row[column] !== after.get(id)?.[column]))
          c.taken.add(id);
    }
    if (outcome.actor !== "import") observe(c, outcome);
  }
}

describe("a verdict is bounded by what was read, an overturn by what its verdict made", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1));
  });
  afterEach(() => vi.useRealTimers());
  // How often each case came up: a rule that never met its case proves nothing.
  afterAll(() => void (process.env.COUNTS && appendFileSync(process.env.COUNTS, `${JSON.stringify(counts)}\n`)));
  const [part, parts] = (process.env.PART ?? "0/1").split("/").map(Number) as [number, number];
  for (let block = 0; block < PARTS; block += 1) {
    if (block % parts !== part) continue;
    it(`histories, block ${block}`, () => {
      const pair = [fixture(), fixture()];
      const each = Math.ceil(TOTAL / PARTS);
      for (let index = 0; index < each; index += 1) {
        vi.setSystemTime(Date.UTC(2030, 0, 1 + index));
        const seed = SEED * 100_000 + block * each + index;
        if (process.env.ONLY && Number(process.env.ONLY) !== seed) continue;
        history(seed, pair);
      }
      expect(true).toBe(true);
    }, 110_000);
  }
});
