// Random histories of two computers that mix the work lines of the stack: keys, links, void and restore, update requests
// of Knowledge pages, partial saves, reports, deletions, files both ways, older files, upgrades and restarts.
//
// WI_STACK_HISTORIES sets how many histories are walked, WI_STACK_SEED the first seed and WI_STACK_STEPS their length.
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { randomFrom } from "../helpers/random-text.js";
import { holdClock, tick } from "../helpers/page-request-world.js";
import {
  checkDatabase,
  checkFile,
  checkReport,
  checkRequests,
  checkSavedReports,
  checkSessionLists,
  KEYS,
  OpenWalk,
  sharedFacts,
  shownIds,
  SLUGS,
  StackComputer,
  STATUSES,
  type RequestRow,
  type SessionRow,
} from "../helpers/stack-history.js";

const HISTORIES = Number(process.env.WI_STACK_HISTORIES ?? 6);
const SEED = Number(process.env.WI_STACK_SEED ?? 7000);
const STEPS = Number(process.env.WI_STACK_STEPS ?? 22);
/** Releases a computer or a file can come from: requests in a cell, no links per pair, no deletion record. */
const OLDER = [93, 92, 90, 88] as const;

interface Seen {
  token?: string;
  slug: string;
  ids: string[];
}
type Move = () => string | undefined;

class Walk {
  public readonly log: string[] = [];
  private readonly random: (bound: number) => number;
  private readonly computers: [StackComputer, StackComputer];
  private readonly seen: [Seen[], Seen[]] = [[], []];
  private readonly files: Array<{ from: number; file: ProjectDataExport }> = [];
  private readonly walks: [OpenWalk, OpenWalk];
  /** A Session deleted on one computer stays on the other, so the two do not hold the same records. */
  private deleted = false;
  private serial = 0;

  public constructor(
    seed: number,
    private readonly count: Map<string, number>,
  ) {
    this.random = randomFrom(seed);
    const first = StackComputer.first();
    this.computers = [first, StackComputer.after(first)];
    this.walks = [new OpenWalk(this.computers[0]), new OpenWalk(this.computers[1])];
  }

  public run(steps: number): void {
    try {
      for (let step = 0; step < steps; step += 1) this.step();
      this.settle();
    } catch (error) {
      (error as Error).message = `${(error as Error).message}\n${this.log.join("\n")}`;
      throw error;
    } finally {
      for (const computer of this.computers) computer.dispose();
    }
  }

  private pick<T>(items: readonly T[]): T | undefined {
    return items[this.random(items.length)];
  }

  private step(): void {
    tick(this.random(4) === 0 ? 0 : 60_000);
    const at = this.random(2);
    const moves = this.moves(at);
    const name = this.pick(Object.keys(moves))!;
    this.log.push(`${at} ${name}`);
    const did = moves[name]!();
    if (did === undefined) return void this.log.pop();
    this.log[this.log.length - 1] += ` ${did}`;
    this.count.set(name, (this.count.get(name) ?? 0) + 1);
    const on = this.computers[at]!;
    checkRequests(on);
    checkSessionLists(on);
    checkReport(on);
    checkSavedReports(on);
    checkFile(on);
    this.walks[at]!.observe();
  }

  private moves(at: number): Record<string, Move> {
    return { ...this.sessionMoves(at), ...this.pageMoves(at), ...this.fileMoves(at) };
  }

  private sessionMoves(at: number): Record<string, Move> {
    const on = this.computers[at]!;
    const any = () => this.pick(on.sessions());
    const withOne =
      (act: (row: SessionRow) => void): Move =>
      () => {
        const row = any();
        if (!row) return undefined;
        act(row);
        return row.id;
      };
    return {
      finalize: () => this.finalize(on),
      "finalize again": () => this.finalize(on),
      edit: withOne(({ id }) => void on.store.updateSessionTitle({ sessionId: id, title: `Edited ${this.next()}` })),
      void: withOne(({ id }) => void on.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." })),
      restore: withOne(({ id }) => void on.store.setSessionVoid({ sessionId: id, voided: false })),
      evidence: withOne(({ id }) => {
        on.store.attachEvidence({ sessionId: id, kind: "test", reference: `suite ${this.next()}` });
      }),
      "delete Session": () => {
        const row = this.pick(on.sessions().filter((session) => session.voided_at !== null));
        if (!row) return undefined;
        on.store.deleteSession(row.id);
        on.gone.add(row.id);
        this.deleted = true;
        return row.id;
      },
      link: withOne(({ id }) => {
        const relatedSessionId = any()!.id;
        const relation = this.random(3) === 0 ? "related" : "continues";
        on.store.linkSessions({ sessionId: id, relatedSessionId, relation, linked: this.random(4) > 0 }, "web");
      }),
      "load more": () => {
        this.walks[at]!.moreReport();
        if (!this.walks[at]!.more()) return "and there is more";
        this.walks[at] = new OpenWalk(on);
        return "to the end";
      },
      report: () => {
        on.writeReport(`Report ${this.next()}`);
        return "written";
      },
    };
  }

  private pageMoves(at: number): Record<string, Move> {
    const on = this.computers[at]!;
    const slug = this.pick(SLUGS)!;
    const custom = slug === "hive-notes" ? { title: "Hive notes", question: "What do hives need?" } : {};
    const source = on.sessions().find((row) => row.voided_at === null && row.status !== "in_progress")?.id;
    const sections = (heading: string) => [
      { heading, content: `Rule ${this.next()}.`, sourceSessionIds: source ? [source] : [] },
    ];
    const target = { projectRoot: on.root, slug };
    const pageOf = () => on.page(slug);
    const ask: Move = () => {
      const before = on.requests();
      const asked = on.store.requestKnowledgePageUpdate({ ...target, ...custom });
      expect(asked.outcome).toBe("knowledge_page_update_requested");
      expect(on.requests().length).toBe(before.length + 1);
      return slug;
    };
    const read: Move = () => {
      const context = on.store.getKnowledgePageContext(target);
      if (context.outcome !== "knowledge_page_context") return undefined;
      const ids = shownIds(context.page);
      this.seen[at]!.push({ slug, ids, token: context.reviewToken });
      return `${slug} shows ${ids.length}`;
    };
    /** Answers exactly what the reader saw, and nothing when it is refused. */
    const answering = (
      seen: Seen | undefined,
      answers: string | undefined,
      write: (seen: Seen) => { outcome: string },
    ) => {
      if (!seen) return undefined;
      const before = on.requests();
      const { outcome } = write(seen);
      const settled = (row: RequestRow) => outcome === answers && row.answered_by === null && seen.ids.includes(row.id);
      for (const row of before) {
        const now = on.requests().find(({ id }) => id === row.id)!;
        expect(now.answered_by !== null, `${row.id} after ${outcome}`).toBe(row.answered_by !== null || settled(row));
      }
      return `${seen.slug} ${outcome}`;
    };
    const token = () => this.pick(this.seen[at]!.slice(-4));
    const web = (): Seen | undefined => {
      const page = pageOf();
      return page && { slug, ids: shownIds(page) };
    };
    const agent = (seen: Seen) => ({ projectRoot: on.root, slug: seen.slug, reviewToken: seen.token! });
    return {
      ask,
      "ask again": ask,
      read,
      "read again": read,
      save: () =>
        answering(token(), "knowledge_page_saved", (seen) =>
          on.store.saveKnowledgePage({ ...agent(seen), idempotencyKey: this.next(), sections: sections("Rules") }),
        ),
      "save a section": () =>
        answering(token(), undefined, (seen) =>
          on.store.saveKnowledgePage({ ...agent(seen), idempotencyKey: this.next(), upsertSections: sections("More") }),
        ),
      check: () =>
        answering(token(), "knowledge_page_checked", (seen) => on.store.markKnowledgePageChecked(agent(seen))),
      "Web save": () =>
        answering(web(), "knowledge_page_updated", (seen) => {
          const { id, version } = pageOf()!;
          return on.store.updateKnowledgePage({
            pageId: id,
            baseVersion: version,
            sections: sections("Web"),
            seenRequestIds: seen.ids,
          });
        }),
      "Web answer": () =>
        answering(web(), "knowledge_page_requests_answered", (seen) =>
          on.store.answerKnowledgePageRequests({
            pageId: pageOf()!.id,
            answer: this.random(2) === 0 ? "checked" : "cancelled",
            requestIds: seen.ids,
          }),
        ),
      "delete page": () => {
        const page = on.page("hive-notes");
        if (!page) return undefined;
        on.store.deleteKnowledgePage(page.id);
        on.gone.add(page.id);
        expect(on.requests().filter((row) => row.page_id === page.id)).toEqual([]);
        return page.id;
      },
    };
  }

  private fileMoves(at: number): Record<string, Move> {
    const on = this.computers[at]!;
    const other = this.computers[1 - at]!;
    const strategy = () => (this.random(4) === 0 ? "merge" : "newer-wins") as "merge" | "newer-wins";
    const schema = this.pick(OLDER)!;
    return {
      import: () => this.take(at, other.file(), strategy()),
      "import again": () => this.take(at, other.file(), strategy()),
      "keep a file": () => {
        this.files.push({ from: at, file: on.file() });
        return "kept";
      },
      "import a kept file": () => {
        const kept = this.pick(this.files.filter(({ from }) => from !== at));
        return kept && this.take(at, kept.file, strategy());
      },
      "import an older file": () => this.take(at, other.olderFile(this.random(2) === 0 ? 93 : 92), strategy()),
      upgrade: () => {
        const before = on.requests();
        const kept = on.sessions();
        if (!on.upgradeFrom(schema)) return undefined;
        expect(on.sessions().map(({ id, title, voided_at }) => ({ id, title, voided_at }))).toEqual(
          kept.map(({ id, title, voided_at }) => ({ id, title, voided_at })),
        );
        const waiting = (rows: RequestRow[]) =>
          [...new Set(rows.flatMap((row) => (row.answered_by === null ? [row.page_id] : [])))].sort();
        expect(waiting(on.requests())).toEqual(waiting(before));
        return String(schema);
      },
      restart: () => {
        on.restart();
        return "done";
      },
      "delete project": () => {
        if (this.random(3) > 0) return undefined;
        on.store.deleteProject(on.projectId, "Orchard");
        const file = other.file();
        on.take(file, other.root, { takeBack: [on.projectId] });
        const back = (ids: string[]) => ids.filter((id) => !on.gone.has(id)).sort();
        expect(
          on
            .sessions()
            .map(({ id }) => id)
            .sort(),
        ).toEqual(back(other.sessions().map(({ id }) => id)));
        expect(on.requests()).toEqual(other.requests().filter((row) => !on.gone.has(row.page_id)));
        return "and put it back";
      },
    };
  }

  /** What a file brings of the update requests: the union by id, an answer on either side counting, the smaller of two. */
  private take(at: number, file: ProjectDataExport, strategy: "merge" | "newer-wins"): string {
    const on = this.computers[at]!;
    const before = on.requests();
    const taken = on.take(file, this.computers[1 - at]!.root, {
      strategy,
      path: this.random(3) === 0 ? "stream" : "bundle",
    });
    const pages = new Set(on.pages().map(({ id }) => id));
    const after = new Map(on.requests().map((row) => [row.id, row.answered_by]));
    const wanted = new Map(before.map((row) => [row.id, row.answered_by]));
    for (const row of file.tables.knowledge_page_update_requests ?? []) {
      const id = String(row.id);
      const theirs = row.answered_by == null ? null : String(row.answered_by);
      if (!pages.has(String(row.page_id))) continue;
      const here = wanted.get(id);
      wanted.set(id, here && theirs ? (here < theirs ? here : theirs) : (here ?? theirs));
    }
    const left = [...wanted].filter(([id, answer]) => after.get(id) !== answer);
    if (strategy === "newer-wins" || !taken.conflicts.knowledge_page_update_requests)
      expect(left, "requests the import left out").toEqual([]);
    for (const row of before) expect(after.has(row.id)).toBe(true);
    return strategy;
  }

  private finalize(on: StackComputer): string {
    const known = on.sessions();
    const address = known.length > 0 && this.random(4) === 0;
    const key = address ? `record:${this.pick(known)!.id}` : this.pick(KEYS)!;
    const status = this.pick(STATUSES)!;
    const parent = this.random(2) === 0 ? this.pick(known) : undefined;
    const text = this.next();
    const result = on.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey: key,
      title: `Work ${text}`,
      summary: `Fictional ${text}.`,
      changedFiles: this.random(3) === 0 ? [] : [`src/${this.random(3)}.ts`],
      verification: { status },
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: this.random(2) === 0 ? [{ text: `Decision ${text}`, origin: "agent_autonomous" }] : [],
        verification: [],
        nextSteps: this.random(2) === 0 ? [`Next ${text}`] : [],
      },
      ...(parent ? { parentSessionId: parent.id } : {}),
    });
    if (result.outcome !== "finalized") return `${key} ${result.outcome}`;
    const old = known.find(({ id }) => id === result.session.id);
    if (old) expect(old.status, "a finished record is not written again").toBe("in_progress");
    else
      expect(
        known.filter((row) => row.made_under === key),
        `a second record under ${key}`,
      ).toEqual([]);
    return `${key} ${status} ${old ? "rewrites" : "makes"} ${result.session.id}`;
  }

  /** Files both ways until nothing changes: both computers then say the same of requests and links. */
  private settle(): void {
    const [a, b] = this.computers;
    let round = 0;
    for (let changed = true; changed; round += 1) {
      expect(round, "the two computers do not settle").toBeLessThan(8);
      changed = b.take(a.file(), a.root).changed;
      changed = a.take(b.file(), b.root).changed || changed;
    }
    const common = new Set(a.pages().map(({ id }) => id));
    const shared = new Set(b.pages().flatMap(({ id }) => (common.has(id) ? [id] : [])));
    const of = (on: StackComputer) => on.requests().filter((row) => shared.has(row.page_id));
    expect(of(a)).toEqual(of(b));
    const written = (on: StackComputer) =>
      on
        .all<{ id: string }>("SELECT id, version, title, sections_json, last_author FROM knowledge_pages ORDER BY id")
        .filter((row) => shared.has(row.id));
    if (!this.deleted) expect(written(a)).toEqual(written(b));
    if (!this.deleted) expect(sharedFacts(a)).toEqual(sharedFacts(b));
    for (const on of this.computers) {
      checkRequests(on);
      checkReport(on);
      checkSavedReports(on);
      checkDatabase(on);
    }
  }

  private next(): string {
    this.serial += 1;
    return `n${this.serial}`;
  }
}

describe("random histories of two computers over every work line", () => {
  beforeEach(holdClock);
  afterEach(() => vi.useRealTimers());

  const count = new Map<string, number>();
  const seeds = Array.from({ length: HISTORIES }, (_, index) => SEED + index);

  it.each(seeds)("keep every rule at every step (seed %i)", (seed) => new Walk(seed, count).run(STEPS), 120_000);

  it("used most operations", () => {
    if (process.env.WI_STACK_HISTORIES) console.log(JSON.stringify(Object.fromEntries([...count].sort())));
    expect(count.size).toBeGreaterThan(15);
  });
});
