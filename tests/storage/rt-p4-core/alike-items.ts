/**
 * An import can give an item another status without counting it, so two computers hold one count and two statuses. Plays
 * histories that begin near there and follows who knows which status somebody gave.
 */
import { standingOf } from "../../../packages/core/src/index.js";
import { importAnswered } from "./chosen.js";
import { random } from "./fuzz.js";
import { within } from "./model.js";
import { later } from "./seven.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

const VALVE = "Measure the valve.";
const STATUSES = ["completed", "not_needed", "pending"] as const;
/** Closed by the list it left, which writes both times alike and is nobody's conclusion. */
const byList = (item: Record<string, string | null>) =>
  item.status === "not_needed" && item.retired_at === item.updated_at;
const SIDES = ["file", "local", "undecided"] as const;
type Side = (typeof SIDES)[number];
type Strategy = "merge" | "newer-wins";

export function playAlike(seed: number, computers: number, steps: number, tally: Map<string, number>) {
  const r = random(seed);
  const a = first("A");
  // Somebody gave it a status all of them know, in half of the histories: a list closes only one that is pending.
  const known = r(2) ? ["first"] : [];
  if (known.length > 0)
    for (const status of ["completed", "pending"] as const) {
      a.store.updateOutstandingItemStatus(String(row(a, "outstanding_items", `text = '${VALVE}'`).id), status, "web");
      later();
    }
  const pcs = [a, ...["B", "C"].slice(0, computers - 1).map((name) => twin(a, name))];
  const session = String(row(a, "sessions", "title = 'Title 0'").id);
  const id = String(row(a, "outstanding_items", `text = '${VALVE}'`).id);
  const item = (pc: Pc) => row(pc, "outstanding_items", `id = '${id}'`);
  // Which statuses somebody gave, by an edit or an answer, each computer's row was made knowing.
  const knows = new Map(pcs.map((pc) => [pc, new Set<string>(known)]));
  const trail: string[] = [];
  const faults = new Map<string, string>();
  const say = (kind: string, text = "") => {
    if (!faults.has(kind)) faults.set(kind, `seed ${seed}: ${trail.join(" · ")} ⇒ ${text}`);
  };
  let made = 0;
  const list = (pc: Pc, nextSteps: string[]) =>
    void pc.store.updateSessionWorkSummary(
      {
        ...{
          sessionId: session,
          idempotencyKey: `s${pc.name}${(made += 1)}`,
          mode: "patch",
          workSummary: { nextSteps },
        },
      } as never,
      "web",
    );
  const edit = (pc: Pc, what: number) => {
    const was = item(pc).status;
    const name = [...STATUSES, "drop", "relist", "title", "add"][what]!;
    if (what < 3) pc.store.updateOutstandingItemStatus(id, STATUSES[what]!, "web");
    else if (name === "drop") list(pc, []);
    else if (name === "relist") list(pc, [VALVE]);
    else if (name === "add") list(pc, [VALVE, `More ${made}.`]);
    else pc.store.updateSessionTitle({ sessionId: session, title: `T${pc.name}${(made += 1)}` });
    later();
    trail.push(`${pc.name}.${name}`);
    // What leaves a list is closed by that list, which nobody said.
    if (item(pc).status !== was && name !== "drop") knows.get(pc)!.add(`${pc.name}${trail.length}`);
  };
  /** A file as it was sent, which can be taken again later. */
  const sent = (from: Pc) => ({
    from: from.name,
    item: item(from),
    bundle: fileOf(from),
    knew: new Set(knows.get(from)),
  });
  const kept: Array<ReturnType<typeof sent>> = [];
  const take = (to: Pc, source: ReturnType<typeof sent>, strategy: Strategy, sides: () => Side) => {
    const [here, file] = [item(to), source.item];
    const [mine, theirs] = [knows.get(to)!, source.knew];
    const alike = standingOf(file.vv!, here.vv!) === "same" && file.status !== here.status;
    const { rows, sides: given, result, unheeded } = importAnswered(to, source.bundle, strategy, sides, r(3) === 0);
    later();
    const now = item(to);
    const itsOwn = given.get(`outstanding_items ${id}`);
    const its = given.get(`sessions ${session}`);
    trail.push(
      `${source.from}${kept.includes(source) ? `[${kept.indexOf(source)}]` : ""}→${to.name}(${strategy}${itsOwn ? ` item=${itsOwn}` : ""}${its ? ` session=${its}` : ""})${alike ? "*" : ""}`,
    );
    const about = `${here.status}${here.retired_at ? "/left" : ""} ${here.vv} ← ${file.status}${file.retired_at ? "/left" : ""} ${file.vv} = ${now.status}${now.retired_at ? "/left" : ""} ${now.vv}`;
    if (alike) {
      const cell = `${strategy} item=${itsOwn ?? "-"} session=${its ?? "-"} ${now.status === here.status ? "stays" : "changes"}, given here ${mine.size > 0}, there ${theirs.size > 0}, one knows more ${!within(mine, theirs) || !within(theirs, mine)}`;
      tally.set(cell, (tally.get(cell) ?? 0) + 1);
    }
    const told =
      rows.some((each) => each.id === id || each.id === session) ||
      result.conflictDetails.some((each) => each.id === id || each.id === session);
    for (const each of unheeded.filter((text) => text.startsWith("outstanding_items")))
      say("沒照選", `${each} ${about}`);
    if (itsOwn === "file" || itsOwn === "local") {
      const side = itsOwn === "file" ? file : here;
      if (now.status !== side.status) say(`選${itsOwn}卻不是`, about);
      knows.set(to, new Set([...mine, ...theirs, `${to.name}!${trail.length}`]));
      return { asked: true, told };
    }
    if (itsOwn === "undecided" && now.status !== here.status) say("沒選卻改了", about);
    const counted = (copy: Record<string, string | null>) => ["same", "older"].includes(standingOf(file.vv!, copy.vv!));
    if (byList(now) && !byList(file) && counted(now) && !counted(here)) say("沒收人給的狀態卻計了次", about);
    if (!itsOwn && now.status !== here.status && !byList(here) && !within(mine, theirs))
      say(its ? `隨工作（${its}）蓋掉有人給的狀態` : "不問就蓋掉有人給的狀態", about);
    if (!itsOwn && now.status !== file.status && !byList(file) && !within(theirs, mine) && !told)
      say("不說就沒收", about);
    // A row its list closed holds nothing of what somebody said by closing it.
    if (!itsOwn && now.status === file.status && byList(now) === byList(file))
      knows.set(to, new Set([...mine, ...theirs]));
    return { asked: itsOwn !== undefined || its !== undefined, told };
  };
  const importing = (): void => {
    const to = r(computers);
    const from = (to + 1 + r(computers - 1)) % computers;
    const side = SIDES[r(3)]!;
    const old = r(3) === 0 ? kept[r(kept.length || 1)] : undefined;
    take(pcs[to]!, old ?? sent(pcs[from]!), r(3) ? "newer-wins" : "merge", () => side);
  };
  // Near the state that is looked for: a list closes the item, its file is kept or taken, and a list that has the item
  // is taken there, which opens it again and counts nothing.
  if (r(5)) {
    const one = r(computers);
    const [closes, opens] = [pcs[one]!, pcs[(one + 1) % computers]!];
    const third = pcs[(one + 2) % computers]!;
    if (r(3) === 0) edit(opens, r(3));
    edit(closes, 3);
    kept.push(sent(closes));
    if (third !== closes) take(third, kept[0]!, "newer-wins", () => "file");
    edit(opens, 5 + r(2));
    if (r(4) === 0) edit(opens, r(3));
    take(closes, sent(opens), r(3) ? "newer-wins" : "merge", () => "file");
  }
  for (let step = 0; step < steps; step += 1) {
    if (r(6) === 0) kept.push(sent(pcs[r(computers)]!));
    if (r(2)) edit(pcs[r(computers)]!, r(7));
    else importing();
  }
  const reached = trail.length;
  // Everybody takes everybody's file and leaves the questions: what still differs then has to be a question.
  let last: Array<{ asked: boolean; told: boolean; to: Pc; from: Pc }> = [];
  for (let round = 0; round < 2; round += 1) {
    last = pcs.flatMap((to) =>
      pcs
        .filter((from) => from !== to)
        .map((from) => ({ ...take(to, sent(from), "newer-wins", () => "undecided"), to, from })),
    );
  }
  for (const { told, to, from } of last) {
    if (item(to).status === item(from).status || told) continue;
    const back = last.find((each) => each.to === from && each.from === to)!;
    const given = knows.get(to)!.size + knows.get(from)!.size > 0;
    const how = `${given ? "有人給過狀態" : "只有清單關的"}，${back.told ? "只有一邊說" : "兩邊都不說"}`;
    say(`最後仍不同（${how}）`, `${to.name} ${JSON.stringify(item(to))} ${from.name} ${JSON.stringify(item(from))}`);
  }
  trail.length = reached;
  for (const pc of pcs) pc.store.close();
  return faults;
}
export { cleanup };
