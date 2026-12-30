// A question about words the rules here mask: each side can be taken, neither is asked again, and the other computer
// takes what was chosen.
import { afterAll, describe, expect, it } from "vitest";
import type { ProjectDataRow } from "../../../packages/core/src/index.js";
import { redactText } from "../../../packages/storage/src/secret-redaction.js";
import { importAnswered } from "./chosen.js";
import { read } from "./fuzz.js";
import { cleanup, DIAGRAM, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
const SECRET = `ghp_${"D".repeat(36)}`;
const MARK = redactText(SECRET).value;

/** A drawing as the product stores it, so that no import spells it otherwise. */
const stored = (label: string) => JSON.stringify({ ...(JSON.parse(DIAGRAM(label)) as object), groups: [], paths: [] });

/** Per table the row, the words of its text on a side, and what counts the Session where the text is a drawing of it. */
const PLACES = {
  sessions: { where: "title = 'Title 0'", column: "summary", words: (text: string) => text },
  evidence: { where: "1", column: "summary", words: (text: string) => text },
  knowledge: { where: "title = 'K 0'", column: "body", words: (text: string) => text },
  knowledge_pages: { where: "1", column: "question", words: (text: string) => text },
  session_diagrams: { where: "1", column: "source", words: (text: string) => stored(text) },
} as const;
type Table = keyof typeof PLACES;

function change(pc: Pc, table: Table, text: string): void {
  const { where, column, words } = PLACES[table];
  pc.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${where}`).run(words(text));
  // The product counts a drawing of a finalize on its Session (`holdDrawings`).
  if (table === "session_diagrams") {
    const { vv } = row(pc, "sessions", "title = 'Title 0'");
    const { author } = row(pc, "change_revisions");
    const counts = JSON.parse(String(vv)) as Record<string, number>;
    counts[author!] = (counts[author!] ?? 0) + 1;
    const next = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
    pc.db.prepare("UPDATE sessions SET vv = ? WHERE title = 'Title 0'").run(JSON.stringify(next));
  }
}

const cases = (Object.keys(PLACES) as Table[]).flatMap((table) =>
  (["local", "file"] as const).flatMap((side) =>
    (["file", "both"] as const).flatMap((masked) =>
      (["newer-wins", "merge"] as const).map((strategy) => ({ table, side, masked, strategy })),
    ),
  ),
);

describe("a question with words that are masked here", () => {
  it.each(cases)("$table, $side taken, secret in $masked, $strategy", ({ table, side, masked, strategy }) => {
    const a = first("A");
    const b = twin(a, "B");
    change(a, table, masked === "both" ? `here ${MARK}` : "here");
    change(b, table, "there UNMASKED");
    const sent = fileOf(b);
    const { column } = PLACES[table];
    // Only a computer with older rules stores such words, so they are put in its file.
    for (const each of sent.tables[table] as ProjectDataRow[])
      each[column] = String(each[column]).replace("UNMASKED", SECRET);

    const before = read(a);
    const answered = importAnswered(a, sent, strategy, () => side);
    const asked = table === "session_diagrams" ? "sessions" : table;
    expect(answered.rows.map((each) => each.table)).toEqual([asked]);
    expect(answered.rows[0]!.fields.length).toBeGreaterThan(0);
    expect(JSON.stringify(answered.rows)).not.toContain(SECRET);
    expect(answered.result.taken).toEqual({ file: 0, local: 0, undecided: 0, [side]: 1 });
    const now = String(row(a, table, PLACES[table].where)[column]);
    expect(now).toContain(side === "file" ? `there ${MARK}` : "here");
    if (side === "local") for (const [key, { says }] of read(a)) expect(says).toBe(before.get(key)!.says);

    const settled = JSON.stringify([...read(a)]);
    for (const again of ["newer-wins", "merge"] as const) {
      expect(importAnswered(a, sent, again, () => "undecided").rows).toEqual([]);
      expect(JSON.stringify([...read(a)])).toBe(settled);
    }
    const back = importAnswered(b, fileOf(a), "newer-wins", () => "undecided");
    expect(back.rows).toEqual([]);
    expect(String(row(b, table, PLACES[table].where)[column])).toBe(now);
    expect(importAnswered(a, fileOf(b), "newer-wins", () => "undecided").rows).toEqual([]);
  });
});
