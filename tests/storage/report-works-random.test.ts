import { describe, expect, it } from "vitest";
import type { ReportWorks, VerificationSummary } from "../../packages/core/src/index.js";
import { reportWorksWorld, type FixtureStatus } from "../helpers/report-works-fixture.js";

const WORLDS = Number(process.env.REPORT_WORKS_WORLDS ?? 150);
const SEED = Number(process.env.REPORT_WORKS_SEED ?? 734);

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

interface Fact {
  id: string;
  title: string;
  project: number;
  day: number;
  status: FixtureStatus;
  voided: boolean;
  born: number;
  changed: number;
  items: string[];
  links: string[];
  order: number;
}

interface Truth {
  facts: Map<string, Fact>;
  tracked: boolean[];
  scope: number | undefined;
  requested: string[];
  blocks: string[][];
  readAt: number | null;
}

/** The rules as the specification words them, over the facts the test made: no SQL and no product code. */
function expected({ facts, tracked, scope, requested, blocks, readAt }: Truth) {
  const visible = (fact: Fact) => tracked[fact.project]! && (scope === undefined || fact.project === scope);
  const shown = (fact: Fact) => visible(fact) && !fact.voided;
  const newer = (a: Fact, b: Fact) => (a.day !== b.day ? a.day > b.day : a.order > b.order);
  const newest = (list: Fact[]) => list.find((fact) => list.every((other) => other === fact || newer(fact, other)));
  const owner = (id: string) => blocks.findIndex((block) => block.includes(id));
  const grow = (from: string[], enter: (fact: Fact) => boolean) => {
    const set = new Set(from);
    for (let grew = true; grew;) {
      grew = false;
      for (const fact of facts.values()) {
        if (set.has(fact.id) || !visible(fact) || !enter(fact) || !fact.links.some((id) => set.has(id))) continue;
        set.add(fact.id);
        grew = true;
      }
    }
    return [...set].map((id) => facts.get(id)!);
  };
  const next = (fact: Fact) =>
    newest(grow([fact.id], () => true).filter((other) => other !== fact && shown(other) && newer(other, fact)));
  const when = (fact: Fact) => {
    if (readAt === null) return "unknown";
    if (fact.born > readAt) return "new";
    return fact.changed > readAt ? "changed" : "before";
  };

  const lasts: string[] = [];
  const works = blocks.map((block, index) => {
    const all = grow(block, (fact) => [-1, index].includes(owner(fact.id))).filter(shown);
    const last = newest(all);
    const later = all
      .filter((fact) => !block.includes(fact.id) && ["new", "changed"].includes(when(fact)))
      .map((fact) => `${fact.title} ${when(fact)}`)
      .sort();
    const complete = block.every((id) => visible(facts.get(id)!));
    if (!last) return { state: "unknown", later };
    lasts.push(last.id);
    const left = all.filter((fact) => fact !== last && ["failed", "in_progress"].includes(fact.status) && !next(fact));
    let state: string = last.status === "failed" || last.status === "in_progress" ? last.status : "";
    state ||= left.length ? "failure_left" : last.items.length ? "open" : complete ? "done" : "unknown";
    const own = block.includes(last.id) ? undefined : newest(all.filter((fact) => block.includes(fact.id)));
    const following = next(last);
    return {
      state,
      verification: last.status,
      left: left.length,
      into: following && owner(following.id) >= 0 ? owner(following.id) : undefined,
      later,
      open: [...last.items].sort(),
      earlier: all.filter((fact) => fact !== last).reduce((sum, fact) => sum + fact.items.length, 0),
      since: own && [last.title, when(last), when(own) === "before" ? own.status : undefined],
    };
  });
  const rest = requested.filter((id) => owner(id) < 0).map((id) => facts.get(id)!);
  return {
    works,
    others: rest
      .filter(shown)
      .map((fact) => `${fact.title} > ${next(fact)?.title ?? ""}`)
      .sort(),
    unhandled: requested
      .map((id) => facts.get(id)!)
      .filter((fact) => shown(fact) && !lasts.includes(fact.id) && !next(fact))
      .flatMap((fact) => fact.items)
      .sort(),
    voided: rest.filter((fact) => visible(fact) && fact.voided).length,
    unreadable: rest.filter((fact) => !visible(fact)).length,
    beyond: requested.flatMap((id) => grow([id], () => true)).filter((fact) => !requested.includes(fact.id)).length,
  };
}

function answered(result: ReportWorks, facts: Map<string, Fact>) {
  return {
    works: result.works.map((work) => {
      const later = work.later.map((record) => `${record.title} ${record.when}`).sort();
      if (!work.verification) return { state: work.state, later };
      return {
        state: work.state,
        verification: work.verification,
        left: work.leftCount,
        into: work.continuedIn,
        later,
        open: [...work.openItems].sort(),
        earlier: work.earlierOpenItems,
        since: work.since && [work.since.title, work.since.when, work.since.then],
      };
    }),
    others: result.others
      .map(
        (other) =>
          `${other.title} > ${other.next ? [...facts.values()].find((f) => f.title === other.next!.title)!.title : ""}`,
      )
      .sort(),
    unhandled: result.unhandled.map((item) => item.text).sort(),
    voided: result.voided,
    unreadable: result.unreadable,
  };
}

describe("report works over random records", () => {
  it("answer the specification's table, account for every source once and never call a cut read done", () => {
    let created = reportWorksWorld();
    const seen = new Set<string>();
    for (let index = 0; index < WORLDS; index += 1) {
      const next = random(SEED * 100003 + index);
      const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
      if (index > 0) {
        created.close();
        created = reportWorksWorld();
      }
      const { store, db, projects, add, ask, read } = created;
      const facts = new Map<string, Fact>();
      const tracked = [true, true];
      let clock = 0;
      const link = (from: Fact, to: Fact) => {
        const result = store.linkSessions({
          sessionId: from.id,
          relatedSessionId: to.id,
          relation: "continues",
          linked: true,
        });
        if (result.outcome !== "session_link_updated") return;
        from.links = [...from.links.filter((id) => id !== to.id), to.id];
        to.links = to.links.filter((id) => id !== from.id);
      };
      const record = (day: number, statuses: readonly FixtureStatus[]) => {
        const project = next() < 0.25 ? 1 : 0;
        const status = pick(statuses);
        const title = `Record ${facts.size}`;
        const items =
          next() < 0.35 ? [`Item ${facts.size}a`, `Item ${facts.size}b`].slice(0, next() < 0.5 ? 1 : 2) : [];
        const writable = tracked[project] ? project : 0;
        const id = add(title, day, status, { project: writable, items });
        const fact: Fact = {
          id,
          title,
          project: writable,
          day,
          status,
          voided: false,
          born: ++clock,
          changed: clock,
          items,
          links: [],
          order: facts.size,
        };
        facts.set(id, fact);
        for (const other of [...facts.values()]) if (other !== fact && next() < 0.28) link(fact, other);
      };
      const finished: FixtureStatus[] = ["passed", "passed", "passed", "partial", "failed", "failed", "not_run"];
      for (let count = next() < 0.05 ? 1 : 2 + Math.floor(next() * 9); count > 0; count -= 1)
        record(7 + Math.floor(next() * 6), finished);
      if (next() < 0.3) link(pick([...facts.values()]), pick([...facts.values()]));
      // A related link is no continuation: the truth above does not know it exists.
      for (let count = Math.floor(next() * 3); count > 0; count -= 1) {
        const [from, to] = [pick([...facts.values()]), pick([...facts.values()])];
        if (from !== to && !from.links.includes(to.id) && !to.links.includes(from.id))
          store.linkSessions({ sessionId: from.id, relatedSessionId: to.id, relation: "related", linked: true });
      }
      for (let count = Math.floor(next() * 3); count > 0; count -= 1) record(15, [...finished, "in_progress"]);
      const scope = next() < 0.6 ? 0 : undefined;
      let readAt: number | null = clock;
      const request = ask(scope);
      if (next() < 0.1) {
        db.prepare("UPDATE report_synthesis_requests SET read_revision = NULL WHERE id = ?").run(request.id);
        readAt = null;
      }
      const drafts: string[][] = Array.from({ length: 1 + Math.floor(next() * 4) }, () => []);
      for (const id of request.sourceSessionIds) if (next() < 0.8) pick(drafts).push(id);
      const blocks = drafts.filter((block) => block.length);

      // After the report: new records, corrections, voids, closed items, removed links, a paused project.
      for (let count = Math.floor(next() * 5); count > 0; count -= 1) {
        const fact = pick([...facts.values()]);
        const act = next();
        if (act < 0.35) record(next() < 0.2 ? 9 : 16 + Math.floor(next() * 6), [...finished, "in_progress"]);
        else if (act < 0.6) {
          const status = pick(["passed", "failed", "not_run"] as const);
          const verification: VerificationSummary = { status };
          if (
            fact.status !== status &&
            store.updateSessionVerification(fact.id, verification).outcome.includes("updated")
          ) {
            fact.status = status;
            fact.changed = ++clock;
          }
        } else if (act < 0.75) {
          if (
            store.setSessionVoid({ sessionId: fact.id, voided: !fact.voided, reason: "Fictional" }).outcome ===
            "session_void_updated"
          ) {
            fact.voided = !fact.voided;
            fact.changed = ++clock;
          }
        } else if (act < 0.87) {
          const row = db
            .prepare(
              "SELECT id, text FROM outstanding_items WHERE source_session_id = ? AND status = 'pending' LIMIT 1",
            )
            .get(fact.id) as { id: string; text: string } | undefined;
          if (row && store.updateOutstandingItemStatus(row.id, "completed").outcome.includes("updated"))
            fact.items = fact.items.filter((text) => text !== row.text);
        } else if (act < 0.94) {
          const to = fact.links[0];
          if (to) {
            created.link(fact.id, to, false);
            fact.links = fact.links.slice(1);
          }
        } else {
          tracked[1] = !tracked[1];
          store.updateProject(projects[1]!.id, { status: tracked[1] ? "tracked" : "paused" });
        }
      }

      const { beyond, ...truth } = expected({
        facts,
        tracked,
        scope,
        requested: request.sourceSessionIds,
        blocks,
        readAt,
      });
      const result = read(request, blocks);
      const world = `world ${index} of seed ${SEED}`;
      expect(answered(result, facts), world).toEqual(truth);
      const placed = blocks.flat().length + result.others.length + result.voided + result.unreadable;
      expect(placed, world).toBe(result.sourceCount);
      for (const work of result.works) {
        seen.add(work.state);
        for (const later of work.later) seen.add(later.when);
      }
      const cut = read(request, blocks, 0);
      if (beyond > 0)
        expect(
          cut.works.every((work) => work.laterUnread),
          world,
        ).toBe(true);
      if (cut.works.some((work) => work.laterUnread))
        expect(
          cut.works.map((work) => work.state),
          world,
        ).not.toContain("done");
    }
    created.close();
    // The worlds are only a check of what they reach.
    expect([...seen].sort()).toEqual(
      ["changed", "done", "failed", "failure_left", "in_progress", "new", "open", "unknown"].sort(),
    );
  }, 300_000);
});
