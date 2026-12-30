import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readProjectDataImportBytes } from "../../packages/storage/src/index.js";
import { readKnowledgeRevision } from "../../packages/storage/src/agent-decision-order.js";
import { closeMachines, Machine, startClock, tick } from "../helpers/feedback-machine.js";

/**
 * Seeded histories of two computers that report, correct, confirm, void, delete and import from each other. The truth
 * below is plain objects that hear of each event, and shares no code with the product. The first steps of a history
 * happen before the upgrade, when no report said which contradictions it saw (`old`).
 */
type Kind = "applied" | "contradicted";
interface Known {
  sessions: Map<string, { at: string; voided: boolean; changed: number }>;
  deleted: Set<string>;
  reports: Map<string, { session: string; kind: Kind; withdrawn: boolean; old: boolean }>;
  persons: Map<string, { seen: Set<string>; old: boolean }>;
}

const SEGMENTS = Number(process.env.FEEDBACK_SEGMENTS ?? 48);
const PER_PAIR = 8;
const STEPS = 14;
const STEPS_BEFORE_UPGRADE = 5;

const empty = (): Known => ({ sessions: new Map(), deleted: new Set(), reports: new Map(), persons: new Map() });
const valid = (known: Known, session: string) => known.sessions.get(session)?.voided === false;
const keyOf = (session: string, kind: Kind) => `${session}|${kind}`;
const other = (kind: Kind): Kind => (kind === "applied" ? "contradicted" : "applied");

function live(known: Known) {
  return [...known.reports.values()].filter((report) => !report.withdrawn && valid(known, report.session));
}

function counted(known: Known) {
  return live(known).filter((report) => {
    const opposite = known.reports.get(keyOf(report.session, other(report.kind)));
    return !opposite || opposite.withdrawn;
  });
}

function truth(known: Known) {
  const facts = (reports: Array<{ session: string; kind: Kind }>, kind: Kind) =>
    reports
      .filter((report) => report.kind === kind)
      .map(({ session }) => ({ at: known.sessions.get(session)!.at, session: session as string | undefined }));
  const uses = facts(counted(known), "applied");
  const persons = [...known.persons.keys()].map((at) => ({ at, session: undefined }));
  const old = [
    ...facts(
      counted(known).filter((report) => report.old),
      "applied",
    ),
    ...persons.filter(({ at }) => known.persons.get(at)!.old),
  ];
  const standing = facts(live(known), "contradicted").filter(
    (against) =>
      ![...known.persons.values()].some((person) => !person.old && person.seen.has(against.session!)) &&
      !old.some(({ at }) => at >= against.at),
  );
  const confirmations = [...uses, ...persons];
  // At one time: the doubt of the least Session id; the confirmation of a person, then of the greatest Session id.
  const latest = <T extends { at: string }>(list: T[]) => {
    const time = list
      .map(({ at }) => at)
      .sort()
      .at(-1);
    return list.filter(({ at }) => at === time);
  };
  const doubt = latest(standing).sort((a, b) => (a.session! < b.session! ? -1 : 1))[0];
  const confirmed = latest(confirmations).sort((a, b) =>
    !a.session ? -1 : !b.session ? 1 : a.session > b.session ? -1 : 1,
  )[0];
  const contradicted = counted(known).filter((report) => report.kind === "contradicted").length;
  return {
    inDoubt: standing.length > 0,
    review: doubt && {
      reason: "contradicted",
      sessionId: doubt.session,
      at: doubt.at,
      ...(standing.length > 1 ? { sessionIds: standing.map(({ session }) => session).sort() } : {}),
    },
    lastConfirmedAt: confirmed?.at,
    lastConfirmedSessionId: confirmed?.session,
    confirmed: confirmations.length,
    contradicted,
  };
}

function answers(machine: Machine, rule: string) {
  const record = machine.current(rule);
  return {
    inDoubt: record.review !== undefined,
    review: record.review,
    lastConfirmedAt: record.lastConfirmedAt,
    lastConfirmedSessionId: record.lastConfirmedSessionId,
    confirmed: record.evidence?.confirmed ?? 0,
    contradicted: record.evidence?.contradicted ?? 0,
  };
}

function joinKnown(into: Known, from: Known): void {
  for (const [id, session] of from.sessions) {
    if (into.deleted.has(id)) continue;
    const mine = into.sessions.get(id);
    if (!mine || session.changed > mine.changed) into.sessions.set(id, { ...session });
  }
  for (const [key, report] of from.reports) {
    if (into.deleted.has(report.session)) continue;
    const mine = into.reports.get(key);
    into.reports.set(key, {
      ...report,
      withdrawn: report.withdrawn || Boolean(mine?.withdrawn),
      old: report.old && (mine?.old ?? true),
    });
  }
  for (const [at, person] of from.persons) {
    const mine = into.persons.get(at);
    const seen = new Set([...(mine?.seen ?? []), ...person.seen]);
    for (const id of into.deleted) seen.delete(id);
    into.persons.set(at, { seen, old: person.old && (mine?.old ?? true) });
  }
}

/** A linear congruential generator: the same seed gives the same history. */
function random(seed: number) {
  let state = seed * 2654435761 + 1;
  return (bound: number) => {
    state = (state * 48271) % 2147483647;
    return state % bound;
  };
}

let changes = 0;

function segment(machines: Machine[], rule: string, seed: number, seen: Record<string, number>): void {
  const roll = random(seed);
  const known = [empty(), empty()];
  const trail: string[] = [];
  const pick = <T>(list: T[]): T | undefined => (list.length ? list[roll(list.length)] : undefined);
  for (let step = 0; step < STEPS; step += 1) {
    const at = roll(2);
    const old = step < STEPS_BEFORE_UPGRADE;
    const machine = machines[at]!;
    const mine = known[at]!;
    const action = roll(12);
    // The answers a decision's revision names: the doubt and the latest confirmation, each with its Session.
    const named = () => JSON.stringify({ ...answers(machine, rule), confirmed: 0, contradicted: 0 });
    const before = named();
    const revision = readKnowledgeRevision(machine.db, rule);
    if (action <= 2) {
      const kind: Kind = roll(2) ? "applied" : "contradicted";
      // Now and then a Session that completed before an earlier one, or at the time of one.
      const completed = roll(3)
        ? undefined
        : new Date(Date.now() - (1 + roll(5)) * (roll(2) ? 60_000 : 150_000)).toISOString();
      const session = machine.say(rule, kind, { at: completed });
      const stored = machine.db.prepare("SELECT completed_at AS at FROM sessions WHERE id = ?").get(session) as {
        at: string;
      };
      mine.sessions.set(session, { at: stored.at, voided: false, changed: (changes += 1) });
      mine.reports.set(keyOf(session, kind), { session, kind, withdrawn: false, old });
      trail.push(`${at}:say ${kind}`);
    } else if (action === 3) {
      const session = pick([...mine.sessions.keys()]);
      if (!session) continue;
      const kind: Kind = roll(2) ? "applied" : "contradicted";
      machine.report(session, rule, kind);
      const same = mine.reports.get(keyOf(session, kind));
      if (same?.withdrawn) seen.used! += 1;
      else {
        const opposite = mine.reports.get(keyOf(session, other(kind)));
        if (opposite && !opposite.withdrawn) {
          opposite.withdrawn = true;
          seen.corrected! += 1;
        }
        if (!same) mine.reports.set(keyOf(session, kind), { session, kind, withdrawn: false, old });
      }
      trail.push(`${at}:report ${kind}`);
    } else if (action === 4) {
      const said = live(mine)
        .filter((report) => report.kind === "contradicted")
        .map((report) => report.session);
      machine.confirm(rule);
      const now = new Date(Date.now()).toISOString();
      mine.persons.set(now, { seen: new Set(said), old });
      trail.push(`${at}:confirm`);
      // Now and then the other computer confirms in the same millisecond, so two of them share a name.
      if (roll(3) === 0 && !known[1 - at]!.persons.has(now)) {
        const theirs = live(known[1 - at]!)
          .filter((report) => report.kind === "contradicted")
          .map((report) => report.session);
        machines[1 - at]!.confirm(rule, { sameInstant: true });
        known[1 - at]!.persons.set(now, { seen: new Set(theirs), old });
        trail.push(`${1 - at}:confirm at the same time`);
      }
    } else if (action === 5 || action === 6) {
      const session = pick([...mine.sessions.keys()]);
      if (!session) continue;
      const state = mine.sessions.get(session)!;
      machine.setVoided(session, !state.voided);
      state.voided = !state.voided;
      state.changed = changes += 1;
      trail.push(`${at}:${state.voided ? "void" : "restore"}`);
    } else if (action === 7) {
      const session = pick([...mine.sessions].filter(([, state]) => state.voided).map(([id]) => id));
      if (!session) continue;
      expect(machine.store.deleteSession(session).outcome).toBe("session_deleted");
      mine.sessions.delete(session);
      mine.deleted.add(session);
      for (const [key, report] of mine.reports) if (report.session === session) mine.reports.delete(key);
      for (const person of mine.persons.values()) person.seen.delete(session);
      seen.deleted! += 1;
      trail.push(`${at}:delete`);
    } else if (action === 8) {
      if (machine.mark(rule)) seen.marked! += 1;
      trail.push(`${at}:mark`);
    } else {
      const from = 1 - at;
      const file = machines[from]!.file();
      if (roll(2)) {
        machine.receive(file);
        seen.parsed! += 1;
      } else {
        tick();
        const input = readProjectDataImportBytes(
          Buffer.from(JSON.stringify({ bundle: file, strategy: "newer-wins" })),
          { envelope: "request", spillPath: join(machine.root, `import-${seed}-${step}.spill`) },
        );
        machine.store.importProjectData(input);
        seen.streamed! += 1;
      }
      joinKnown(mine, known[from]!);
      trail.push(`${at}:import`);
    }
    if (old) for (const each of machines) each.asUpgraded(rule);
    for (const side of [0, 1]) {
      const actual = answers(machines[side]!, rule);
      const expected = truth(known[side]!);
      expect(actual, `seed ${seed} computer ${side}: ${trail.join(", ")}`).toEqual(expected);
      if (expected.inDoubt) seen.doubts! += 1;
      const uses = counted(known[side]!).filter(({ kind }) => kind === "applied");
      if (
        expected.inDoubt &&
        uses.some(({ session }) => known[side]!.sessions.get(session)!.at >= expected.review!.at)
      ) {
        seen.usedInDoubt! += 1;
      }
      expect(expected.inDoubt && machines[side]!.marked(rule), `mark beside doubt, seed ${seed}`).toBe(false);
    }
    if (before !== named()) {
      expect(readKnowledgeRevision(machine.db, rule), `revision, seed ${seed}: ${trail.join(", ")}`).not.toBe(revision);
    }
  }
}

beforeEach(startClock);
afterEach(closeMachines);

describe("seeded histories of two computers", () => {
  it("answer as the truth after every step, through both import paths", { timeout: 3_000_000 }, () => {
    const seen = { used: 0, corrected: 0, deleted: 0, marked: 0, parsed: 0, streamed: 0, doubts: 0, usedInDoubt: 0 };
    let machines: Machine[] = [];
    for (let seed = 1; seed <= SEGMENTS; seed += 1) {
      if ((seed - 1) % PER_PAIR === 0) {
        closeMachines();
        startClock();
        tick(seed * 1000);
        const first = new Machine().addProject();
        machines = [first, first.copy()];
      }
      const rule = machines[0]!.rule();
      machines[1]!.receive(machines[0]!.file());
      segment(machines, rule, seed, seen);
    }
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(0);
  });
});
