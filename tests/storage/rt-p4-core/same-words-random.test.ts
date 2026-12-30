// Few words, many lists: two and three computers list, judge and close the same sentences under rows of their own, and
// import new files and old ones. What somebody said of a sentence is not gone unasked, an answer takes the whole side
// that was chosen, the same file again writes nothing, and all end with one list.
import { afterAll, expect, it, vi } from "vitest";
import { importAnswered } from "./chosen.js";
import { listing } from "./ids.js";
import { mulberry32 } from "../../helpers/graph-world.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup);
const SEEDS = Number(process.env.RT_SEEDS ?? 12);
const FROM = Number(process.env.RT_FROM ?? 1);
const WORDS = ["Use steel.", "Oil it.", "Call them."];
const MAKERS = ["agent_autonomous", "user_requested"] as const;
type Side = "file" | "local";
/** Only what an Agent decided waits for a review, so the others are read alike whether stored as waiting or confirmed. */
const REVIEW = `iif(reviewed_by IS NULL AND (review_status = 'pending' OR origin <> 'agent_autonomous'), 'none', review_status)`;
interface Said {
  state: string;
  maker: string;
}
/** What a Session lists of each sentence, by its kind and words. */
function said(pc: Pc): Map<string, Said> {
  const all = (sql: string) => pc.db.prepare(sql).all() as Array<Record<string, string | null>>;
  const session = String(row(pc, "sessions", "title GLOB 'Title*'").id);
  return new Map([
    ...all(
      `SELECT text, origin, ${REVIEW} AS review FROM session_decisions WHERE retired_at IS NULL AND session_id = '${session}'`,
    ).map((each): [string, Said] => [
      `decision ${each.text}`,
      { state: String(each.review), maker: String(each.origin) },
    ]),
    ...all(
      `SELECT text, status FROM outstanding_items WHERE retired_at IS NULL AND source_session_id = '${session}'`,
    ).map((each): [string, Said] => [`item ${each.text}`, { state: String(each.status), maker: "" }]),
  ]);
}
const lists = (pc: Pc) =>
  ["outstanding_items", "session_decisions"].map((table) =>
    pc.db
      .prepare(
        `SELECT id, position, text, ${table === "outstanding_items" ? "status" : `origin, reviewed_by, ${REVIEW} AS review`}
                  FROM ${table} WHERE retired_at IS NULL ORDER BY id`,
      )
      .all(),
  );
/** Marking the project tracked, which `importAnswered` does each time, is a write of its own. */
const whole = (pc: Pc) => JSON.stringify({ ...fileOf(pc).tables, projects: [] });

interface Player {
  pc: Pc;
  /** What was said of each sentence, as far as this computer has been told. */
  knows: Map<string, Set<number>>;
}
interface Sent {
  file: ReturnType<typeof fileOf>;
  says: Map<string, Said>;
  knows: Map<string, Set<number>>;
}
const copied = (knows: Player["knows"]) => new Map([...knows].map(([key, events]) => [key, new Set(events)]));
const within = (one: Set<number> = new Set(), other: Set<number> = new Set()) => [...one].every((e) => other.has(e));

function play(seed: number, computers: number): string[] {
  const random = mulberry32(seed);
  const r = (n: number) => Math.floor(random() * n);
  const faults: string[] = [];
  const trail: string[] = [];
  let event = 0;
  const a = first("A");
  const players: Player[] = [a, ...["B", "C"].slice(0, computers - 1).map((name) => twin(a, name))].map((pc) => ({
    pc,
    knows: new Map(),
  }));
  const fault = (text: string) => faults.push(`seed ${seed}/${computers}: ${trail.join(" · ")} ⇒ ${text}`);
  const send = ({ pc, knows }: Player): Sent => ({ file: fileOf(pc), says: said(pc), knows: copied(knows) });

  const list = ({ pc }: Player, step: number) => {
    const some = () => WORDS.filter(() => r(3) > 0);
    const [decisions, nextSteps] = [some().map((text) => ({ text, origin: MAKERS[r(2)]! })), some()];
    const lower = r(2) ? "A" : "none";
    const result = listing(lower, () =>
      pc.store.updateSessionWorkSummary({
        sessionId: String(row(pc, "sessions", "title GLOB 'Title*'").id),
        idempotencyKey: `s${step}`,
        mode: "patch",
        workSummary: { decisions, nextSteps },
      } as never),
    );
    if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
    trail.push(
      `${pc.name} lists${lower === "A" ? "(low)" : ""} ${decisions.map((d) => d.text[0] + d.origin[0]!).join("")}/${nextSteps.map((t) => t[0]).join("")}`,
    );
  };
  const judge = ({ pc, knows }: Player) => {
    const before = said(pc);
    const item = r(2) === 0;
    const text = WORDS[r(3)]!;
    const key = `${item ? "item" : "decision"} ${text}`;
    if (!before.has(key)) return;
    if (item) {
      const id = String(row(pc, "outstanding_items", `text = '${text}' AND retired_at IS NULL`).id);
      pc.store.updateOutstandingItemStatus(id, (["completed", "not_needed", "pending"] as const)[r(3)]!);
    } else {
      const id = String(row(pc, "session_decisions", `text = '${text}' AND retired_at IS NULL`).id);
      const reviewStatus = (["confirmed", "rejected"] as const)[r(2)]!;
      pc.store.reviewSessionDecision({ decisionId: id, projectRoot: pc.root, reviewStatus } as never);
    }
    const now = said(pc).get(key)!.state;
    if (now === before.get(key)!.state) return;
    knows.set(key, new Set([...(knows.get(key) ?? []), (event += 1)]));
    trail.push(`${pc.name} ${key}=${now}`);
  };
  const take = (to: Player, sent: Sent, name: string, side: Side) => {
    const before = said(to.pc);
    const { rows, result } = importAnswered(to.pc, sent.file, "newer-wins", () => side);
    const after = said(to.pc);
    const asked = rows.map(({ table }) => table);
    trail.push(`${name}→${to.pc.name}${asked.length ? `[${asked.join()}=${side}]` : ""}`);
    const session = asked.includes("sessions");
    for (const key of new Set([...before.keys(), ...sent.says.keys(), ...after.keys()])) {
      const [was, theirs, now] = [before.get(key), sent.says.get(key), after.get(key)];
      const [mine, others] = [to.knows.get(key), sent.knows.get(key)];
      const about = `${key}: here ${JSON.stringify(was)} file ${JSON.stringify(theirs)} now ${JSON.stringify(now)}`;
      if (was && theirs && now && result.conflictDetails.length === 0) {
        const table = key.startsWith("item") ? "outstanding_items" : "session_decisions";
        if (now.state !== was.state && now.state !== theirs.state) fault(`said by neither ${about}`);
        else if (!session && !asked.includes(table) && was.state !== theirs.state) {
          // A decision nobody reviewed says nothing, so a review of its own row takes its place.
          if (now.state !== was.state && was.state !== "none" && !within(mine, others)) fault(`lost here ${about}`);
          if (now.state !== theirs.state && !within(others, mine) && computers === 2) fault(`not told ${about}`);
        }
        const chosen = side === "file" ? theirs : was;
        if (session && !asked.includes(table) && now.state !== chosen.state && was.state !== theirs.state) {
          const knownSide = side === "file" ? within(others, mine) : within(mine, others);
          if (!knownSide) fault(`not the side chosen ${about}`);
        }
        if (session && now.maker !== chosen.maker) fault(`maker of the other side ${about}`);
      }
      const union = new Set([...(mine ?? []), ...(others ?? [])]);
      if (asked.length > 0 && was && theirs && was.state !== theirs.state) union.add((event += 1));
      to.knows.set(key, union);
    }
    const held = whole(to.pc);
    const again = importAnswered(to.pc, sent.file, "newer-wins", () => (side === "file" ? "local" : "file"));
    // An item both hold apart is told by its Session while that is asked, and by itself from then on.
    const left = again.rows.filter(({ table }) => !(session && table === "outstanding_items"));
    if (left.length > 0) fault(`asked again ${left.map(({ table }) => table).join()}`);
    // Which of two rows of the words is listed may still move once (`same-words-rows.test.ts`), what they say may not.
    const known = !process.env.RT_STRICT && JSON.stringify([...said(to.pc)]) === JSON.stringify([...after]);
    if (again.rows.length === 0 && whole(to.pc) !== held && !known) fault("written again");
  };

  const files: Array<[string, Sent]> = [];
  for (const player of players) list(player, 0);
  for (let step = 1; step <= 14 && faults.length === 0; step += 1) {
    const player = players[r(computers)]!;
    const what = r(10);
    if (what < 2) list(player, step);
    else if (what < 6) judge(player);
    else if (what === 6) {
      files.push([`old ${player.pc.name}${files.length}`, send(player)]);
      trail.push(`keep ${files.at(-1)![0]}`);
    } else {
      const from = players[r(computers)]!;
      const old = files.length > 0 && r(3) === 0 ? files[r(files.length)]! : undefined;
      if (old || from !== player)
        take(player, old?.[1] ?? send(from), old?.[0] ?? from.pc.name, r(2) ? "file" : "local");
    }
  }
  for (let round = 0; round < 3 && faults.length === 0; round += 1)
    for (const to of players) for (const from of players) if (to !== from) take(to, send(from), from.pc.name, "file");
  if (faults.length === 0)
    for (const { pc } of players.slice(1))
      if (JSON.stringify(lists(pc)) !== JSON.stringify(lists(a)))
        fault(`not one list ${JSON.stringify(lists(a))} ${pc.name} ${JSON.stringify(lists(pc))}`);
  for (const { pc } of players) pc.store.close();
  return faults;
}

it.each([2, 3])(
  "keeps what was said of a sentence on %i computers",
  (computers) => {
    const faults = Array.from({ length: SEEDS }, (_, k) => play(FROM + k, computers)[0]).filter((each) => each);
    expect(faults.sort((one, other) => one!.length - other!.length).slice(0, 4)).toEqual([]);
  },
  3_000_000,
);
