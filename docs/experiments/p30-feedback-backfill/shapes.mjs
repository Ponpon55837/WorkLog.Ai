// The old shapes and their answers, written by hand; a-backfill.mjs upgrades them and c-old-files.mjs exports them.
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, URL } from "node:url";
import { directory, productUrl } from "./replica.mjs";
import { Computer } from "./world.mjs";

const { WorkIntelligenceStore: Old } = await import(productUrl);
const FIXTURE = fileURLToPath(new URL("../../../tests/fixtures/upgrade/schema-46.sqlite", import.meta.url));

const T = (day, rest = "T00:00:00.000Z") => `2026-09-${String(day).padStart(2, "0")}${rest}`;
/** Sessions of the cases: `S`, `U` are plain, `V` is voided, `X` was deleted for good. */
export const RULE = "rule";
const none = { at: null, session: null, review: null, confirmed: 0, contradicted: 0 };
const person = (at, extra) => ({ kind: "manual_confirm", session: null, at, ...extra });
const applied = (session, at, extra) => ({ kind: "applied", session, at, ...extra });
const doubt = (session, at, extra) => ({ kind: "contradicted", session, at, ...extra });

/**
 * name; the columns as stored; `rows` the report rows; `audits` which facts have an audit row; `want` the answer
 * written by hand; `why` when it is not what the columns said; `ids` what the added row must be called.
 */
export const CASES = [
  { name: "never reported", columns: {}, want: none },
  { name: "columns only, person", columns: { at: T(2) }, want: { ...none, at: T(2), confirmed: 1 }, ids: "content" },
  {
    name: "columns only, Session",
    columns: { at: T(2), session: "S" },
    want: { ...none, at: T(2), session: "S", confirmed: 1 },
    ids: "content",
  },
  {
    name: "columns only, in doubt",
    columns: { review: "S", reviewAt: T(2) },
    want: { ...none, review: "S", contradicted: 1 },
    ids: "content",
  },
  {
    name: "columns only, confirmed and later in doubt",
    columns: { at: T(2), review: "S", reviewAt: T(3) },
    want: { ...none, at: T(2), review: "S", confirmed: 1, contradicted: 1 },
    ids: "content",
  },
  {
    name: "audit but no row, person",
    columns: { at: T(2) },
    audits: [person(T(2))],
    want: { ...none, at: T(2), confirmed: 1 },
    ids: "audit",
  },
  {
    name: "audit but no row, in doubt",
    columns: { review: "S", reviewAt: T(2) },
    audits: [doubt("S", T(2))],
    want: { ...none, review: "S", contradicted: 1 },
    ids: "audit",
  },
  {
    name: "rows present, person then Session",
    columns: { at: T(4), session: "S" },
    rows: [person(T(2)), applied("S", T(4))],
    want: { ...none, at: T(4), session: "S", confirmed: 2 },
  },
  {
    name: "rows present, contradiction settled by a later person",
    columns: { at: T(4) },
    rows: [doubt("S", T(3)), person(T(4))],
    want: { ...none, at: T(4), confirmed: 1, contradicted: 1 },
  },
  {
    name: "contradiction dated before the confirmation",
    columns: { at: T(4) },
    rows: [person(T(4)), doubt("S", T(2))],
    want: { ...none, at: T(4), confirmed: 1, contradicted: 1 },
  },
  {
    name: "contradiction at the confirmation's own instant",
    columns: { at: T(4) },
    rows: [person(T(4)), doubt("S", T(4))],
    want: { ...none, at: T(4), confirmed: 1, contradicted: 1 },
  },
  {
    name: "two Sessions in doubt, the later is named",
    columns: { review: "U", reviewAt: T(5) },
    rows: [doubt("S", T(3)), doubt("U", T(5))],
    want: { ...none, review: "U", contradicted: 2 },
  },
  {
    name: "the same person's confirmation twice",
    columns: { at: T(2) },
    rows: [person(T(2)), person(T(2))],
    want: { ...none, at: T(2), confirmed: 1 },
  },
  {
    name: "the same person's confirmation twice, one withdrawn",
    era: 75,
    columns: { at: T(2) },
    rows: [person(T(2)), person(T(2), { reversed: T(6) })],
    want: none,
    why: `${RULE}: withdrawn on one computer is withdrawn`,
  },
  {
    name: "a withdrawn confirmation stays withdrawn",
    era: 75,
    columns: { at: T(2) },
    rows: [person(T(2)), person(T(4), { reversed: T(6) })],
    want: { ...none, at: T(2), confirmed: 1 },
  },
  {
    name: "the columns still say a withdrawn confirmation",
    era: 75,
    columns: { at: T(4) },
    rows: [person(T(4), { reversed: T(6) })],
    want: none,
    why: `${RULE}: a reversed row is the fact, the column is behind it`,
  },
  {
    name: "source Session voided, rows present",
    columns: { at: T(4), session: "V" },
    rows: [person(T(2)), applied("V", T(4))],
    want: { ...none, at: T(2), confirmed: 1 },
    why: `${RULE}: a voided Session says nothing (restoring it brings the answer back)`,
  },
  {
    name: "source Session voided, columns only",
    columns: { review: "V", reviewAt: T(4) },
    want: none,
    why: `${RULE}: a voided Session says nothing (its row is kept, so restoring it brings the doubt back)`,
    restored: { ...none, review: "V", contradicted: 1 },
    ids: "content",
  },
  {
    name: "source Session deleted, its contradiction left",
    columns: { review: "X", reviewAt: T(4) },
    want: none,
    why: `${RULE}: a report needs its Session; reported as "its Session is gone"`,
    lost: "its Session is gone",
  },
  {
    name: "source Session deleted, only its time left, audit names it",
    columns: { at: T(4) },
    audits: [applied("X", T(4))],
    want: none,
    why: `${RULE}: a report needs its Session; the time is no person's`,
    lost: "its Session is gone",
  },
  {
    name: "source Session deleted, only its time left, no audit",
    columns: { at: T(4) },
    want: { ...none, at: T(4), confirmed: 1 },
    ids: "content",
    note: "cannot be told from a person's confirmation; the answer is the column's, its author is a guess",
  },
  {
    name: "one Session with both kinds (#623)",
    columns: { at: T(4), session: "S" },
    rows: [applied("S", T(4)), doubt("S", T(4))],
    want: { ...none, review: "S" },
    why: `${RULE}: both kinds of one Session are a conflict, neither counts`,
  },
  {
    name: "a contradiction dated ahead of the person who settled it",
    columns: { at: T(4) },
    rows: [doubt("S", T(5)), person(T(4))],
    want: { ...none, at: T(4), review: "S", confirmed: 1, contradicted: 1 },
    why: `${RULE}: compared by time the doubt is later; which came first is not in the rows`,
  },
  {
    name: "the columns are behind the rows",
    columns: { at: T(2) },
    rows: [person(T(2)), applied("S", T(5))],
    want: { ...none, at: T(5), session: "S", confirmed: 2 },
    why: `${RULE}: the rows are the facts`,
  },
  {
    name: "the doubt's time cannot be read",
    columns: { review: "S", reviewAt: "yesterday" },
    want: { ...none, review: "S", contradicted: 1 },
    ids: "content",
    note: "the time is taken from the Session, whose completion a report is dated by",
  },
  {
    name: "other spelling, columns only",
    era: 46,
    columns: { at: "2026-09-02T08:00:00+08:00" },
    want: { ...none, at: T(2), confirmed: 1 },
    ids: "content",
  },
  {
    name: "other spelling, audit row",
    era: 46,
    columns: { at: "2026-09-02T08:00:00+08:00" },
    audits: [person("2026-09-02T08:00:00+08:00")],
    want: { ...none, at: T(2), confirmed: 1 },
    ids: "audit",
  },
  {
    name: "other spelling, in doubt (review_json is not respelled)",
    era: 46,
    columns: { review: "S", reviewAt: "2026-09-02T00:00:00Z" },
    audits: [doubt("S", "2026-09-02T00:00:00Z")],
    want: { ...none, review: "S", contradicted: 1 },
    ids: "audit",
  },
  {
    name: "other spelling, one confirmation twice in two spellings",
    era: 46,
    columns: { at: "2026-09-02T08:00:00+08:00" },
    rows: [person("2026-09-02T08:00:00+08:00"), person("2026-09-02T00:00:00Z")],
    want: { ...none, at: T(2), confirmed: 1 },
  },
];

export const uuid = (kind, index, part = 0) =>
  `${kind}0000000-0000-4000-8000-${String(index).padStart(6, "0")}${String(part).padStart(6, "0")}`;
export const session = (name) => (name ? uuid("5", "SUVX".indexOf(name)) : null);

/** Writes the cases as an old version left them: plain SQL, into a file of that version. */
function shape(path, era) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA synchronous = OFF");
  const like = (table, change) => {
    const row = { ...db.prepare(`SELECT * FROM ${table} LIMIT 1`).get(), ...change };
    delete row.walk_seq;
    const names = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
      ...Object.values(row),
    );
    return row;
  };
  const project = db.prepare("SELECT project_id FROM sessions LIMIT 1").get().project_id;
  for (const name of "SUV")
    like("sessions", {
      id: session(name),
      project_id: project,
      idempotency_key: name,
      voided_at: name === "V" ? T(9) : null,
      void_reason: name === "V" ? "Synthetic." : null,
    });
  const cases = CASES.map((entry, index) => ({ ...entry, id: uuid("a", index), index })).filter(
    (entry) => entry.era === undefined || entry.era === era,
  );
  for (const { id, index, columns, rows = [], audits = [] } of cases) {
    like("knowledge", {
      id,
      project_id: project,
      session_id: null,
      idempotency_key: id,
      title: `Case ${index}`,
      status: "active",
      supersedes_id: null,
      last_confirmed_at: columns.at ?? null,
      last_confirmed_session_id: session(columns.session),
      review_json: columns.review
        ? JSON.stringify({ reason: "contradicted", sessionId: session(columns.review), at: columns.reviewAt })
        : null,
    });
    rows.forEach((row, part) => {
      db.prepare(
        `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(uuid("f", index, part), id, project, session(row.session), row.kind, row.at);
      if (row.reversed)
        db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(
          row.reversed,
          uuid("f", index, part),
        );
    });
    audits.forEach((row, part) => {
      const isDoubt = row.kind === "contradicted";
      const after = isDoubt
        ? { review: { reason: "contradicted", sessionId: session(row.session), at: row.at } }
        : { lastConfirmedAt: row.at, ...(row.session ? { lastConfirmedSessionId: session(row.session) } : {}) };
      db.prepare(
        `INSERT INTO knowledge_audit (id, knowledge_id, project_id, action, after_json, changed_fields_json, occurred_at) VALUES (?, ?, ?, 'updated', ?, ?, ?)`,
      ).run(
        uuid("e", index, part),
        id,
        project,
        JSON.stringify(after),
        isDoubt ? '["review"]' : '["lastConfirmedAt"]',
        row.at,
      );
    });
  }
  // The two eras differ in what they check; a file with a dangling reference is not one the product could hold.
  const dangling = db.prepare("PRAGMA foreign_key_check").all();
  if (dangling.length > 0) throw new Error(`Shaped file is not valid: ${JSON.stringify(dangling)}`);
  db.close();
  return cases;
}

let copies = 0;
export const copyOf = (path) => {
  const copy = join(directory, `a-${(copies += 1)}.db`);
  copyFileSync(path, copy);
  return copy;
};
export const columnsOf = (db, id) => {
  const row = db
    .prepare("SELECT last_confirmed_at, last_confirmed_session_id, review_json FROM knowledge WHERE id = ?")
    .get(id);
  return {
    at: row.last_confirmed_at,
    session: row.last_confirmed_session_id,
    review: row.review_json ? JSON.parse(row.review_json).sessionId : null,
  };
};
export const named = (value) => ({
  ...value,
  session: value.session ? "SUVX"[Number(value.session.slice(24, 30))] : null,
  review: value.review ? "SUVX"[Number(value.review.slice(24, 30))] : null,
});
export const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export const files = [46, 75].map((era) => {
  const path = join(directory, `shaped-${era}.db`);
  copyFileSync(FIXTURE, path);
  if (era === 75) {
    const upgraded = new Computer(Old, path);
    upgraded.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    upgraded.close();
  }
  const cases = shape(path, era);
  const old = new Computer(Old, copyOf(path));
  const before = new Map(cases.map(({ id }) => [id, named(columnsOf(old.db, id))]));
  old.close();
  return { era, path, cases, before };
});
