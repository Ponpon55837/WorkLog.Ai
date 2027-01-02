/*
 * One random history run twice, once with one cell that nobody can read. Whatever the whole world lists of a Knowledge
 * page to check, the damaged one lists too, and still does once a good file brought the cell back. The whole world is the
 * only judge: nothing here asks the product which Sessions are candidates.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { holdClock, PageComputer, SLUG, tick } from "../helpers/page-request-world.js";

const SEEDS = Array.from({ length: 12 }, (_, seed) => seed);
const FILES = ["src/gate.ts", "src/shed.ts", "docs/pear.md", "docs/plum.md", "docs/fig.md"];
const DAMAGED = {
  "knowledge_pages.sections_json": ['[{"heading":"Rules"', "[1]"],
  "knowledge_pages.review_basis_json": ['{"lack":', '{"cited":7}'],
  "sessions.changed_files_json": ["[", '["src/gate.ts",7]'],
  "sessions.verification_json": ['{"status":', '{"status":"in_progress","gaps":7}'],
} as const;
type Cell = keyof typeof DAMAGED;
const PAGE_TABLES = ["knowledge_pages", "knowledge_page_versions", "knowledge_page_update_requests"] as const;
const PROGRESS = [
  "covered_through_completed_at",
  "covered_through_session_id",
  "reviewed_through_revision",
  "review_basis_json",
] as const;
/** The schema before pages had a basis of their own, and the last before their requests were rows. */
const OLDER_SCHEMAS = [46, 92];

interface Options {
  readonly cell?: Cell;
  /** The page is not written: what the damaged world refused, and said so, the whole one did not do either. */
  readonly isSilent?: boolean;
  /** The write moves no progress: what the damaged world did not move, the whole one does not either. */
  readonly isHeld?: boolean;
}

interface Answer {
  readonly outcome: string;
  readonly warningCodes?: readonly string[];
}

interface ReadSession {
  readonly id: string;
  readonly reasons?: readonly string[];
}

interface Damage {
  readonly table: "knowledge_pages" | "sessions";
  readonly column: string;
  readonly title: string;
  readonly text: string;
}

/** A history whose every choice is drawn from `seed`, so that both worlds make the same ones. */
class World {
  private readonly next: () => number;
  private readonly names = new Map<string, string>();
  private serial = 0;
  private cited: readonly string[] = [];
  /** The newer copy of a Session was refused and said so: what it changed is not here, so the page has no changed source. */
  isSessionRefused = false;
  /** What the last write has judged: its read listed it. */
  shown: readonly string[] = [];
  /** The damage made the token of that write stale, so it moved no progress, and said so. */
  isStale = false;
  here = PageComputer.withProject();
  readonly damage: Damage | undefined;
  /** How many cells it changed. */
  hits = 0;
  isRefused = false;
  /** Whether the damage was there when the caller read the page. */
  isEarly: boolean;

  constructor(
    seed: number,
    private readonly options: Options,
  ) {
    this.next = mulberry32(seed);
    this.names.set(this.here.source, "source");
    for (let count = 4 + this.pick(3); count > 0; count -= 1) this.finish(60 * count);
    this.link();
    this.isEarly = this.pick(2) === 0;
    const [session, text] = [1 + this.pick(this.serial), this.pick(2)];
    const { cell } = options;
    if (cell === undefined) return;
    const [table, column] = cell.split(".") as [Damage["table"], string];
    const title = table === "sessions" ? `Session ${session}` : "";
    this.damage = { table, column, title, text: DAMAGED[cell][text]! };
  }

  pick(count: number): number {
    return Math.floor(this.next() * count);
  }

  /** One that ended `minutes` before the page was written, so it arrives late where the page is there. */
  finish(minutes: number, computer = this.here): void {
    tick();
    const file = () => FILES[this.pick(FILES.length)]!;
    const files = [[file()], [file(), file()], [], undefined][Math.min(this.pick(8), this.pick(4))];
    const status = (["passed", "passed", "in_progress", "not_run"] as const)[this.pick(4)]!;
    const title = `Session ${(this.serial += 1)}`;
    const saved = computer.store.finalizeSession({
      projectRoot: computer.root,
      idempotencyKey: title,
      title,
      summary: "Fictional summary.",
      ...(files ? { changedFiles: files } : {}),
      completedAt: new Date(Date.UTC(2030, 0, 1, 11) - minutes * 60_000 + this.serial).toISOString(),
      verification: { status },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    this.names.set(saved.session.id, title);
  }

  link(computer = this.here): void {
    const held = computer.store.databaseHandle.prepare("SELECT 1 FROM sessions WHERE id = ?");
    const ids = [...this.names.keys()].filter((id) => held.get(id));
    const [from, to] = [ids[this.pick(ids.length)]!, ids[this.pick(ids.length)]!];
    tick();
    if (from === to) return;
    computer.store.linkSessions({ sessionId: from, relatedSessionId: to, relation: "related", linked: true }, "agent");
  }

  sections(heading: string) {
    const ids = [...this.names.keys()];
    const sourceSessionIds = [...new Set([ids[this.pick(ids.length)]!, ids[this.pick(ids.length)]!])];
    this.cited = [...this.cited, ...sourceSessionIds];
    return [{ heading, content: `${heading} rule.`, sourceSessionIds }];
  }

  /** The page as an Agent writes it, all that the read listed seen, and so again once more work came. */
  writePage(): void {
    this.here.request();
    this.save({ sections: [...this.sections("Gates"), ...this.sections("Sheds")] });
    this.mark();
    this.arrive();
    this.mark();
  }

  /** Reads the page, and writes with what that read gave; the damage comes before the read or after it. */
  private afterRead(write: (held: { reviewToken: string; through?: string }) => Answer, hurt?: () => void): void {
    tick();
    if (this.isEarly) hurt?.();
    const read = this.here.read();
    if (!("sessions" in read)) throw new Error("Expected a whole read.");
    const listed = this.titlesOf(read.sessions);
    const through = read.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
    if (!this.isEarly) hurt?.();
    tick();
    if (hurt && this.options.isSilent) return;
    const db = this.here.store.databaseHandle;
    const progress = db.prepare(`SELECT ${PROGRESS.join(", ")} FROM knowledge_pages`).get() as Record<string, string>;
    const answer = write({ reviewToken: read.reviewToken, ...(through ? { through } : {}) });
    if (hurt && this.options.isHeld)
      db.prepare(`UPDATE knowledge_pages SET ${PROGRESS.map((column) => `${column} = ?`).join(", ")}`).run(
        ...PROGRESS.map((column) => progress[column]!),
      );
    const { outcome } = answer;
    this.isStale = answer.warningCodes?.includes("progress_stale") === true;
    this.shown = this.isStale ? [] : listed;
    this.isRefused = outcome === "stored_value_unreadable";
    if (this.isRefused && this.damage) return;
    if (!/^knowledge_page_(?:saved|checked)$/u.test(outcome)) throw new Error(outcome);
  }

  save(input: object, hurt?: () => void): void {
    this.afterRead(
      ({ reviewToken, through }) =>
        this.here.store.saveKnowledgePage({
          projectRoot: this.here.root,
          slug: SLUG,
          idempotencyKey: `save-${Date.now()}`,
          reviewToken,
          ...(through ? { checkedThroughSessionId: through } : {}),
          ...input,
        }),
      hurt,
    );
  }

  mark(hurt?: () => void): void {
    this.afterRead(
      ({ reviewToken, through }) =>
        this.here.store.markKnowledgePageChecked({
          projectRoot: this.here.root,
          slug: SLUG,
          reviewToken,
          ...(through ? { throughSessionId: through } : {}),
        }),
      hurt,
    );
  }

  /** What came to this computer since the page was written: `most` Sessions, or one less, and links between those there. */
  arrive(computer = this.here, most = 3): void {
    for (let count = Math.max(0, most - this.pick(2)); count > 0; count -= 1) {
      this.finish(this.pick(2) === 0 ? 30 * this.pick(9) : -this.serial, computer);
    }
    for (let count = 3; count > 0; count -= 1) this.link(computer);
  }

  /** A source of the page turns out to have changed another file as well. */
  amend(): void {
    tick();
    const sessionId = this.cited[this.pick(this.cited.length)]!;
    const changedFiles = [FILES[this.pick(FILES.length)]!, FILES[this.pick(FILES.length)]!];
    this.here.store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "merge" });
  }

  readonly hurt = (db = this.here.store.databaseHandle): void => {
    if (!this.damage) return;
    const { table, column, title, text } = this.damage;
    // An older schema has no basis to damage.
    if (!db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column)) return;
    const where = table === "sessions" ? " WHERE title = ?" : "";
    this.hits += Number(
      db.prepare(`UPDATE ${table} SET ${column} = ?${where}`).run(text, ...(where ? [title] : [])).changes,
    );
  };

  /** Takes `file` as the damage leaves it. */
  take(file: ProjectDataExport): void {
    tick();
    const { conflictGroups } = this.here.take(this.hurtFile(file));
    const isBlocked = (name: string) =>
      conflictGroups.some(({ table, category }) => table === name && category === "blocked");
    this.isRefused = isBlocked("knowledge_pages");
    this.isSessionRefused = isBlocked("sessions");
    if (this.isRefused && !this.damage) throw new Error("A good page was not taken in.");
  }

  /** A file holds no basis, so that one is damaged on the computer that takes it. */
  private hurtFile(file: ProjectDataExport): ProjectDataExport {
    const bad = structuredClone(file);
    if (this.options.isSilent) for (const table of PAGE_TABLES) bad.tables[table] = [];
    if (!this.damage) return bad;
    const { table, column, title, text } = this.damage;
    if (column === "review_basis_json") this.hurt();
    for (const row of bad.tables[table]) {
      if (!(column in row) || (table === "sessions" && row.title !== title)) continue;
      row[column] = text;
      this.hits += 1;
    }
    return bad;
  }

  private titlesOf(sessions: readonly ReadSession[], isAsked = (_: readonly string[]) => true): string[] {
    return sessions.flatMap(({ id, reasons }) => (reasons?.length && isAsked(reasons) ? [this.names.get(id)!] : []));
  }

  /** The Sessions the page asks to check, by title, those that are only a changed source, and whether it asks for its sources to be. */
  toCheck(): { listed: string[]; changed: string[]; sources: boolean } {
    tick();
    if (this.pick(2) === 0) buildProjections(this.here.store);
    const read = this.here.read();
    if (!("sessions" in read)) throw new Error("Expected a whole read.");
    return {
      listed: this.titlesOf(read.sessions),
      changed: this.titlesOf(read.sessions, (reasons) => reasons.every((reason) => reason === "source_changed")),
      sources: this.here.page().needsReview === true,
    };
  }
}

/**
 * No read compares the passed Sessions of a page that has no basis yet, so a write by what such a read gave, with the
 * damage there, has judged none of them.
 */
function afterUpgrade(world: World, write: () => void): ProjectDataExport {
  world.writePage();
  world.arrive();
  world.amend();
  // What the upgrade leaves of such a page; the route "an upgrade" runs the migrations themselves.
  world.here.store.databaseHandle.exec("UPDATE knowledge_pages SET review_basis_json = NULL");
  const good = world.here.file();
  world.isEarly = true;
  write();
  return good;
}

/** Each way to the page: it leaves `world.here` the computer that is read, and returns the good file. */
const ROUTES: Record<string, (world: World) => ProjectDataExport> = {
  "a file of another computer": (world) => {
    // The page is new to the computer that takes the file, or it has the page from before the last save.
    const isNew = world.pick(2) === 0;
    let other = world.here.twin();
    world.writePage();
    if (!isNew) {
      other = world.here.twin();
      world.save({ upsertSections: world.sections("Gates") });
    }
    // Where the page is new and it has no Session of its own, only its links tell it what the file cannot vouch for.
    world.arrive(other, isNew ? 0 : 3);
    world.arrive();
    world.amend();
    const good = world.here.file();
    world.here = other;
    world.take(good);
    return good;
  },
  "a save of the whole page": (world) => {
    world.writePage();
    world.arrive();
    world.amend();
    const good = world.here.file();
    world.save({ sections: world.sections("Gates") }, world.hurt);
    return good;
  },
  "a save of one section": (world) => {
    world.writePage();
    world.arrive();
    world.amend();
    const good = world.here.file();
    world.save({ upsertSections: world.sections("Gates") }, world.hurt);
    return good;
  },
  "a page marked checked": (world) => {
    world.writePage();
    world.arrive();
    world.amend();
    const good = world.here.file();
    world.mark(world.hurt);
    return good;
  },
  "an upgrade": (world) => {
    world.writePage();
    world.arrive();
    world.amend();
    const good = world.here.file();
    const schema = OLDER_SCHEMAS[world.pick(OLDER_SCHEMAS.length)]!;
    world.here = world.here.upgraded(world.here.olderFile(schema, world.hurt));
    return good;
  },
  "a save of the whole page after an upgrade": (world) =>
    afterUpgrade(world, () => world.save({ sections: world.sections("Gates") }, world.hurt)),
  "a save of one section after an upgrade": (world) =>
    afterUpgrade(world, () => world.save({ upsertSections: world.sections("Gates") }, world.hurt)),
  "a page marked checked after an upgrade": (world) => afterUpgrade(world, () => world.mark(world.hurt)),
};

/** What is to be checked after the route, after more work, and after the good file came. */
function answers(route: string, seed: number, options: Options = {}) {
  holdClock();
  const world = new World(seed, options);
  const good = ROUTES[route]!(world);
  const { shown, isStale, isSessionRefused } = world;
  const first = world.toCheck();
  world.arrive();
  const more = world.toCheck();
  tick();
  world.here.take(good);
  return {
    shown,
    first,
    more,
    repaired: world.toCheck(),
    hits: world.hits,
    isRefused: world.isRefused,
    isStale,
    isSessionRefused,
  };
}

const MOMENTS = ["first", "more", "repaired"] as const;
type Answers = ReturnType<typeof answers>;

/**
 * What the whole world lists and the damaged one does not, nor did before its write. Of sections that nobody can read no
 * Session is known as a source: there the page asks for its sources to be checked instead of naming the changed one.
 */
const missing = (cell: Cell, whole: Answers, damaged: Answers): string[] =>
  MOMENTS.flatMap((when) => {
    const lost = whole[when].listed.filter(
      (title) =>
        ![...damaged[when].listed, ...damaged.shown].includes(title) &&
        !(cell === "knowledge_pages.sections_json" && damaged[when].sources && whole[when].changed.includes(title)),
    );
    if (whole[when].sources && !damaged[when].sources && !(damaged.isSessionRefused && when !== "repaired"))
      lost.push("its sources");
    return lost.length > 0 ? [`${when}: ${lost.join(", ")}`] : [];
  });

beforeEach(holdClock);

describe.each(Object.keys(ROUTES))("%s", (route) => {
  const wholes = new Map<string, Answers>();
  const wholeOf = (seed: number, { isRefused: isSilent, isStale: isHeld }: Answers): Answers => {
    const key = `${seed} ${isSilent} ${isHeld}`;
    const whole = wholes.get(key) ?? answers(route, seed, { isSilent, isHeld });
    wholes.set(key, whole);
    return whole;
  };

  it.each(Object.keys(DAMAGED) as Cell[])(
    "lists with %s unreadable all that it lists where it can be read",
    { timeout: 120_000 },
    (cell) => {
      const missed: string[] = [];
      const counts = { listed: 0, hits: 0 };
      for (const seed of SEEDS) {
        const damaged = answers(route, seed, { cell });
        const whole = wholeOf(seed, damaged);
        counts.hits += Math.min(damaged.hits, 1);
        for (const when of MOMENTS) counts.listed += whole[when].listed.length;
        missed.push(...missing(cell, whole, damaged).map((lost) => `seed ${seed}, ${lost}`));
      }
      expect(missed).toEqual([]);
      expect(counts.hits).toBeGreaterThanOrEqual(SEEDS.length / 4);
      expect(counts.listed).toBeGreaterThan(SEEDS.length);
    },
  );
});
