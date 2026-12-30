import { describe, expect, it } from "vitest";
import type { ReportWorks, VerificationSummary } from "../../packages/core/src/index.js";
import { reportPresentationMarkdown } from "../../packages/storage/src/report-presentation-export.js";
import { presentationOf, summaryOf } from "../helpers/report-summary-fixture.js";
import { laterListed, reportWorksWorld, type FixtureStatus } from "../helpers/report-works-fixture.js";

const WORLDS = Number(process.env.REPORT_WORKS_WORLDS ?? 500);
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
  gaps: string[];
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
  const byNewest = (list: Fact[]) => [...list].sort((a, b) => (newer(a, b) ? -1 : 1));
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
    return set;
  };
  const next = (fact: Fact) =>
    byNewest(
      [...grow([fact.id], () => true)]
        .map((id) => facts.get(id)!)
        .filter((other) => other !== fact && shown(other) && newer(other, fact)),
    )[0];
  const when = (fact: Fact) => {
    if (readAt === null) return "unknown";
    if (fact.born > readAt) return "new";
    return fact.changed > readAt ? "changed" : "before";
  };
  /** A work: what `own` leads to without entering a record another block cites, and where all of it stands. */
  const work = (own: string[], index: number) => {
    const elsewhere = (fact: Fact) => ![-1, index].includes(owner(fact.id)) && !fact.voided;
    const walked = grow(own, (fact) => !elsewhere(fact));
    const all = byNewest([...walked].map((id) => facts.get(id)!).filter(shown));
    const last = all[0];
    // Read whole: every record of its own, and nothing the report may not show continuing any record of the work.
    const complete =
      own.every((id) => visible(facts.get(id)!)) &&
      ![...facts.values()].some((fact) => !visible(fact) && fact.links.some((id) => walked.has(id)));
    const left = all.filter((fact) => fact !== last && ["failed", "in_progress"].includes(fact.status) && !next(fact));
    const items = all.flatMap((fact) => fact.items);
    let state = "unknown";
    if (last) {
      if (last.status === "failed" || last.status === "in_progress") state = last.status;
      else if (left.length) state = "failure_left";
      else if (items.length) state = "open";
      else if (complete) state = "done";
    }
    // Each text goes to the newest record that names it; current only where that is the newest record of the work.
    const current = new Set(last?.gaps ?? []);
    const earlier = new Set(all.flatMap((fact) => fact.gaps).filter((gap) => !current.has(gap)));
    const verification = last && last.status === "passed" && current.size + earlier.size > 0 ? "partial" : last?.status;
    const stoppedAt = byNewest(
      [...facts.values()].filter((fact) => shown(fact) && elsewhere(fact) && fact.links.some((id) => walked.has(id))),
    ).at(-1);
    return {
      walked,
      all,
      last,
      state,
      verification,
      left: left.length,
      current: [...current].sort(),
      earlier: [...earlier].sort(),
      into: stoppedAt && owner(stoppedAt.id),
    };
  };

  const drafts = blocks.map((block, index) => ({ block, ...work(block, index) }));
  const rest = requested.filter((id) => owner(id) < 0).map((id) => facts.get(id)!);
  const unfinished = (state: string) => (state === "done" || state === "unknown" ? 0 : 1);
  const others = byNewest(rest.filter(shown))
    .map((fact) => ({ fact, ...work([fact.id], -1) }))
    .sort((a, b) => unfinished(b.state) - unfinished(a.state));

  // Every open item is said once: by a block first, then by the line of the source itself, then by a line reaching it.
  const claimed = new Set<Fact>();
  const claim = (records: Fact[]) => {
    const free = records.filter((fact) => !claimed.has(fact));
    for (const fact of free) claimed.add(fact);
    return free.flatMap((fact) => fact.items);
  };
  const stated = drafts.map((draft) => claim(draft.all));
  const own = others.map((other) => claim([other.fact]).length);
  const counts = others.map((other, index) => own[index]! + claim(other.all).length);
  const reachable = [...grow(requested, () => true)].map((id) => facts.get(id)!).filter(shown);
  const unhandled = reachable.filter((fact) => !claimed.has(fact)).flatMap((fact) => fact.items);

  return {
    works: drafts.map((draft, index) => {
      const later = draft.all
        .filter((fact) => ["new", "changed"].includes(when(fact)))
        .map((fact) => `${fact.title} ${when(fact)}`)
        .sort();
      const { last } = draft;
      if (!last) return { state: draft.state, later };
      const read = draft.block.includes(last.id) ? undefined : draft.all.find((fact) => draft.block.includes(fact.id));
      return {
        state: draft.state,
        verification: draft.verification,
        left: draft.left,
        into: draft.into,
        later,
        open: [...stated[index]!].sort(),
        gaps: draft.current,
        earlierGaps: draft.earlier,
        since: read && [last.title, when(last), when(read) === "before" ? read.status : undefined],
      };
    }),
    others: others
      .map((other, index) =>
        [
          other.fact.title,
          other.last!.id === other.fact.id ? "" : other.last!.title,
          other.state,
          counts[index],
          other.into ?? "",
        ].join(" | "),
      )
      .sort(),
    unhandled: unhandled.sort(),
    voided: rest.filter((fact) => visible(fact) && fact.voided).length,
    unreadable: rest.filter((fact) => !visible(fact)).length,
    items: reachable.flatMap((fact) => fact.items).length,
    beyond: [...grow(requested, () => true)].filter((id) => !requested.includes(id)).length,
  };
}

function answered(result: ReportWorks) {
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
        gaps: [...work.gaps].sort(),
        earlierGaps: [...work.earlierGaps].sort(),
        since: work.since && [work.since.title, work.since.when, work.since.then],
      };
    }),
    others: result.others
      .map((other) =>
        [other.title, other.next?.title ?? "", other.state, other.openItems, other.continuedIn ?? ""].join(" | "),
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
        const result = store.linkSessions(
          {
            sessionId: from.id,
            relatedSessionId: to.id,
            relation: "continues",
            linked: true,
          },
          "agent",
        );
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
        const gaps = status === "partial" ? [pick(["Gap one", "Gap two"])] : [];
        const id = add(title, day, status, { project: writable, items, gaps });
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
          gaps,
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
          store.linkSessions(
            { sessionId: from.id, relatedSessionId: to.id, relation: "related", linked: true },
            "agent",
          );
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
          // Checking again: the record itself is corrected; a later record that passes is the other way (record above).
          const status = pick(["passed", "partial", "failed", "not_run"] as const);
          const gaps = status === "partial" ? [pick(["Gap one", "Gap two"])] : [];
          const verification: VerificationSummary = status === "partial" ? { status: "passed", gaps } : { status };
          if (
            fact.status !== status &&
            store.updateSessionVerification(fact.id, verification, "agent").outcome.includes("updated")
          ) {
            fact.status = status;
            fact.gaps = gaps;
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
          if (row && store.updateOutstandingItemStatus(row.id, "completed", "web").outcome.includes("updated"))
            fact.items = fact.items.filter((text) => text !== row.text);
        } else if (act < 0.94) {
          const to = fact.links[0];
          // A Session of a paused project keeps its links.
          if (
            to &&
            store.linkSessions(
              { sessionId: fact.id, relatedSessionId: to, relation: "continues", linked: false },
              "agent",
            ).outcome === "session_link_updated"
          )
            fact.links = fact.links.slice(1);
        } else {
          tracked[1] = !tracked[1];
          store.updateProject(projects[1]!.id, { status: tracked[1] ? "tracked" : "paused" });
        }
      }

      const {
        beyond,
        items: total,
        ...truth
      } = expected({
        facts,
        tracked,
        scope,
        requested: request.sourceSessionIds,
        blocks,
        readAt,
      });
      const result = read(request, blocks);
      const world = `world ${index} of seed ${SEED}`;
      expect(answered(result), world).toEqual(truth);
      // What the export lists and counts after the report is each such record of the works, once.
      const summary = summaryOf(created.blocks(...blocks), request.sourceSessionIds);
      const markdown = reportPresentationMarkdown(summary, presentationOf({ works: result }), "zh-TW", "count");
      const came = new Set(truth.works.flatMap((work) => work.later));
      expect(laterListed(markdown), world).toBe(result.laterUnknown ? 0 : came.size);
      // Every open item the report reaches is said once: listed by a work, counted by a line, or named as left.
      const said = result.works.reduce((sum, work) => sum + work.openItems.length + work.openItemsOmitted, 0);
      const counted = result.others.reduce((sum, other) => sum + other.openItems, 0);
      expect(said + counted + result.unhandled.length + result.unhandledOmitted, world).toBe(total);
      const placed = blocks.flat().length + result.others.length + result.voided + result.unreadable;
      expect(placed, world).toBe(result.sourceCount);
      for (const work of result.works) {
        seen.add(work.state);
        for (const later of work.later) seen.add(later.when);
        if (work.earlierGapCount) seen.add("earlier gap");
        if (work.continuedIn !== undefined) seen.add("carried on");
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
      [
        "carried on",
        "changed",
        "done",
        "earlier gap",
        "failed",
        "failure_left",
        "in_progress",
        "new",
        "open",
        "unknown",
      ].sort(),
    );
  }, 900_000);
});
