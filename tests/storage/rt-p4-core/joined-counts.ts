// A row that counts a change of the other computer says "I know it": the next import then takes this copy for the newer
// one, and asks nobody. So an import may add counts to a row only where that is true.
import {
  standingOf,
  VERSIONED_TABLES,
  type ImportDifferenceRow,
  type ProjectDataExport,
  type ProjectDataRow,
  type VersionedTable,
} from "../../../packages/core/src/index.js";
import { hydrateRow } from "../../../packages/storage/src/project-data-spill.js";
import type { LinkRow } from "../../../packages/storage/src/session-link-merge.js";
import { isDecidedLink } from "../../../packages/storage/src/query/validity.js";
import { CHOSEN_OPS, copyIn, importAnswered, started } from "./chosen.js";
import { COUNTED_COLUMNS } from "./counted-columns.js";
import { random } from "./fuzz.js";
import { listing } from "./ids.js";
import { fileOf, twin, type Pc } from "./world.js";

type Side = "file" | "local" | "undecided";
type Strategy = "newer-wins" | "merge";
type Copy = ProjectDataRow & { vv: string };
type Copies = Record<"before" | "file" | "after", ProjectDataExport>;

/** The two Sessions of a link; each computer may have made it under an ID of its own. */
const endsOf = (row: ProjectDataRow) => [row.session_id, row.related_session_id].map(String).sort().join();
const keyOf = (table: VersionedTable, row: ProjectDataRow) =>
  table === "session_links" ? endsOf(row) : String(row.id);

function copiesOf(bundle: ProjectDataExport, table: VersionedTable): Map<string, Copy> {
  const rows = bundle.tables[table] as unknown as ProjectDataRow[];
  return new Map(
    rows.map((row) => {
      const full = hydrateRow(row);
      // What a Session says beside its columns: who made its decisions, and its drawings.
      const beside = table === "sessions" ? copyIn(bundle, { table, id: row.id } as ImportDifferenceRow)?.row : {};
      // Nobody's review is one state, stored as waiting or as confirmed by who made the decision.
      const unreviewed = table === "session_decisions" && !full.reviewed_by && !full.reviewed_at && !full.knowledge_id;
      return [keyOf(table, row), { ...beside, ...full, ...(unreviewed && { review_status: "none" }) } as Copy];
    }),
  );
}

/** A link says neither end first here, nor who made it; a row that is stored under a key is read as under that key. */
const NO_CONTENT: Partial<Record<VersionedTable, readonly string[]>> = {
  session_links: ["session_id", "related_session_id", "source"],
  session_diagrams: ["idempotency_key"],
  knowledge: ["idempotency_key"],
};

/** The columns in which two copies say another thing, by the list written by hand. */
function apart(table: VersionedTable, one: ProjectDataRow, other: ProjectDataRow): string[] {
  const columns = Object.entries(COUNTED_COLUMNS[table]).filter(([column, [verdict]]) => {
    if (NO_CONTENT[table]?.includes(column)) return false;
    const [left, right] = [one[column] ?? null, other[column] ?? null];
    if (verdict === "counts") return left !== right;
    if (verdict === "presence") return Boolean(left) !== Boolean(right);
    return verdict === "choice" && Boolean(left) && Boolean(right) && left !== right;
  });
  const beside = table === "sessions" ? ["makers", "drawings"].filter((each) => one[each] !== other[each]) : [];
  return [...columns.map(([column]) => column), ...beside];
}

const sessionOf = (table: VersionedTable, row: ProjectDataRow) =>
  table === "outstanding_items"
    ? row.source_session_id
    : ["session_decisions", "session_diagrams"].includes(table)
      ? row.session_id
      : undefined;
const saysMore = (vv: string, than: string) => !["same", "older"].includes(standingOf(vv, than));

/** An item that only its list closed says nothing of its own. */
const leftItsList = (row: ProjectDataRow) => Boolean(row.retired_at) && row.status === "not_needed";

/**
 * What a row says that its Session decides: who made a decision, and an item that a list closed. The Session does so
 * where its own order is told, and the row then says what the newer one gives it.
 */
function bySession(table: VersionedTable, column: string, { was, theirs, now, order }: Judging): boolean {
  if (order !== "newer" && order !== "older") return false;
  const given = order === "newer" ? theirs : was;
  if (table === "session_decisions") return column === "origin" && now.origin === given.origin;
  return table === "outstanding_items" && column === "status" && (leftItsList(was) || leftItsList(theirs));
}
interface Judging {
  was: Copy;
  theirs: Copy;
  now: Copy;
  /** Where the Session of the file stands against the one here. */
  order: string | undefined;
}

/**
 * A Session and its decisions that another maker is told of on each side are settled together: where one of them is
 * left open, none may count what the file says, and an answer that was given to one alone is not taken.
 */
function splitGroups({ before, file, after }: Copies, sideOf: (table: string, key: string) => Side): string[] {
  const read = (bundle: ProjectDataExport) =>
    [copiesOf(bundle, "sessions"), copiesOf(bundle, "session_decisions")] as const;
  const [ours, mine] = read(before);
  const [theirs, sent] = read(file);
  const [kept, left] = read(after);
  return [...ours].flatMap(([id, here]) => {
    const there = theirs.get(id);
    if (!there || sideOf("sessions", id) !== "undecided") return [];
    const order = standingOf(there.vv, here.vv);
    const now = kept.get(id)!;
    if (["same", "older"].includes(order) || (order === "newer" && apart("sessions", now, there).length === 0))
      return [];
    const remade = [...mine].filter(
      ([key, row]) => row.session_id === id && sent.has(key) && sent.get(key)!.origin !== row.origin,
    );
    const answered = (key: string) => sideOf("session_decisions", key) !== "undecided";
    const alike = apart("sessions", here, there).length === 0;
    if (remade.length === 0 || (alike && remade.every(([key]) => answered(key)))) return [];
    return [
      ...(saysMore(now.vv, here.vv) ? ["the Session counts more, and who made a decision of it is open"] : []),
      ...remade.flatMap(([key, row]) => {
        const stays = left.get(key);
        if (stays && !saysMore(stays.vv, row.vv) && apart("session_decisions", stays, row).length === 0) return [];
        return [`a decision ${answered(key) ? "takes its answer" : "changes"}, and the group of its Session is open`];
      }),
    ];
  });
}

/**
 * The rows whose counts an import made larger, though the two copies did not say the same as they were stored, nobody
 * chose between them or between their Sessions, and no order of theirs was told and followed.
 */
export function wronglyJoined({ before, file, after }: Copies, sideOf: (table: string, key: string) => Side): string[] {
  const sessions = { before: copiesOf(before, "sessions"), file: copiesOf(file, "sessions") };
  const rows = VERSIONED_TABLES.flatMap((table) => {
    const [held, sent] = [copiesOf(before, table), copiesOf(file, table)];
    return [...copiesOf(after, table)].flatMap(([key, now]) => {
      const [was, theirs] = [held.get(key), sent.get(key)];
      if (!was || !saysMore(now.vv, was.vv)) return [];
      const session = String(sessionOf(table, was));
      if (sideOf(table, key) !== "undecided" || sideOf("sessions", session) !== "undecided") return [];
      const joined = theirs && saysMore(theirs.vv, was.vv) && !saysMore(theirs.vv, now.vv);
      if (!joined)
        return apart(table, was, now).length > 0 ? [] : [`${table} counts more by itself, and says the same`];
      const [ours, other] = [sessions.before.get(session), sessions.file.get(session)];
      const order = ours && other && standingOf(other.vv, ours.vv);
      const settled = (column: string) => bySession(table, column, { was, theirs, now, order });
      const differ = apart(table, was, theirs).filter((column) => !settled(column));
      if (differ.length === 0) return [];
      const standing = standingOf(theirs.vv, was.vv);
      const left = apart(table, now, theirs).filter((column) => !settled(column));
      // The newer copy was taken: what is left of the difference is none.
      if (standing === "newer" && left.length === 0) return [];
      const told = order ? `, its Session ${order}` : "";
      return [`${table} joined ${standing}${told}: apart in ${differ.join()}, still in ${left.join() || "nothing"}`];
    });
  });
  return [...rows, ...splitGroups({ before, file, after }, sideOf)];
}

/**
 * The newer Sessions of a file that nobody was asked about and that were not refused, and that are not here now with
 * what they say and count: a question of one decision holds its own row back, never its Session.
 */
export function heldBack({ before, file, after }: Copies, told: ReadonlySet<string>): string[] {
  const [held, kept] = [copiesOf(before, "sessions"), copiesOf(after, "sessions")];
  return [...copiesOf(file, "sessions")].flatMap(([id, there]) => {
    const [here, now] = [held.get(id), kept.get(id)];
    if (!here || !now || told.has(`sessions ${id}`) || standingOf(there.vv, here.vv) !== "newer") return [];
    const left = apart("sessions", now, there);
    return [
      ...(left.length > 0 ? [`a newer Session is not taken: still in ${left.join()}`] : []),
      ...(saysMore(there.vv, now.vv) ? ["a newer Session is not counted"] : []),
    ];
  });
}

/** What a copy says beyond what is compared: its choices, and that somebody decided a link or closed an item. */
function beyond(table: VersionedTable, row: ProjectDataRow): string[] {
  const chosen = Object.entries(COUNTED_COLUMNS[table]).filter(
    ([column, [verdict]]) => verdict === "choice" && row[column],
  );
  const decided = table === "session_links" && isDecidedLink(row as unknown as LinkRow);
  // Its list closes an item with both times alike; a person's "not needed" has a time of its own.
  const closed = table === "outstanding_items" && row.status === "not_needed" && row.retired_at !== row.updated_at;
  return [
    ...chosen.map(([column]) => `${column} ${String(row[column])}`),
    ...(decided ? ["decided"] : []),
    ...(closed ? ["closed by a person"] : []),
  ];
}

/**
 * The rows that say all the file's copy does, that nobody is told of, and that do not count what it counts: whoever
 * changes one next is asked about it for nothing.
 */
export function needlesslyApart({ before, file, after }: Copies, told: ReadonlySet<string>, met: Map<string, number>) {
  // A Session waits for its decisions that name another maker, and those that are told of are not all answered.
  const [mine, sent] = [before, file].map((of) => copiesOf(of, "session_decisions"));
  const waits = (session: string) =>
    [...mine!].some(([key, row]) => {
      const origin = sent!.get(key)?.origin;
      return row.session_id === session && told.has(`session_decisions ${key}`) && origin && origin !== row.origin;
    });
  // A page goes by its history as well, which is not read here.
  return VERSIONED_TABLES.filter((table) => table !== "knowledge_pages").flatMap((table) => {
    const [held, sent] = [copiesOf(before, table), copiesOf(file, table)];
    return [...copiesOf(after, table)].flatMap(([key, now]) => {
      const [was, theirs] = [held.get(key), sent.get(key)];
      if (!was || !theirs || !saysMore(theirs.vv, was.vv) || apart(table, was, theirs).length > 0) return [];
      const session = `sessions ${String(sessionOf(table, was) ?? key)}`;
      if (told.has(`${table} ${String(was.id)}`) || told.has(`${table} ${String(theirs.id)}`) || told.has(session))
        return [];
      if (table === "sessions" && waits(key)) return [];
      if (!beyond(table, theirs).every((each) => beyond(table, was).includes(each))) return [];
      met.set(table, (met.get(table) ?? 0) + 1);
      return saysMore(theirs.vv, now.vv) ? [`${table} says all the file does, and does not count it`] : [];
    });
  });
}

type Op = (typeof CHOSEN_OPS)[string];
const WORDS = ["Keep it dry.", "Use steel."];
const MAKERS = ["agent_autonomous", "user_requested"] as const;
const listedBy = (pc: Pc) =>
  pc.db.prepare("SELECT id FROM sessions WHERE title <> 'Other' ORDER BY title LIMIT 1").get() as { id: string };
/** What leaves the list and comes again, and titles that say the same again: the copies are alike, their counts not. */
export const JOINED_OPS: Readonly<Record<string, Op>> = {
  ...CHOSEN_OPS,
  relist: (pc, r, k) => {
    const decisions = WORDS.filter(() => r(3) === 0).map((text) => ({ text, origin: MAKERS[r(2)]! }));
    const nextSteps = ["Measure the valve.", "Oil it."].filter(() => r(2) === 0);
    const input = { sessionId: listedBy(pc).id, idempotencyKey: `j${pc.name}${k}`, mode: "patch" };
    listing(pc.name, () =>
      pc.store.updateSessionWorkSummary(
        {
          ...input,
          workSummary: r(3) ? { decisions } : { decisions, nextSteps },
        } as never,
        "web",
      ),
    );
  },
  /** The list as it is, made by others. */
  remake: (pc, r, k) => {
    const { id } = listedBy(pc);
    const listed = pc.db
      .prepare("SELECT text FROM session_decisions WHERE session_id = ? AND retired_at IS NULL ORDER BY position")
      .all(id) as Array<{ text: string }>;
    if (listed.length === 0) return;
    const decisions = listed.map(({ text }) => ({ text, origin: MAKERS[r(2)]! }));
    const input = { sessionId: id, idempotencyKey: `m${pc.name}${k}`, mode: "patch", workSummary: { decisions } };
    listing(pc.name, () => pc.store.updateSessionWorkSummary(input as never, "web"));
  },
  again: (pc, r) => void pc.store.updateSessionTitle({ sessionId: listedBy(pc).id, title: `Title ${r(2)}` }),
};

export function playJoined(seed: number, computers: number, steps: number, names = Object.keys(JOINED_OPS)) {
  const r = random(seed);
  const a = started(names, r);
  const pcs = [a, ...["B", "C", "D"].slice(0, computers - 1).map((name) => twin(a, name))];
  const trail: string[] = [];
  const faults = new Map<string, string>();
  const tally = { imports: 0, grown: 0, alike: new Map<string, number>() };
  // The operations a history has are few, so that they meet.
  const ops = Array.from({ length: 5 }, () => names[r(names.length)]!);
  if (r(2)) ops.push("relist", "relist", "review", "again");
  // A candidate is decided once on a computer, so it is among them more often than by chance.
  else ops.push("candidate");
  for (let step = 1; step <= steps; step += 1) {
    const at = r(computers);
    const pc = pcs[at]!;
    if (r(5) < 3) {
      const name = ops[r(ops.length)]!;
      trail.push(`${pc.name}.${name}`);
      JOINED_OPS[name]!(pc, r, step);
      continue;
    }
    const from = pcs[(at + 1 + r(computers - 1)) % computers]!;
    const strategy: Strategy = r(3) === 0 ? "merge" : "newer-wins";
    const mood = r(3);
    const [before, file] = [fileOf(pc), fileOf(from)];
    const { rows, sides, result, unheard } = importAnswered(
      pc,
      file,
      strategy,
      () =>
        mood === 0
          ? "undecided"
          : mood === 1
            ? (["file", "local", "undecided"] as const)[r(3)]!
            : r(2)
              ? "file"
              : "local",
      r(3) === 0,
    );
    const links = [...file.tables.session_links, ...before.tables.session_links];
    const answers = new Map(
      rows.map(({ table, id }) => {
        const link = table === "session_links" && links.find((each) => each.id === id);
        return [`${table} ${link ? endsOf(link as never) : id}`, sides.get(`${table} ${id}`)!];
      }),
    );
    trail.push(
      `${from.name}→${pc.name}(${strategy}${rows.map(({ table, id }) => ` ${table}=${sides.get(`${table} ${id}`)}`).join()})`,
    );
    tally.imports += 1;
    const after = fileOf(pc);
    const copies = { before, file, after };
    const told = new Set([...rows, ...result.conflictDetails].map(({ table, id }) => `${table} ${id}`));
    const wrong = wronglyJoined(copies, (table, key) => answers.get(`${table} ${key}`) ?? "undecided");
    // Only what is new is taken by a merge, and a newer Session is not.
    for (const fault of [
      ...wrong,
      ...unheard,
      ...needlesslyApart(copies, told, tally.alike),
      ...(strategy === "merge" ? [] : heldBack(copies, told)),
    ])
      if (!faults.has(fault)) faults.set(fault, `seed ${seed}, step ${step}: ${trail.join(" · ")}`);
    if (JSON.stringify(before.tables) !== JSON.stringify(after.tables)) tally.grown += 1;
  }
  for (const pc of pcs) pc.store.close();
  return { faults, tally };
}
