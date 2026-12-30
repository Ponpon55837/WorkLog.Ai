// Every difference a question shows is decided by its answer: whichever side is chosen, nothing of the row is left as
// the other side had it, whatever field each side changed, and the other computer takes the same without a question.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { cleanup, DIAGRAM, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
const SESSION = "title LIKE 'Title%'";
const sessionId = (pc: Pc) => String(row(pc, "sessions", SESSION).id);
const set = (assignment: string, table = "sessions", where = SESSION) => {
  return (pc: Pc) => void pc.db.exec(`UPDATE ${table} SET ${assignment} WHERE ${where}`);
};
let sent = 0;
const summary = (part: Record<string, unknown>) => (pc: Pc) => {
  const result = pc.store.updateSessionWorkSummary(
    {
      sessionId: sessionId(pc),
      idempotencyKey: `shown-${(sent += 1)}`,
      mode: "patch",
      workSummary: part,
    } as never,
    "web",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
};
const voidDrawing = (pc: Pc) =>
  void pc.store.setDiagramVoid({ diagramId: String(row(pc, "session_diagrams").id), voided: true, reason: "Wrong." });
/** The product counts a drawing of a finalize on its Session (`holdDrawings`), which a write of its own does not. */
const drawing = (assignment: string) => (pc: Pc) => {
  pc.db.exec(`UPDATE session_diagrams SET ${assignment}`);
  const { vv } = row(pc, "sessions", SESSION);
  const { author } = row(pc, "change_revisions");
  const counts = JSON.parse(String(vv)) as Record<string, number>;
  counts[author!] = (counts[author!] ?? 0) + 1;
  const sorted = Object.fromEntries(Object.entries(counts).sort(([left], [right]) => (left < right ? -1 : 1)));
  pc.db.prepare(`UPDATE sessions SET vv = ? WHERE ${SESSION}`).run(JSON.stringify(sorted));
};
const drawn = JSON.stringify({ ...(JSON.parse(DIAGRAM("Other")) as object), groups: [], paths: [] });

/** What a computer can change of a Session, one per field a question can show. */
const EDITS: Record<string, (pc: Pc) => void> = {
  title: (pc) => void pc.store.updateSessionTitle({ sessionId: sessionId(pc), title: "Title 1" }),
  summary: set("summary = 'Another.'"),
  outcomes: summary({ outcomes: ["Another."] }),
  "decision words": summary({ decisions: [{ text: "Use steel.", origin: "agent_autonomous" }] }),
  "open items": summary({ nextSteps: ["Oil it."] }),
  "verification, stored": set(`verification_json = '{"status":"failed","summary":"Leaks.","gaps":["One."]}'`),
  "verification, said": summary({ verification: ["Again."] }),
  scope: summary({ scope: ["lib"] }),
  branch: set("git_branch = 'side'"),
  commit: set("commit_sha = 'abcdef1'"),
  "changed files": set(`changed_files_json = '["src/other.ts"]'`),
  started: set("started_at = '2026-01-01T00:00:00.000Z'"),
  completed: set("completed_at = '2026-01-02T00:00:00.000Z'"),
  void: (pc) => void pc.store.setSessionVoid({ sessionId: sessionId(pc), voided: true, reason: "Wrong." }),
  agent: set("agent_client = 'another'"),
  "drawing void": voidDrawing,
  "drawing title": drawing("title = 'Another'"),
  "drawing source": drawing(`source = '${drawn}'`),
};
const NAMES = Object.keys(EDITS);

/** What stands in rows of its own is played against each other too; a column only against another field. */
const APART = ["decision words", "open items", "drawing void", "drawing source"];
const meets = (here: string, there: string) =>
  here !== there && (here === "title" || there === "title" || (APART.includes(here) && APART.includes(there)));
const cases = NAMES.flatMap((here) =>
  NAMES.filter((there) => meets(here, there)).flatMap((there) =>
    (["file", "local"] as const).map((side) => ({ here, there, side })),
  ),
);

describe("a question about a Session", () => {
  it.each(cases)("changed $here here and $there in the file: $side", ({ here, there, side }) => {
    for (const strategy of ["newer-wins", "merge"] as const) {
      const a = first("A");
      const b = twin(a, "B");
      EDITS[here]!(a);
      EDITS[there]!(b);
      const { rows, unheeded, result } = importAnswered(a, fileOf(b), strategy, () => side);
      expect(rows.map(({ table }) => table)).toEqual(["sessions"]);
      expect(unheeded).toEqual([]);
      expect(result.taken).toMatchObject({ [side]: 1, undecided: 0 });
      const back = importAnswered(b, fileOf(a), "newer-wins", () => "undecided");
      expect(back.rows).toEqual([]);
      const again = importAnswered(a, fileOf(b), "newer-wins", () => "undecided");
      expect(again.rows).toEqual([]);
      for (const pc of [a, b]) pc.store.close();
    }
  });
});
