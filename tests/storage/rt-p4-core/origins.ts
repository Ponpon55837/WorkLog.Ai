/** Who made each decision of a Session: every order of a few edits and imports, each edit followed by who knows it. */
import { readReviewStatus } from "../../../packages/storage/src/session-decision-service.js";
import { bring, fileOf, row, type Pc } from "./world.js";
import { union, within } from "./model.js";

const DECISIONS = ["Keep it dry.", "Keep it cold."];
const OTHER = { agent_autonomous: "user_requested", user_requested: "agent_autonomous" } as Record<string, string>;
const session = (pc: Pc) => row(pc, "sessions", "title <> 'Other'");
const decision = (pc: Pc, d: number) => row(pc, "session_decisions", `text = '${DECISIONS[d]}'`);

/** `T` a title, `O0` `O1` who made a decision, `J0` a verdict on it, each on one computer; `AB` B takes A's file. */
export const EDITS = ["T", "O0", "O1", "J0"];
function edit(pc: Pc, what: string, step: number): void {
  if (what === "T") {
    pc.store.updateSessionTitle({ sessionId: String(session(pc).id), title: `Title ${step}` });
  } else if (what === "J0") {
    pc.store.reviewSessionDecision({
      decisionId: String(decision(pc, 0).id),
      projectRoot: pc.root,
      reviewStatus: decision(pc, 0).review_status === "rejected" ? "confirmed" : "rejected",
    } as never);
  } else {
    pc.store.updateSessionWorkSummary(
      {
        sessionId: String(session(pc).id),
        idempotencyKey: `w${pc.name}${step}`,
        mode: "replace",
        workSummary: {
          outcomes: ["The valve holds."],
          scope: ["src"],
          decisions: DECISIONS.map((text, d) => ({
            text,
            origin: what === `O${d}` ? OTHER[decision(pc, d).origin!]! : decision(pc, d).origin!,
          })),
          verification: ["Checked."],
          nextSteps: [],
        },
      } as never,
      "web",
    );
  }
}

const PLACES = ["title", "origin 0", "origin 1", "verdict 0"];
const says = (pc: Pc) => [
  session(pc).title,
  ...[0, 1].map((d) => decision(pc, d).origin),
  // As it is read: `pending` and `confirmed` are one state where the maker asks for no review.
  readReviewStatus(decision(pc, 0).review_status as never, decision(pc, 0).origin as never),
];
const placeOf = (what: string) => ["T", "O0", "O1", "J0"].indexOf(what);

export interface Lapse {
  kind: string;
  text: string;
}
/** Plays `moves` ("A:O0", "A>B") and then lets the computers take each other's files, by turns, until `rounds` are over. */
export function playOrigins(pcs: Record<string, Pc>, moves: readonly string[], rounds = 3): Lapse[] {
  const names = Object.keys(pcs);
  const knows = new Map(names.map((name) => [name, PLACES.map(() => new Set<string>())]));
  const out: Lapse[] = [];
  const trail: string[] = [];
  const all = new Set<string>();
  // Whether each edit of the Session was made knowing all of the ones before it.
  let ordered = true;
  const say = (kind: string, text: string) => out.push({ kind, text: `${trail.join(" · ")} ⇒ ${text}` });
  const take = (from: string, to: string) => {
    trail.push(`${from}→${to}`);
    const [was, theirs, mine, others] = [says(pcs[to]!), says(pcs[from]!), knows.get(to)!, knows.get(from)!];
    const result = bring(pcs[to]!, fileOf(pcs[from]!));
    const now = says(pcs[to]!);
    const listed = result.conflictDetails.map(({ table, category }) => `${table}:${category}`);
    PLACES.forEach((place, p) => {
      if (now[p] !== was[p] && !within(mine[p]!, others[p]!))
        say("overwritten", `${to} ${place}: ${was[p]} → ${now[p]}`);
      if (now[p] !== theirs[p] && !within(others[p]!, mine[p]!) && listed.length === 0)
        say("dropped", `${to} ${place}: ${theirs[p]} not taken, nothing listed`);
      if (now[p] === theirs[p]) mine[p] = union(mine[p]!, others[p]!) as Set<string>;
    });
    if (ordered && listed.some((one) => one.startsWith("sessions:"))) say("asked", `${to}: ${listed.join()}`);
    return listed;
  };
  moves.forEach((move, step) => {
    const [from, what] = [move[0]!, move.slice(2)];
    if (move[1] === ">") return void take(from, what);
    trail.push(move);
    const known = knows.get(from)!;
    if (what !== "J0") {
      const seen = new Set(known.slice(0, 3).flatMap((set) => [...set]));
      ordered &&= [...all].every((one) => seen.has(one));
      all.add(String(step));
    }
    edit(pcs[from]!, what, step + 1);
    known[placeOf(what)] = new Set([...known[placeOf(what)]!, String(step)]);
  });
  const turn = () => names.flatMap((from, i) => take(from, names[(i + 1) % names.length]!));
  for (let round = 0; round < rounds; round += 1) turn();
  const counts = () =>
    names.map((name) => [session(pcs[name]!).vv, decision(pcs[name]!, 0).vv, decision(pcs[name]!, 1).vv]);
  const before = counts();
  const open = turn();
  if (JSON.stringify(counts()) !== JSON.stringify(before))
    say(
      "restless",
      `${JSON.stringify(before)} → ${JSON.stringify(counts())}${open.length > 0 ? ` (${open.join()})` : ""}`,
    );
  return out;
}
