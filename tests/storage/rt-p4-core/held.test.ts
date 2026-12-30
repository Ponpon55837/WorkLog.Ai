// Red team of a1e52ae2: what an alike copy says beside its content is counted only where the row that stays says it too.
import { afterAll, describe, expect, it } from "vitest";
import { standingOf } from "../../../packages/core/src/index.js";
import { importAnswered } from "./chosen.js";
import { bring, cleanup, fileOf, finalize, first, row, twin, type Pc } from "./world.js";

const STRATEGIES = ["merge", "newer-wins"] as const;
const READINGS = [false, true];
const cells = STRATEGIES.flatMap((strategy) => READINGS.map((streamed) => ({ strategy, streamed })));

function link(pc: Pc) {
  const { walk_seq: _place, ...link } = row(pc, "session_links");
  return link;
}
const idOf = (pc: Pc, key: string) => String(row(pc, "sessions", `idempotency_key = '${key}' OR title = '${key}'`).id);

function person(pc: Pc, linked: boolean): void {
  const ends = { sessionId: idOf(pc, "Next"), relatedSessionId: idOf(pc, "Other") };
  const result = pc.store.linkSessions({ ...ends, relation: "continues", linked }, "web");
  expect(result.outcome).toBe("session_link_updated");
}

/** An automatic link both hold; one computer's finalize says more of it, and a person decides it on the other. */
function pair(linked: boolean) {
  const a = first();
  const verification = { status: "in_progress" };
  const work = (named: Record<string, unknown>) => ({
    ...{ idempotencyKey: "next", title: "Next", diagrams: [], verification },
    ...named,
  });
  finalize(a, work({ relatedSessionIds: [idOf(a, "Other")] }));
  const b = twin(a, "B");
  expect(link(b)).toEqual(link(a));
  person(a, linked);
  finalize(b, {
    ...work({ parentSessionId: idOf(b, "Other") }),
    idempotencyKey: String(row(b, "sessions", "title = 'Next'").idempotency_key),
  });
  const [decided, automatic] = [link(a), link(b)];
  expect(standingOf(decided.vv!, automatic.vv!)).toBe("diverged");
  expect([decided.changed_at === null, automatic.changed_at]).toEqual([false, null]);
  return { a, b, decided, automatic };
}

const unasked = () => {
  throw new Error("Nothing is asked here.");
};
const linksAsked = ({ rows }: ReturnType<typeof importAnswered>) =>
  rows.filter(({ table }) => table === "session_links");
const take = (to: Pc, from: Pc, { strategy, streamed }: (typeof cells)[number]) => {
  const result = importAnswered(
    to,
    fileOf(from),
    strategy,
    ({ table }) => (table === "session_links" ? unasked() : "local"),
    streamed,
  );
  expect(linksAsked(result)).toEqual([]);
};

describe.each([
  ["linked as the finalize did", true],
  ["removed", false],
] as const)("a link a person %s", (_label, linked) => {
  it.each(cells)("stays and counts the automatic copy ($strategy, streamed $streamed)", (cell) => {
    const { a, b, decided, automatic } = pair(linked);
    take(a, b, cell);
    const { vv } = link(a);
    expect(link(a)).toEqual({ ...decided, vv });
    expect(["same", "newer"]).toContain(standingOf(vv!, automatic.vv!));
    take(a, b, cell);
    expect(link(a).vv).toBe(vv);
    take(b, a, { ...cell, strategy: "newer-wins" });
    expect(link(b)).toEqual(link(a));
    // What the person decides next follows from it, and is no question.
    person(b, !linked);
    take(a, b, { ...cell, strategy: "newer-wins" });
    expect(link(a)).toEqual(link(b));
  });

  it.each(cells)("is counted by the automatic copy only once it is taken ($strategy, streamed $streamed)", (cell) => {
    const { a, b, decided, automatic } = pair(linked);
    const old = fileOf(b);
    take(b, a, cell);
    if (cell.strategy === "merge") expect(link(b)).toEqual(automatic);
    take(b, a, { ...cell, strategy: "newer-wins" });
    expect(link(b)).toEqual({ ...decided, vv: link(b).vv });
    for (const side of [decided, automatic]) expect(["same", "newer"]).toContain(standingOf(link(b).vv!, side.vv!));
    // The file from before the decision turns nothing back.
    const now = link(b);
    bring(b, old);
    expect(link(b)).toEqual(now);
  });
});

afterAll(cleanup);
