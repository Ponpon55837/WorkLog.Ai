// relatedPending over every pending item (#659), judged by scoring all of them (tests/helpers/related-pending-truth.ts)
// through random histories of writes.
import { describe, expect, it } from "vitest";
import type { OutstandingItemFocus, RelatedPendingItem } from "../../packages/storage/src/outstanding-item-service.js";
import { relatedPendingTruth, type TruthFocus } from "../helpers/related-pending-truth.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const HISTORIES = Number(process.env.RELATED_PENDING_HISTORIES ?? 60);
const FIRST = Number(process.env.RELATED_PENDING_FIRST ?? 1);
const STEPS = 12;

type Answer = { items: RelatedPendingItem[]; total: number; completeness: { state: string } };
const related = (f: Fixture, input: OutstandingItemFocus): Answer =>
  (
    f.store as unknown as { outstandingItems: { relatedPending(i: OutstandingItemFocus): Answer } }
  ).outstandingItems.relatedPending(input);

function random(seed: number) {
  let state = seed * 7919 + 1;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 8) % below;
  };
}

// Overlapping words, one- and two-character ones, CJK, marks a query must quote, and identifiers of every spelling.
const WORDS = [
  "zone",
  "timezone",
  "Zone",
  "ui",
  "ab",
  "abc",
  "測試",
  "測",
  "資料庫測試",
  "索引",
  "É",
  "é",
  "e\u0301a",
  "c++",
  "x\u001fy",
  'a"b',
  "𠮷野",
];
const NAMES = [
  "#12",
  "#0012",
  "#10-#14",
  "#13 ~ #40",
  "#1-#90",
  "/pull/12",
  "/issues/00040",
  "v1.2.3",
  "1.2.3",
  "1.2.3.4",
  "#7",
  "&#12",
  "#5.1",
  "5",
  "12",
];
const PATHS = [
  "src/a.ts",
  "SRC/A.ts",
  "src\\a.ts",
  "./src/a.ts",
  "src//a.ts",
  "a.ts",
  "pkg/src/a.ts",
  "src/a.ts/x.ts",
  "src",
  "src/",
  "src/ab.ts",
  "xsrc/a.ts",
  "/abs/pkg/src/a.ts",
  "É/a.ts",
  "é/a.ts",
  "b\u001fsrc/a.ts",
  "%11;/a.ts",
  "%/a.ts",
  "資料/測試.ts",
  "a",
  "src-old/a.ts",
  "src.ts",
  "x/a.ts-b",
  "a.ts.bak",
];
const QUERIES = [
  "src/a.ts",
  "a.ts",
  "src",
  "pkg/src/a.ts",
  "deep/pkg/src/a.ts",
  "x/a",
  "é/a.ts",
  "資料",
  "測試.ts",
  "/a.ts",
  "x//a.ts",
  "src/a.ts/x.ts",
  "%11;/a.ts",
  "%/a.ts",
];
/** As many as a request may name, with too many last segments to look for each. */
const MANY_QUERIES = [...QUERIES.slice(0, 11), ...Array.from({ length: 9 }, (_, n) => `none/${n}.ts`)];
const TERMS = [
  "zone",
  "timezone",
  "ui",
  "ab",
  "abc",
  "bc",
  "測試",
  "測",
  "資料",
  "庫測",
  "索引",
  "é",
  "e",
  "12",
  "1",
  "one",
  "野",
  "𠮷野",
  "nothing",
  "src",
  "y",
];

function world(seed: number) {
  const r = random(seed);
  const pick = <T>(list: readonly T[]) => list[r(list.length)]!;
  const f = fixture();
  const { db } = f;
  const projects = [f.project("alpha"), f.project("beta")];
  const template = f.finalize(projects[0]!, "t", {
    completedAt: "2026-01-01T00:00:00.000Z",
    files: [],
    nextSteps: ["t"],
  });
  const get = (table: string, where: string) =>
    db.prepare(`SELECT * FROM ${table} WHERE ${where}`).get(template) as Record<string, unknown>;
  const addSession = copyRows(db, "sessions", get("sessions", "id = ?"));
  const addItem = copyRows(db, "outstanding_items", get("outstanding_items", "source_session_id = ?"));
  let next = 0;
  const words = (n: number) =>
    Array.from({ length: 1 + r(n) }, () => pick(r(4) ? WORDS : NAMES)).join(pick([" ", "", ", "]));
  const summary = () => (r(4) ? words(4) : `${"。".repeat(1_990 + r(14))}${pick(WORDS)} ${words(2)}`);
  const pathsJson = () =>
    r(12) ? JSON.stringify(Array.from({ length: r(5) }, () => pick(PATHS))) : pick(["{", "null", "[1,null]"]);
  const when = () => new Date(Date.UTC(2026, 0, 1 + r(4))).toISOString();
  const ids = (table: string) =>
    (db.prepare(`SELECT id FROM ${table} ORDER BY walk_seq`).all() as Array<{ id: string }>).map(({ id }) => id);
  const session = () => {
    const id = `s-${r(1000)}-${next++}`;
    addSession({
      id,
      idempotency_key: id,
      project_id: pick(projects).id,
      title: words(3),
      summary: summary(),
      completed_at: when(),
      changed_files_json: pathsJson(),
    });
    return id;
  };
  const item = (source: string) => {
    const id = `i-${r(1000)}-${next++}`;
    const { project_id } = db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(source) as {
      project_id: string;
    };
    addItem({ id, project_id, source_session_id: source, position: next, text: `${words(4)}.` });
  };
  const steps: Array<() => void> = [
    () => {
      const id = session();
      for (let n = r(6); n > 0; n -= 1) item(id);
    },
    () => item(pick(ids("sessions"))),
    () =>
      db
        .prepare("UPDATE outstanding_items SET status = ? WHERE id = ?")
        .run(pick(["pending", "completed", "not_needed"]), pick(ids("outstanding_items"))),
    () =>
      db
        .prepare("UPDATE outstanding_items SET text = ? WHERE id = ?")
        .run(`${words(4)}!`, pick(ids("outstanding_items"))),
    () =>
      db
        .prepare("UPDATE sessions SET voided_at = CASE WHEN voided_at IS NULL THEN completed_at END WHERE id = ?")
        .run(pick(ids("sessions"))),
    () =>
      db
        .prepare("UPDATE sessions SET title = ?, summary = ? WHERE id = ?")
        .run(words(3), summary(), pick(ids("sessions"))),
    () =>
      db
        .prepare("UPDATE sessions SET changed_files_json = ?, completed_at = ? WHERE id = ?")
        .run(pathsJson(), when(), pick(ids("sessions"))),
    () =>
      db
        .prepare(
          "DELETE FROM outstanding_items WHERE id = ? AND id NOT IN (SELECT item_id FROM outstanding_item_events)",
        )
        .run(pick(ids("outstanding_items"))),
    () =>
      db
        .prepare("UPDATE projects SET status = ? WHERE id = ?")
        .run(pick(["tracked", "tracked", "ignored"]), projects[1]!.id),
  ];
  const focus = (): { input: OutstandingItemFocus; truth: TruthFocus } => {
    // One in six asks by the next steps alone, where only the first three items that name one count.
    const stepsOnly = r(6) === 0;
    const terms = [...new Set(Array.from({ length: stepsOnly ? 0 : r(6) }, () => pick(TERMS)))];
    const some = [...new Set(Array.from({ length: stepsOnly ? 0 : r(3) }, () => pick(QUERIES)))];
    const paths = some.length > 0 && r(5) === 0 ? MANY_QUERIES : some;
    const sources = [...new Set(Array.from({ length: stepsOnly || r(3) ? 0 : 1 + r(4) }, () => pick(ids("sessions"))))];
    const rest = {
      ...(r(2) ? { excludeItems: [pick(ids("outstanding_items")), pick(ids("outstanding_items"))] } : {}),
      ...(r(2) ? { excludeSession: pick(ids("sessions")) } : {}),
      ...(!stepsOnly && r(2) ? { identifierText: `${pick(NAMES)}, ${pick(NAMES)}` } : {}),
      ...(stepsOnly || r(2) ? { nextSteps: [pick(NAMES), pick(NAMES)] } : {}),
      ...(r(2) ? { projectId: projects[0]!.id } : {}),
    };
    return {
      truth: { terms, paths, sources, ...rest },
      input: {
        task: "",
        paths: [...paths, ...paths],
        sourceSessionIds: sources,
        projectId: rest.projectId,
        excludeItemIds: rest.excludeItems,
        excludeSourceSessionId: rest.excludeSession,
        identifierText: rest.identifierText,
        nextSteps: rest.nextSteps,
      },
    };
  };
  for (let n = 0; n < 6; n += 1) steps[0]!();
  return { f, r, steps, focus };
}

describe("related pending items", () => {
  it(`answers as scoring every item does (${HISTORIES} histories)`, { timeout: 600_000 }, () => {
    let asked = 0;
    const seen = { full: 0, done: 0, step: 0, empty: 0, unread: 0 };
    for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
      const { f, r, steps, focus } = world(seed);
      for (let step = 0; step < STEPS; step += 1) {
        for (let n = 1 + r(3); n > 0; n -= 1) steps[r(steps.length)]!();
        const { input, truth } = focus();
        // Each of TERMS is a word by itself, which a task keeps unless it is one letter or digit. Said twice, it counts
        // once.
        input.task = [...truth.terms, ...truth.terms].join(" ");
        truth.terms = truth.terms.filter((term) => term.length > 1 || /\p{Script=Han}/u.test(term));
        const { unread, ...wanted } = relatedPendingTruth(f.db, truth);
        const answer = related(f, input);
        const label = `history ${seed}, step ${step}: ${JSON.stringify(input)}`;
        expect(answer.completeness, label).toEqual(
          unread ? { state: "pending", projection: "session_paths", reason: "skipped" } : { state: "complete" },
        );
        expect(
          {
            items: answer.items.map((i) => ({
              id: i.id,
              text: i.text,
              done: i.possiblyDone === true,
              step: i.possibleDuplicateOf,
            })),
            total: answer.total,
          },
          label,
        ).toEqual(wanted);
        asked += 1;
        if (wanted.items.length === 5) seen.full += 1;
        if (wanted.items.some((i) => i.done)) seen.done += 1;
        if (wanted.items.some((i) => i.step !== undefined)) seen.step += 1;
        if (wanted.total === 0) seen.empty += 1;
        if (unread) seen.unread += 1;
      }
    }
    if (process.env.RELATED_PENDING_HISTORIES) console.log(JSON.stringify({ histories: HISTORIES, asked, seen }));
    if (HISTORIES >= 60) for (const count of Object.values(seen)) expect(count).toBeGreaterThan(5);
  });
});
