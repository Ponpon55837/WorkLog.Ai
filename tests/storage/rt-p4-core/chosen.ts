/**
 * Random histories of whole projects with every step a person takes: preview, answer row by row, import, export again.
 * Each copy of a row is followed with the set of edits it knows; an answer is an edit made knowing both copies.
 */
import { Buffer } from "node:buffer";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  standingOf,
  type ImportChoices,
  type ImportDifferenceRow,
  type ImportDifferenceTie,
  type ProjectDataExport,
  type ProjectDataImportInput,
  type ProjectDataRow,
  type VersionedTable,
} from "../../../packages/core/src/index.js";
import { readProjectDataImportBytes } from "../../../packages/storage/src/index.js";
import { differingFields } from "../../../packages/storage/src/project-data-difference-fields.js";
import { hydrateRow } from "../../../packages/storage/src/project-data-spill.js";
import { listedDecisions, listedTexts } from "../../../packages/storage/src/session-content.js";
import { choicesOf, previewWithDifferences } from "../../helpers/import-choices.js";
import { OPS, placeOf, proposed, random, read, type Found } from "./fuzz.js";
import { union, within } from "./model.js";
import { DIAGRAM, fileOf, first, twin, type Pc } from "./world.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";
import { mulberry32 } from "../../helpers/graph-world.js";
import { idsFrom } from "../../helpers/seeded-ids.js";

type Side = "file" | "local" | "undecided";
type Strategy = "newer-wins" | "merge";
type Answer = (row: ImportDifferenceRow, place: number) => Side;

const [REVIEW, REVIEWER] = ["review_status", "reviewed_by"].map((column) => placeOf("session_decisions", column));

/** A decision nobody judged stands for its words, and goes with the list of its Session; so does what a user asked for. */
const isUnjudged = (said: readonly unknown[]): boolean =>
  said.includes("pending") ||
  (said.includes("user_requested") && said.includes("confirmed") && said[REVIEWER!] === null);

const keyed = (pc: Pc, from: Pc) => {
  const pairs = new Map(
    [from, pc].flatMap(({ db }) =>
      (
        db
          .prepare(
            "SELECT id, min(session_id, related_session_id) || max(session_id, related_session_id) AS key FROM session_links",
          )
          .all() as Array<{ id: string; key: string }>
      ).map(({ id, key }) => [id, key] as const),
    ),
  );
  return ({ table, id }: { table: string; id: string }) =>
    `${table}|${table === "session_links" ? (pairs.get(id) ?? id) : id}`;
};

/** A decision says its review; who made it, the state that gives and what is left of it are its Session's. */
function ownWords(key: string, says: string): string {
  if (!key.startsWith("session_decisions")) return says;
  const told = JSON.parse(says) as unknown[];
  return JSON.stringify([told[0], ...(isUnjudged(told) ? ["pending"] : told.slice(REVIEW))]);
}

/** Every row as it says; of a Session also who made the decisions it lists. `counted` is what a change of is an edit. */
function readWhole(pc: Pc) {
  const makers = new Map<string, string>();
  for (const { session_id: id, text, origin } of pc.db
    .prepare("SELECT session_id, text, origin FROM session_decisions WHERE retired_at IS NULL ORDER BY position")
    .all() as Array<Record<string, string>>)
    makers.set(`sessions|${id}`, `${makers.get(`sessions|${id}`) ?? ""}${text}=${origin};`);
  return new Map(
    [...read(pc)].map(([key, each]) => {
      const says = ownWords(key, each.says);
      return [
        key,
        { ...each, says, whole: `${says}${makers.get(key) ?? ""}`, counted: `${each.says}${makers.get(key) ?? ""}` },
      ];
    }),
  );
}
const said = (pc: Pc) => JSON.stringify([...readWhole(pc)]);

/** The copy of a row in a file, with what the product shows of a Session beside its columns. */
export function copyIn({ tables }: ProjectDataExport, { table, id }: ImportDifferenceRow, ends?: string) {
  const rows = tables[table] as unknown as ProjectDataRow[];
  const between = (row: ProjectDataRow) => [row.session_id, row.related_session_id].map(String).sort().join();
  const found = rows.find((row) => (ends ? between(row) === ends : row.id === id));
  if (!found) return undefined;
  const row = hydrateRow(found);
  if (table === "session_links") return { row: { ...row, ends: `${row.session_id} ${row.related_session_id}` }, ends };
  if (table !== "sessions") return { row };
  const texts = listedTexts(row) ?? [];
  const makers = listedDecisions(
    row,
    tables.session_decisions.filter(({ session_id: of }) => of === id),
  ).map(({ position, origin }) => `${texts[Number(position)]}\t${String(origin)}`);
  const drawings = tables.session_diagrams
    .filter(
      (each) => each.session_id === id && String(each.idempotency_key).startsWith(`${row.idempotency_key}:diagram:`),
    )
    .map((each) => hydrateRow(each))
    .sort((left, right) => (String(left.idempotency_key) < String(right.idempotency_key) ? -1 : 1))
    .map((each) => [each.title, each.kind, each.source, Boolean(each.voided_at), each.void_reason].join("\t"));
  return { row: { ...row, makers: makers.join("\n"), drawings: drawings.join("\n") } };
}

/** What still differs from the side a person chose, in the words the product shows a difference in. */
function unheeded(
  rows: readonly ImportDifferenceRow[],
  sideOf: (row: ImportDifferenceRow) => Side,
  copies: Record<"local" | "file" | "now", ProjectDataExport>,
): string[] {
  return rows.flatMap((row) => {
    const side = sideOf(row);
    if (side === "undecided") return [];
    const link =
      row.table === "session_links"
        ? [...copies.file.tables.session_links, ...copies.local.tables.session_links].find(({ id }) => id === row.id)!
        : undefined;
    const ends = link && [link.session_id, link.related_session_id].map(String).sort().join();
    const [chosen, now] = [copyIn(copies[side], row, ends), copyIn(copies.now, row, ends)];
    if (!chosen || !now) return [`${row.table} ${side} gone`];
    // Who made a decision is what its Session was answered, and so is whether one nobody reviewed waits for a review.
    const unreviewed = [now.row, chosen.row].every((each) => "text" in each && !each.reviewed_at && !each.knowledge_id);
    const differs = differingFields(row.table as VersionedTable, now.row, chosen.row).filter(
      ({ field }) => row.table !== "session_decisions" || (field !== "kind" && !(field === "review" && unreviewed)),
    );
    return differs.map(
      ({ field, local, file }) =>
        `${row.table}.${field} ${side}${row.fields.some((each) => each.field === field) ? " shown" : ""}: ${JSON.stringify([local, file])}`,
    );
  });
}

/**
 * A question that is listed is one an answer settles: of each row, the side that was answered is the side that was
 * taken, and its row counts both copies and the answer. Only the Session and those of its decisions whose copies name
 * another maker wait for each other: with the Session open, or, where it is no question and has no order, with one of
 * them open. A merge that leaves a newer Session out asks nothing of such a decision.
 */
function notHeard(
  rows: readonly ImportDifferenceRow[],
  sideOf: (row: ImportDifferenceRow) => Side,
  copies: Record<"local" | "file" | "now", ProjectDataExport>,
  {
    strategy,
    taken,
    ties = [],
  }: { strategy: Strategy; taken: Record<Side, number> | undefined; ties?: readonly ImportDifferenceTie[] | undefined },
): string[] {
  const nameOf = ({ table, id }: { table: string; id: string }) => `${table} ${id}`;
  const open = new Set(rows.filter((row) => sideOf(row) === "undecided").map(nameOf));
  const waiting = new Set(
    ties.filter(({ on }) => on.some((row) => open.has(nameOf(row)))).flatMap((tie) => tie.waiting.map(nameOf)),
  );
  const endsOf = (row: ProjectDataRow) => [row.session_id, row.related_session_id].map(String).sort().join();
  const find = (of: ProjectDataExport, table: string, id: string) => {
    const all = (each: ProjectDataExport) => each.tables[table as VersionedTable] as unknown as ProjectDataRow[];
    const named = (each: ProjectDataExport) => all(each).find((row) => row.id === id);
    if (table !== "session_links") return named(of);
    // Each computer may have made the link under an ID of its own.
    const link = named(copies.local) ?? named(copies.file)!;
    return all(of).find((row) => endsOf(row) === endsOf(link));
  };
  const remade = ({ table, id }: ImportDifferenceRow) => {
    if (table !== "session_decisions") return undefined;
    const [here, there] = [find(copies.local, table, id), find(copies.file, table, id)];
    return here && there && here.origin !== there.origin ? String(here.session_id) : undefined;
  };
  const orderOf = (id: string) =>
    standingOf(String(find(copies.file, "sessions", id)?.vv), String(find(copies.local, "sessions", id)?.vv));
  /** Whether the file has a newer copy of a decision of it that another maker is told of. */
  const hasNewer = (session: string) =>
    (copies.local.tables.session_decisions as unknown as ProjectDataRow[])
      .filter((here) => here.session_id === session)
      .some((here) => {
        const there = find(copies.file, "session_decisions", String(here.id));
        return there && there.origin !== here.origin && standingOf(String(there.vv), String(here.vv)) === "newer";
      });
  const expected = { file: 0, local: 0, undecided: 0 };
  const faults: string[] = [];
  for (const row of rows) {
    const id = remade(row);
    const ofSession = id && rows.find((each) => each.table === "sessions" && each.id === id);
    const alike = id && !ofSession && orderOf(id) === "diverged";
    const waits = ofSession
      ? sideOf(ofSession) === "undecided"
      : alike && rows.some((each) => remade(each) === id && sideOf(each) === "undecided");
    const heard = waits ? "undecided" : sideOf(row);
    expected[heard] += 1;
    if (sideOf(row) !== "undecided" && waiting.has(nameOf(row)) !== Boolean(waits))
      faults.push("預覽說錯哪一題還要等別題");
    if (id && !ofSession && strategy === "merge" && (orderOf(id) === "newer" || (alike && hasNewer(id))))
      faults.push("只新增問了不收的工作底下的決策");
    const [here, there, now] = (["local", "file", "now"] as const).map((copy) => find(copies[copy], row.table, row.id));
    if (!here || !there || !now) continue;
    const counts = [here, there].every((copy) => standingOf(String(now.vv), String(copy.vv)) === "newer");
    // The maker a settled Session tells its decision of is a version of this computer's, and nothing of the file's.
    const told = !waits && now.origin !== here.origin && standingOf(String(there.vv), String(now.vv)) === "diverged";
    if (heard === "undecided" ? now.vv !== here.vv && !told : !counts)
      faults.push(`${heard === "undecided" ? "沒收的題目計了次" : "收了的答案沒計次"} ${row.table}`);
  }
  const result = taken ?? { file: 0, local: 0, undecided: 0 };
  // An item the list of the taken file closes, and that somebody gave another status here: asked by the next import.
  const late = (copies.local.tables.outstanding_items as unknown as ProjectDataRow[]).filter((here) => {
    const [there, now] = [copies.file, copies.now].map((copy) => find(copy, "outstanding_items", String(here.id)));
    const taken = rows.some(({ table, id }) => table === "sessions" && id === here.source_session_id);
    const listed = rows.some(({ table, id }) => table === "outstanding_items" && id === here.id);
    const apart =
      there?.status !== here.status && ["same", "diverged"].includes(standingOf(String(there?.vv), String(here.vv)));
    return taken && !listed && there?.retired_at && apart && now?.vv === here.vv;
  }).length;
  const more = result.undecided - expected.undecided;
  const heard = result.file === expected.file && result.local === expected.local && more >= 0 && more <= late;
  return [...faults, ...(heard ? [] : ["問了卻不收答案"])];
}

/** Does it with the file as it was sent, or with its rows read one by one from the bytes. */
function withInput<T>(
  streamed: boolean,
  sent: ProjectDataImportInput,
  work: (input: Parameters<Pc["store"]["importProjectData"]>[0]) => T,
): T {
  if (!streamed) return work(sent);
  const directory = makeTemporaryDirectory("wi-chosen-");
  const input = readProjectDataImportBytes(Buffer.from(JSON.stringify(sent)), {
    envelope: "request",
    spillPath: join(directory, "import.spill"),
  });
  try {
    return work(input);
  } finally {
    input.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Preview, answer, import. A cell whose rows all take one side is answered by its rule at random, as a person may. */
export function importAnswered(
  pc: Pc,
  bundle: ProjectDataExport,
  strategy: Strategy,
  answer: Answer,
  streamed = false,
) {
  const held = said(pc);
  const local = fileOf(pc);
  const { preview, rows } = withInput(streamed, { bundle, strategy }, (input) =>
    previewWithDifferences(pc.store, input),
  );
  const touched = said(pc) !== held;
  const sides = new Map(rows.map((row, place) => [`${row.table} ${row.id}`, answer(row, place)]));
  const picks: ImportChoices["picks"] = rows.flatMap(({ table, id }) => {
    const side = sides.get(`${table} ${id}`)!;
    return side === "undecided" ? [] : [{ table, id, side }];
  });
  const choices = choicesOf(preview, "undecided", picks);
  const chosen = { bundle, strategy, expectedPlanDigest: preview.planDigest, ...(choices ? { choices } : {}) };
  const result = withInput(streamed, chosen, (input) => pc.store.importProjectData(input));
  pc.store.updateProject(pc.projectId, { status: "tracked" });
  const sideOf = ({ table, id }: ImportDifferenceRow) => sides.get(`${table} ${id}`)!;
  const copies = { local, file: bundle, now: fileOf(pc) };
  // What `notHeard` holds the preview to: an answer that waits for another question is not taken yet.
  const open = (row: { table: string; id: string }) => sides.get(`${row.table} ${row.id}`) === "undecided";
  const waiting = new Set(
    (preview.differences?.ties ?? [])
      .filter(({ on }) => on.some(open))
      .flatMap((tie) => tie.waiting.map(({ table, id }) => `${table} ${id}`)),
  );
  const answered = rows.filter(({ table, id }) => !waiting.has(`${table} ${id}`));
  const left = unheeded(answered, sideOf, copies);
  const unheard = notHeard(rows, sideOf, copies, {
    strategy,
    taken: result.taken,
    ties: preview.differences?.ties,
  });
  return { preview, rows, sides, waiting, result, touched, unheeded: left, unheard };
}

type Op = (typeof OPS)[string];
const rowsOf = (pc: Pc, sql: string) => pc.db.prepare(sql).all() as Array<Record<string, string>>;
const ORIGINS = ["agent_autonomous", "user_requested"] as const;
const OPEN = "SELECT id FROM sessions WHERE title = 'Open' OR title GLOB 'Open *'";
/** The Session whose finalize can be sent again: its drawings, who made its decisions, and its title. */
export const CHOSEN_OPS: Record<string, Op> = {
  ...OPS,
  origins: (pc, r, k) => {
    const [session] = rowsOf(pc, OPEN);
    const listed = rowsOf(
      pc,
      `SELECT text, origin FROM session_decisions WHERE retired_at IS NULL AND session_id = '${session?.id}' ORDER BY position`,
    );
    if (!session || listed.length === 0) return;
    pc.store.updateSessionWorkSummary(
      {
        sessionId: session.id!,
        idempotencyKey: `o${pc.name}${k}`,
        mode: "patch",
        workSummary: {
          decisions: listed.map(({ text, origin }) => ({ text: text!, origin: r(2) ? ORIGINS[r(2)]! : origin })),
        },
      } as never,
      "web",
    );
  },
  redraw: (pc, r) => {
    const [session] = rowsOf(pc, OPEN);
    if (!session) return;
    const [stored] = rowsOf(pc, `SELECT title, work_summary_json AS said FROM sessions WHERE id = '${session.id}'`);
    pc.store.finalizeSession({
      projectRoot: pc.root,
      idempotencyKey: `record:${session.id}`,
      title: r(3) ? stored!.title : `Open ${r(3)}`,
      summary: "S.",
      startedAt: "2026-03-01T00:00:00.000Z",
      completedAt: "2026-03-01T00:00:00.000Z",
      workSummary: {
        outcomes: ["O"],
        scope: ["s"],
        decisions: ["Keep it dry.", "Use steel."].map((text) => ({ text, origin: ORIGINS[r(2)]! })),
        verification: ["V"],
        nextSteps: ["Oil it.", "Paint it."].slice(r(2)),
      },
      diagrams: Array.from({ length: r(3) }, () => r(3)).map((n) => ({
        kind: "architecture",
        formatVersion: 1,
        title: `F${n}`,
        source: DIAGRAM(`F${r(2)}`),
      })),
      changedFiles: [],
      verification: { status: "in_progress" },
    } as never);
  },
  voidDrawing: (pc, r) => {
    const all = rowsOf(pc, "SELECT id, voided_at FROM session_diagrams ORDER BY id");
    const one = all[r(all.length || 1)];
    if (one) pc.store.setDiagramVoid({ diagramId: one.id!, voided: !one.voided_at, reason: `R${r(2)}` });
  },
};

/**
 * What two computers list in the same words, as a row of its own on each that says another state: the rows, and their
 * Sessions. Such a row goes with its Session, whose question comes again on the computer whose copy was not taken.
 */
function apartInSameWords(one: Pc, other: Pc): ReadonlySet<string> {
  const listed = (pc: Pc) =>
    rowsOf(
      pc,
      `SELECT 'session_decisions|' || id AS key, session_id AS session, text,
              json_array(review_status, reviewed_by, review_reason) AS state
         FROM session_decisions WHERE retired_at IS NULL
       UNION ALL SELECT 'outstanding_items|' || id, source_session_id, text, status
         FROM outstanding_items WHERE retired_at IS NULL`,
    );
  const [ours, theirs] = [listed(one), listed(other)];
  const alone = (rows: typeof ours, others: typeof ours) =>
    rows.filter(({ key }) => !others.some((e) => e.key === key));
  return new Set(
    alone(ours, theirs).flatMap((mine) =>
      alone(theirs, ours)
        .filter((row) => row.session === mine.session && row.text === mine.text && row.state !== mine.state)
        .flatMap((row) => [mine.key!, row.key!, `sessions|${mine.session}`]),
    ),
  );
}

/** The items a computer holds that the list of their Session leaves out: they are closed by that list. */
const leftOut = (pc: Pc) =>
  new Set(
    rowsOf(
      pc,
      `SELECT i.id FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
       WHERE i.text NOT IN (SELECT value FROM json_each(s.work_summary_json, '$.nextSteps'))`,
    ).map(({ id }) => `outstanding_items|${id}`),
  );

/** Each computer linked the same two by itself: who did so, a person or an Agent, is no difference of the link. */
const sameLinked = (...links: ReadonlyArray<{ says: string }>) =>
  new Set(links.map(({ says }) => (JSON.parse(says) as unknown[]).filter((_, place) => place !== 3).join())).size === 1;

const NOBODY: Answer = () => "undecided";

export function started(ops: readonly string[], r: (n: number) => number): Pc {
  const a = first("A");
  const one = (sql: string) => (a.db.prepare(sql).get() as { id: string }).id;
  const session = one("SELECT session_id AS id FROM session_decisions LIMIT 1");
  if (ops.includes("refinalize")) OPS.refinalize!(a, r, 0);
  if (ops.includes("link"))
    a.store.linkSessions(
      {
        sessionId: session,
        relatedSessionId: one("SELECT id FROM sessions WHERE title = 'Other'"),
        relation: "related",
        linked: true,
      },
      "web",
    );
  if (ops.includes("candidate")) proposed(a);
  return a;
}

export interface Tally {
  imports: number;
  asked: number;
  answered: number;
  kept: number;
  /** Per table and side, what was answered. */
  sides: Record<string, number>;
}
export interface Options {
  computers: number;
  steps: number;
  ops?: readonly string[];
  merges?: boolean;
}

export function playChosen(
  seed: number,
  { computers, steps, ops = Object.keys(CHOSEN_OPS), merges = true }: Options,
  tally: Tally,
): Found[] {
  const r = random(seed);
  idsFrom(mulberry32(seed));
  const a = started(ops, r);
  const pcs = [a, ...["B", "C"].slice(0, computers - 1).map((name) => twin(a, name))];
  const knows = pcs.map((pc) => new Map([...read(pc).keys()].map((key) => [key, new Set(["0"])])));
  const found: Found[] = [];
  const trail: string[] = [];
  const say = (kind: string, text: string) =>
    found.push({ kind, text: `seed ${seed}: ${trail.join(" · ")} ⇒ ${text}` });

  const edit = (step: number, i: number) => {
    const pc = pcs[i]!;
    const before = readWhole(pc);
    const name = ops[r(ops.length)]!;
    trail.push(`${pc.name}.${name}`);
    CHOSEN_OPS[name]!(pc, r, step);
    for (const [key, now] of readWhole(pc)) {
      const was = before.get(key);
      if (was?.counted === now.counted) continue;
      // An item closed or opened by the list of its Session goes with that list.
      if (was && key.startsWith("outstanding_items") && name !== "item") continue;
      const known = was ? knows[i]!.get(key) : undefined;
      knows[i]!.set(key, new Set([...(known ?? []), `${pc.name}${step}`]));
    }
  };

  const take = (label: string, i: number, j: number, { strategy, answer }: { strategy: Strategy; answer: Answer }) => {
    const [pc, from] = [pcs[i]!, pcs[j]!];
    const [before, file] = [readWhole(pc), readWhole(from)];
    const nameOf = keyed(pc, from);
    const sameWords = apartInSameWords(pc, from);
    const closedByList = leftOut(pc);
    const ordered = new Map(
      [...before.keys()]
        .filter((key) => key.startsWith("sessions|") && file.has(key))
        .map((key) => {
          const [here, there] = [knows[i]!.get(key)!, knows[j]!.get(key)!];
          return [key, within(there, here) ? "here" : within(here, there) ? "file" : "none"] as const;
        }),
    );
    const [held, bundle] = [fileOf(pc), fileOf(from)];
    const {
      rows,
      sides,
      waiting,
      result,
      touched,
      unheeded: left,
      unheard,
    } = importAnswered(pc, bundle, strategy, answer, r(3) === 0);
    const after = readWhole(pc);
    tally.imports += 1;
    const sideOf = (name: string) => (waiting.has(name) ? "undecided" : sides.get(name)!);
    const chosen = new Map(rows.map((row) => [nameOf(row), sideOf(`${row.table} ${row.id}`)]));
    /** A decision whose copies name another maker waits for its Session, which is the question. */
    const waits = (key: string) => {
      const [here, there] = [held, bundle].map((of) =>
        of.tables.session_decisions.find(({ id }) => key === `session_decisions|${id}`),
      );
      if (!here || !there || here.origin === there.origin) return false;
      return rows.some(
        ({ table, id }) =>
          table === "sessions" && id === here.session_id && chosen.get(`sessions|${id}`) === "undecided",
      );
    };
    const told = [...chosen].map(([key, side]) => `${key.replace(/\|.{0,4}.*$/, "")}=${side}`).join(",");
    trail.push(`${from.name}→${pc.name}${strategy === "merge" ? "(只新增)" : ""}${told ? `[${told}]` : ""}`);
    // Two answers can be about one thing: a decision or an item, and the Session that lists it.
    for (const each of left) say(`沒照選 ${rows.length > 1 ? "多題 " : ""}${each.split(":")[0]!}`, `⇒ ${each}`);
    for (const each of unheard) say(each, each);
    if (touched) say("預覽寫入", "預覽改了資料");
    const refused = new Set(result.conflictDetails.map(nameOf));
    const session = (id: string) => `sessions|${id}`;
    for (const row of rows) {
      tally.asked += 1;
      const told = `${row.table} ${sides.get(`${row.table} ${row.id}`)}`;
      tally.sides[told] = (tally.sides[told] ?? 0) + 1;
      if (row.fields.length === 0) say("問題沒有可看的差別", `${nameOf(row)} ${row.origin}`);
      if (row.fields.some(({ local, file: theirs }) => local === theirs))
        say("問題兩邊顯示一樣", `${nameOf(row)} ${JSON.stringify(row.fields)}`);
    }
    for (const key of new Set([...before.keys(), ...file.keys(), ...after.keys()])) {
      const [was, theirs, now] = [before.get(key), file.get(key), after.get(key)];
      const [mine, others] = [knows[i]!.get(key) ?? new Set<string>(), knows[j]!.get(key) ?? new Set<string>()];
      const side = chosen.get(key);
      const about = `${key}（本機知道 ${[...mine]}，檔案知道 ${[...others]}）本機 ${was?.says} 檔案 ${theirs?.says} 之後 ${now?.says} 決定者 ${[was, theirs, now].map((each) => each?.whole.slice(each.says.length)).join(" / ")}`;
      const ofSession = (theirs ?? was)?.session ?? "";
      const withSession = chosen.get(session(ofSession));
      const order = ordered.get(session(ofSession));
      const leavesNewer = strategy === "merge" && order === "file";
      const makerIsSettled = withSession ? withSession !== "undecided" : order !== "none" && !leavesNewer;
      const bare = (row: { says: string } | undefined) =>
        key.startsWith("session_decisions") && row !== undefined && isUnjudged(JSON.parse(row.says) as unknown[]);
      if (
        side &&
        was &&
        theirs &&
        !key.startsWith("outstanding_items") &&
        !sameWords.has(key) &&
        within(others, mine) !== within(mine, others)
      )
        say("多問", about);
      if (!now) {
        if (was && !bare(was) && !within(mine, others)) say("刪掉本機", about);
        if (!was && theirs && !bare(theirs) && !refused.has(key) && !refused.has(session(ofSession)) && !withSession)
          say("沒收也沒列出", about);
        knows[i]!.delete(key);
        continue;
      }
      if (key.startsWith("sessions|") && side && side !== "undecided") {
        const taken = side === "file" ? theirs : was;
        if (taken && now.whole !== taken.whole && !refused.has(key)) say("決定者不是選的那邊", about);
      }
      if (side === "undecided" && was?.says !== now.says) say("沒選卻改了", about);
      if (side === "local" && was?.says !== now.says) say("選本機卻改了", about);
      if (side === "file" && theirs?.says !== now.says && !refused.has(key)) say("選檔案卻沒收", about);
      if (side === undefined && was && theirs && was.whole !== now.whole && now.whole === theirs.whole) {
        // Who made a decision is taken decision by decision; those rows are followed themselves.
        if (key.startsWith("sessions|") && was.says === now.says) {
          knows[i]!.set(key, union(mine, others) as Set<string>);
          continue;
        }
        // The list of the file was chosen and holds an item this list had left out: shown in that question, and opened.
        const listedAgain = withSession === "file" && closedByList.has(key) && !leftOut(pc).has(key);
        const sameLink = key.startsWith("session_links|") && sameLinked(was, theirs);
        const withWords = withSession === "file" && sameWords.has(key);
        if (!within(mine, others) && !listedAgain && !sameLink && !withWords)
          say(withSession ? "跟著所屬工作蓋掉本機" : "蓋掉本機", about);
      }
      if (side === undefined && theirs && now.whole !== theirs.whole && !within(others, mine)) {
        if (key.startsWith("sessions|") && now.says === theirs.says && !refused.has(key))
          say("決定者不是選的那邊", `沒問 ${about}`);
        else if (!refused.has(key) && !(key.startsWith("session_links|") && sameLinked(now, theirs)) && !waits(key))
          say(
            withSession || refused.has(session(ofSession)) ? "只列出所屬工作" : "無聲丟掉檔案的修改",
            `${about} 所屬工作 ${withSession}`,
          );
      }
      if (side === "file" || side === "local") {
        tally.answered += 1;
        knows[i]!.set(key, new Set([...union(mine, others), `${pc.name}!${trail.length}${label}`]) as Set<string>);
      } else if (
        // Names that are alike are counted with the text of the page: not where another text stays here.
        key.startsWith("knowledge_pages") &&
        was?.whole === theirs?.whole &&
        theirs &&
        !["same", "older"].includes(standingOf(String(theirs.vv), String(now.vv)))
      )
        continue;
      else if (theirs && key.startsWith("session_links|") && sameLinked(now, theirs))
        // Who linked the two is no part of what the link says, so the change that says the same is known.
        knows[i]!.set(key, union(mine, others) as Set<string>);
      else if (
        now.whole === theirs?.whole &&
        (!key.startsWith("session_decisions") || now.counted === theirs.counted || makerIsSettled)
      )
        // Of a decision whose maker nobody settled, nothing of the file is known.
        knows[i]!.set(key, union(mine, others) as Set<string>);
      else if (!was) knows[i]!.set(key, new Set(others));
    }
    if (found.length > 0) return chosen;

    // The same file again: nothing that was answered is asked again, and nothing is written.
    const once = said(pc);
    const again = importAnswered(pc, bundle, strategy, NOBODY);
    for (const row of again.rows) {
      const side = chosen.get(nameOf(row));
      if (side !== "undecided")
        say(side ? "答過又問" : "重匯才問", `${nameOf(row)} ${row.origin} ${JSON.stringify(row.fields)}`);
    }
    if (said(pc) !== once) {
      const then = readWhole(pc);
      const moved = [...then].filter(
        ([key, { says, vv }]) => after.get(key)?.says !== says || after.get(key)?.vv !== vv,
      );
      say(
        "重匯仍寫入",
        moved.map(([key, { says, vv }]) => `${key} ${JSON.stringify(after.get(key))} → ${says} ${vv}`).join("; "),
      );
    }
    return chosen;
  };

  const anySide: Answer = () => (["file", "local", "file", "local", "undecided"] as const)[r(5)]!;
  for (let step = 1; step <= steps && found.length === 0; step += 1) {
    const i = r(computers);
    if (r(5) < 3) edit(step, i);
    else {
      const strategy = merges && r(4) === 0 ? "merge" : "newer-wins";
      take(`s${step}`, i, (i + 1 + r(computers - 1)) % computers, { strategy, answer: anySide });
    }
  }
  // Everything answered on A, whose file then goes to B: B has nothing left to ask and says the same.
  if (found.length === 0) {
    const decide: Answer = () => (r(2) ? "file" : "local");
    for (let time = 0; time < 2 && found.length === 0; time += 1)
      take(`e${time}`, 0, 1, { strategy: "newer-wins", answer: decide });
    if (found.length === 0) {
      // Words B has a row of its own for may be asked once more there, and end with the file's.
      const again = apartInSameWords(pcs[1]!, a);
      const left = take("back", 1, 0, { strategy: "newer-wins", answer: () => "file" });
      const listed = [...left.keys()].filter((key) => !again.has(key));
      if (listed.length > 0) say("全部答完另一台還是問", listed.join(", "));
      const [here, there] = [readWhole(a), readWhole(pcs[1]!)];
      for (const key of new Set([...here.keys(), ...there.keys()]))
        if (here.get(key)?.whole !== there.get(key)?.whole)
          say("全部答完兩台仍不同", `${key} A ${here.get(key)?.whole} B ${there.get(key)?.whole}`);
    }
  }
  if (found.length === 0) tally.kept += 1;
  for (const pc of pcs) pc.store.close();
  return found;
}
