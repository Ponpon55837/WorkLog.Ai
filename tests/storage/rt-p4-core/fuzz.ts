/** Random histories over whole projects: every row is followed by itself, with the set of edits each copy knows. */
import { PROJECT_DATA_FIELDS } from "../../../packages/storage/src/project-data-fields.js";
import { importedForm } from "../../../packages/storage/src/project-data-stored-lists.js";
import { VERSIONED_TABLES, type ProjectDataRow, type VersionedTable } from "../../../packages/core/src/index.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { mulberry32 } from "../../helpers/graph-world.js";
import { OLD_VALUES } from "../../helpers/old-values.js";
import { idsFrom } from "../../helpers/seeded-ids.js";
import { bring, DIAGRAM, fileOf, first, reopened, twin, type Pc } from "./world.js";
import { union, within } from "./model.js";

const COUNTED = new Set(["content", "parent", "state"]);
/** What a row says: the product's own content columns, and a person's choice of Knowledge, which it calls a reference. */
const said = Object.fromEntries(
  VERSIONED_TABLES.map((table) => [
    table,
    Object.entries(PROJECT_DATA_FIELDS[table]).flatMap(([column, field]) => {
      const kind = typeof field === "string" ? field : field.kind;
      if (table === "knowledge" && column === "status")
        return [`CASE WHEN status_overridden = 1 THEN 'active' ELSE status END`];
      // The key of a row is read as the one it has here (`keepKeyHere`), so it says nothing of an edit.
      if (column === "idempotency_key") return [];
      if (kind === "state") return [`${column} IS NOT NULL`];
      // Two computers that accept one candidate each make Knowledge of it, and the candidate then names another.
      const names = column === "knowledge_id" && (table === "knowledge_candidates" || process.env.RT_REFS);
      return COUNTED.has(kind) || names ? [column] : [];
    }),
  ]),
) as Record<VersionedTable, string[]>;
/** Where `read` tells a column of a row. */
export const placeOf = (table: VersionedTable, column: string): number => said[table].indexOf(column);
/**
 * Each computer linked the same two by itself: who did so, a person or an Agent, is no difference of the link. Nothing
 * shows it and no rule asks it of a dated link, so of two decided alike the later one stands and every computer ends at
 * it.
 */
export const sameLinked = (...links: ReadonlyArray<{ says: string }>): boolean => {
  const source = placeOf("session_links", "source");
  const kept = links.map(({ says }) =>
    JSON.stringify((JSON.parse(says) as unknown[]).filter((_, at) => at !== source)),
  );
  return new Set(kept).size === 1;
};
/** The diagrams a Session was finalized with are part of what it says, and have no edits of their own. */
const FINALIZED = "idempotency_key GLOB '*:diagram:[0-9]*'";
const DRAWN = `(SELECT json_group_array(json_array(idempotency_key, title, kind, source, voided_at IS NOT NULL, void_reason))
  FROM (SELECT * FROM session_diagrams WHERE session_id = sessions.id AND ${FINALIZED} ORDER BY idempotency_key))`;
/** `says` with each value a file's reading writes another way as it is read: how a value is spelled is no edit. */
function asRead(table: VersionedTable, row: ProjectDataRow, says: string): string {
  const read = importedForm(table, row).row;
  const values = JSON.parse(says) as unknown[];
  said[table].forEach((column, at) => {
    if (column in row && read[column] !== row[column]) values[at] = read[column];
  });
  return JSON.stringify(values);
}
type Seen = Map<string, { says: string; vv: string; session: string; chose?: unknown }>;
export function read(pc: Pc): Seen {
  const out: Seen = new Map();
  for (const table of VERSIONED_TABLES) {
    const session =
      table === "outstanding_items"
        ? "source_session_id"
        : table === "sessions"
          ? "id"
          : table === "knowledge_pages"
            ? "''"
            : "ifnull(session_id, '')";
    for (const r of pc.db
      .prepare(
        `SELECT id, vv, ${table === "session_links" ? "min(session_id, related_session_id) || max(session_id, related_session_id)" : "id"} AS key, ${session} AS session, json_array(${[...said[table], ...(table === "sessions" ? [DRAWN] : [])].join(", ")}) AS says FROM ${table}${table === "session_diagrams" ? ` WHERE NOT ${FINALIZED}` : ""}`,
      )
      .all() as Array<{ id: string; vv: string; says: string; session: string; key: string }>)
      out.set(`${table}|${r.key}`, r);
    for (const row of pc.db.prepare(`SELECT * FROM ${table}`).all() as ProjectDataRow[]) {
      const seen = out.get(`${table}|${String(row.id)}`);
      if (seen) Object.assign(seen, { says: asRead(table, row, seen.says), chose: row.knowledge_id });
    }
  }
  return out;
}

export function random(seed: number) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return (n: number) => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % n;
  };
}
const pick = <T>(pc: Pc, sql: string) => pc.db.prepare(sql).get() as T | undefined;
const at = "2026-03-01T00:00:00.000Z";
type Op = (pc: Pc, r: (n: number) => number, k: number) => void;
const items = ["Measure the valve.", "Oil it.", "Paint it.", "Call them."],
  choices = ["Keep it dry.", "Use steel.", "Ask first."];
const some = (list: string[], r: (n: number) => number) => list.filter(() => r(2) === 0);
export const OPS: Record<string, Op> = {
  title: (pc, r) => {
    const s = pick<{ id: string }>(pc, `SELECT id FROM sessions ORDER BY id LIMIT 1 OFFSET ${r(2)}`)!;
    pc.store.updateSessionTitle({ sessionId: s.id, title: `T${r(4)}` });
  },
  summary: (pc, r, k) => {
    const s = pick<{ id: string }>(pc, "SELECT session_id AS id FROM session_decisions LIMIT 1");
    if (s)
      pc.store.updateSessionWorkSummary(
        {
          sessionId: s.id,
          idempotencyKey: `w${pc.name}${k}`,
          mode: "replace",
          workSummary: {
            outcomes: ["O"],
            scope: ["s"],
            decisions: some(choices, r).map((text) => ({ text, origin: "agent_autonomous" as const })),
            verification: ["V"],
            nextSteps: some(items, r),
          },
        },
        "web",
      );
  },
  voidSession: (pc, r) => {
    const s = pick<{ id: string; v: number }>(
      pc,
      "SELECT id, voided_at IS NOT NULL AS v FROM sessions WHERE title <> 'Other' LIMIT 1",
    );
    if (s) pc.store.setSessionVoid({ sessionId: s.id, voided: !s.v, reason: `R${r(2)}` });
  },
  evidence: (pc, r) => {
    const e = pick<{ id: string; v: number }>(pc, "SELECT id, voided_at IS NOT NULL AS v FROM evidence LIMIT 1");
    if (e) pc.store.setEvidenceVoid({ evidenceId: e.id, voided: !e.v, reason: `R${r(2)}` });
  },
  attach: (pc, r) => {
    const s = pick<{ id: string }>(pc, "SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY id LIMIT 1");
    if (s)
      pc.store.attachDiagram({
        sessionId: s.id,
        idempotencyKey: `d${r(3)}`,
        kind: "architecture",
        formatVersion: 1,
        title: `D${r(3)}`,
        source: DIAGRAM("D"),
      } as never);
  },
  diagram: (pc, r) => {
    const d = pick<{ id: string; v: number }>(
      pc,
      "SELECT id, voided_at IS NOT NULL AS v FROM session_diagrams ORDER BY id LIMIT 1",
    );
    if (d) pc.store.setDiagramVoid({ diagramId: d.id, voided: !d.v, reason: `R${r(2)}` });
  },
  item: (pc, r) => {
    const all = pc.db.prepare("SELECT id FROM outstanding_items ORDER BY id").all() as Array<{ id: string }>;
    const i = all[r(all.length || 1)];
    if (i) pc.store.updateOutstandingItemStatus(i.id, (["pending", "completed", "not_needed"] as const)[r(3)]!, "web");
  },
  review: (pc, r) => {
    const all = pc.db.prepare("SELECT id, session_id FROM session_decisions ORDER BY id").all() as Array<{
      id: string;
      session_id: string;
    }>;
    const d = all[r(all.length || 1)];
    if (!d) return;
    const known = pc.db
      .prepare("SELECT id FROM knowledge WHERE session_id = ? ORDER BY id")
      .all(d.session_id) as Array<{ id: string }>;
    const status = (["confirmed", "rejected", "promoted"] as const)[r(process.env.RT_PROMOTE && known.length ? 3 : 2)]!;
    pc.store.reviewSessionDecision({
      decisionId: d.id,
      projectRoot: pc.root,
      reviewStatus: status,
      ...(status === "promoted" ? { knowledgeId: known[r(known.length)]!.id } : {}),
    } as never);
  },
  record: (pc, r, k) => {
    const s = pick<{ id: string }>(pc, "SELECT session_id AS id FROM session_decisions LIMIT 1");
    const old = pick<{ id: string }>(pc, "SELECT id FROM knowledge WHERE status = 'active' ORDER BY id LIMIT 1");
    if (s)
      pc.store.recordKnowledge(
        {
          projectRoot: pc.root,
          idempotencyKey: `n${pc.name}${k}`,
          kind: "gotcha",
          title: `N${k}`,
          body: "N",
          sessionId: s.id,
          ...(old && r(2) ? { supersedesId: old.id } : {}),
        },
        "agent",
      );
  },
  knowledge: (pc, r) => {
    const all = pc.db.prepare("SELECT id FROM knowledge ORDER BY id").all() as Array<{ id: string }>;
    const i = all[r(all.length || 1)];
    if (i)
      pc.store.updateKnowledge(
        {
          projectRoot: pc.root,
          knowledgeId: i.id,
          ...(r(2) ? { body: `B${r(3)}` } : { status: r(2) ? ("archived" as const) : ("active" as const) }),
        },
        "agent",
      );
  },
  page: (pc, r) => {
    const p = pick<{ id: string }>(pc, "SELECT id FROM knowledge_pages LIMIT 1"),
      s = pick<{ id: string }>(pc, "SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY id LIMIT 1");
    if (p && s)
      pc.store.updateKnowledgePage({
        pageId: p.id,
        title: `P${r(3)}`,
        sections: [{ heading: "H", content: `v${r(3)}`, sourceSessionIds: [s.id] }],
      });
  },
  link: (pc, r) => {
    const s = pc.db.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>;
    const turned = r(2);
    if (s.length > 1)
      pc.store.linkSessions(
        {
          sessionId: s[turned]!.id,
          relatedSessionId: s[1 - turned]!.id,
          relation: r(2) ? "continues" : "related",
          linked: r(3) > 0,
        } as never,
        r(2) ? "web" : "agent",
      );
  },
  candidate: (pc, r) => {
    const c = pick<{ id: string }>(pc, "SELECT id FROM knowledge_candidates WHERE status = 'proposed' LIMIT 1");
    if (c) pc.store.decideKnowledgeCandidate({ candidateId: c.id, decision: r(2) ? "accept" : "reject" });
  },
  refinalize: (pc, r) => {
    pc.store.finalizeSession({
      projectRoot: pc.root,
      idempotencyKey: "open",
      title: "Open",
      summary: "S.",
      startedAt: at,
      completedAt: at,
      workSummary: {
        outcomes: ["O"],
        scope: ["s"],
        decisions: some(choices, r).map((text) => ({ text, origin: "agent_autonomous" })),
        verification: ["V"],
        nextSteps: some(items, r),
      },
      diagrams: [{ kind: "architecture", formatVersion: 1, title: `F${r(3)}`, source: DIAGRAM("F") }],
      changedFiles: [],
      verification: { status: "in_progress" },
    } as never);
  },
};

/** A Knowledge candidate that nobody has decided; a refusal is an error, or the histories would have none. */
export function proposed(a: Pc): void {
  const asked = a.store.requestKnowledgeCandidates(a.root);
  if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
  // Only a Session the request names can be the source of one.
  const sourceSessionId = asked.request.sourceSessionIds[0]!;
  const given = { kind: "gotcha" as const, title: "C", body: "C", appliesTo: [], rationale: "r" };
  const sent = a.store.submitKnowledgeCandidates({
    requestId: asked.request.id,
    candidates: [{ sourceSessionId, ...given }],
  });
  if (sent.outcome !== "knowledge_candidates_submitted") throw new Error(JSON.stringify(sent));
}

/** The rows still counted, or asked about anew, after two computers took each other's files again and again. */
export function restless(a: Pc, b: Pc, rounds = 4): string[] {
  const asked = new Set<string>();
  const round = () => {
    const now = new Set<string>();
    for (const [from, to] of [
      [a, b],
      [b, a],
    ] as const)
      for (const { table, id, category } of bring(to, fileOf(from)).conflictDetails)
        now.add(`${to.name} ${table}|${id} ${category}`);
    return now;
  };
  for (let time = 0; time < rounds; time += 1) for (const one of round()) asked.add(one);
  const before = [read(a), read(b)];
  const more = [...round()].filter((one) => !asked.has(one)).map((one) => `${one} 新列出`);
  return [a, b].reduce((out, pc, i) => {
    for (const [key, { vv }] of read(pc))
      if (before[i]!.get(key)?.vv !== vv) out.push(`${pc.name} ${key} ${before[i]!.get(key)?.vv} → ${vv}`);
    return out;
  }, more);
}

export interface Found {
  kind: string;
  text: string;
}
export interface Options {
  computers: number;
  steps: number;
  merges?: boolean;
  ops?: string[];
  /** Every computer upgrades one database an older version left, with values a file's reading writes another way. */
  old?: boolean;
}
/** The database of `pc` as 1.7 left it, `r` choosing its old values, upgraded on each computer. */
function upgradedCopies(pc: Pc, names: readonly string[], r: (n: number) => number): Pc[] {
  undoMigrationsAfter(pc.db, 94);
  for (const statement of Object.values(OLD_VALUES)) if (r(2)) pc.db.exec(`${statement} WHERE rowid % 2 = ${r(2)}`);
  pc.store.close();
  return names.map((name) => reopened(pc, name));
}
/** The histories of one seed: what the product did that no reading of the edits allows. */
export function play(
  seed: number,
  { computers, steps, merges = true, ops = Object.keys(OPS), old = false }: Options,
): { found: Found[]; imports: number; edits: number } {
  const r = random(seed);
  idsFrom(mulberry32(seed));
  const a = first("A");
  const s = pick<{ id: string }>(a, "SELECT session_id AS id FROM session_decisions LIMIT 1")!.id;
  if (ops.includes("refinalize")) OPS.refinalize!(a, r, 0);
  if (ops.includes("link"))
    a.store.linkSessions(
      {
        sessionId: s,
        relatedSessionId: pick<{ id: string }>(a, "SELECT id FROM sessions WHERE title = 'Other'")!.id,
        relation: "related",
        linked: true,
      },
      "web",
    );
  if (ops.includes("candidate")) proposed(a);
  if (ops.includes("review"))
    for (const key of ["K1", "K2"])
      a.store.recordKnowledge(
        {
          projectRoot: a.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: key,
          body: key,
          sessionId: s,
        },
        "agent",
      );
  const names = ["A", "B", "C"].slice(0, computers);
  const pcs = old ? upgradedCopies(a, names, r) : [a, ...names.slice(1).map((name) => twin(a, name))];
  const knows = pcs.map(
    (pc) => new Map([...read(pc).keys()].map((key) => [key, new Set(["0"])] as [string, Set<string>])),
  );
  const found: Found[] = [];
  const trail: string[] = [];
  let imports = 0,
    edits = 0;
  const say = (kind: string, text: string) =>
    found.push({ kind, text: `seed ${seed}: ${trail.join(" · ")} ⇒ ${text}` });
  for (let step = 1; step <= steps && found.length === 0; step += 1) {
    const i = r(computers),
      pc = pcs[i]!;
    const before = read(pc);
    if (r(5) < 3) {
      const name = ops[r(ops.length)]!;
      trail.push(`${pc.name}.${name}`);
      OPS[name]!(pc, r, step);
      for (const [key, now] of read(pc)) {
        const was = before.get(key);
        if (was?.says === now.says) {
          if (was.vv !== now.vv) say("多數", `${key} 內容沒變，次數 ${was.vv} → ${now.vv}：${now.says}`);
          continue;
        }
        edits += 1;
        if (was && was.vv === now.vv) say("漏數", `${key} ${was.says} → ${now.says}`);
        knows[i]!.set(
          key,
          union(
            was ? (knows[i]!.get(key) ?? ([] as never)) : new Set<string>(),
            new Set([`${pc.name}${step}`]),
          ) as Set<string>,
        );
      }
      continue;
    }
    const j = (i + 1 + r(computers - 1)) % computers,
      from = pcs[j]!;
    const merge = merges && r(4) === 0;
    trail.push(`${from.name}→${pc.name}${merge ? "(只新增)" : ""}`);
    const file = read(from);
    const result = bring(pc, fileOf(from), merge ? "merge" : "newer-wins");
    imports += 1;
    const after = read(pc);
    const pairOf = new Map(
      [from, pc]
        .flatMap(
          (side) =>
            side.db
              .prepare(
                "SELECT id, min(session_id, related_session_id) || max(session_id, related_session_id) AS key FROM session_links",
              )
              .all() as Array<{ id: string; key: string }>,
        )
        .map((l) => [l.id, l.key]),
    );
    const nameOf = (c: { table: string; id: string }) =>
      `${c.table}|${c.table === "session_links" ? pairOf.get(c.id) : c.id}`;
    const listed = new Set(result.conflictDetails.map(nameOf));
    const sessionListed = (id: string) => listed.has(`sessions|${id}`);
    const alike = (key: string, one: { says: string }, other: { says: string }) =>
      one.says === other.says || (key.startsWith("session_links|") && sameLinked(one, other));
    for (const key of new Set([...before.keys(), ...file.keys(), ...after.keys()])) {
      const [was, theirs, now] = [before.get(key), file.get(key), after.get(key)];
      const [mine, others] = [knows[i]!.get(key) ?? new Set<string>(), knows[j]!.get(key) ?? new Set<string>()];
      // A decision nobody judged stands for its words: another row of the same words takes its place.
      const bare = (row: { says: string } | undefined) =>
        key.startsWith("session_decisions") &&
        row !== undefined &&
        (JSON.parse(row.says) as unknown[]).includes("pending");
      if ((was && !now && bare(was)) || (!now && bare(theirs))) {
        knows[i]!.delete(key);
        continue;
      }
      if (was && !now) {
        if (!within(mine, others)) say("刪掉本機", `${key} ${was.says} 檔案沒有見過本機的修改`);
        knows[i]!.delete(key);
        continue;
      }
      if (!now) {
        if (!listed.has(key) && !sessionListed(theirs!.session)) say("沒收也沒列出", `${key} ${theirs!.says}`);
        continue;
      }
      if (was && theirs && !alike(key, was, now) && alike(key, now, theirs) && !within(mine, others))
        say("蓋掉本機", `${key} ${was.says} → ${now.says}（本機知道 ${[...mine]}，檔案知道 ${[...others]}）`);
      if (theirs && !alike(key, now, theirs) && !within(others, mine)) {
        // The Session of an item is told for it, so the history goes on.
        const told = sessionListed(theirs.session) && key.startsWith("outstanding_items");
        if (!listed.has(key) && !told)
          say(
            sessionListed(theirs.session) ? "只列出所屬工作" : "無聲丟掉檔案的修改",
            `${key} 檔案 ${theirs.says} 本機 ${now.says}${result.changed ? "" : "（changed=false）"}`,
          );
      }
      if (
        theirs &&
        was &&
        listed.has(key) &&
        !alike(key, was, theirs) &&
        within(mine, others) !== within(others, mine) &&
        !merge
      ) {
        const why = result.conflictDetails.find((c) => nameOf(c) === key)!;
        say("多問", `${key} 先後看得出來仍列為 ${why.category}：${why.reason}`);
      }
      // What a page and a link say here is not all an import compares.
      const whole = !/^(knowledge_pages|session_links)/.test(key);
      // Two computers that each made another Knowledge item of one row are asked which stays, whatever else is alike.
      const chosen = was?.chose && theirs?.chose && was.chose !== theirs.chose;
      if (whole && !chosen && was && was.says === theirs?.says && listed.has(key))
        say("相同仍問", `${key} ${was.says}`);
      if (theirs && alike(key, now, theirs)) knows[i]!.set(key, union(mine, others) as Set<string>);
      else if (!was) knows[i]!.set(key, new Set(others));
    }
    const same = fileOf(from),
      again = bring(pc, same, merge ? "merge" : "newer-wins");
    if (again.changed) {
      const then = read(pc),
        third = bring(pc, same, merge ? "merge" : "newer-wins").changed;
      say(
        "重送仍寫入",
        JSON.stringify({
          updates: Object.entries(again.updates).filter(([, n]) => n),
          additions: Object.entries(again.additions).filter(([, n]) => n),
          replaced: again.replacedLocal,
          rows: [...then]
            .filter(([k, v]) => after.get(k)?.vv !== v.vv || after.get(k)?.says !== v.says)
            .map(([k, v]) => [k, after.get(k)?.vv, v.vv, after.get(k)?.says, v.says]),
          third,
        }),
      );
    }
  }
  if (found.length === 0) for (const text of restless(pcs[0]!, pcs[1]!)) say("互匯不停", text);
  for (const pc of pcs) pc.store.close();
  return { found, imports, edits };
}
