import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { KnowledgePageSection } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * Random histories of focused and full reads, saves of one or all sections, refused saves made again from another read,
 * renamed, reordered, added and same-named sections, new and differing citations, Web edits, corrected sources, hidden
 * reminders and exports to another computer (#659), against what each write really read. `B` are the sections the writer was not shown, `π` the predecessor of σ′:
 *
 *   unread(σ′, s) ⟺ s corrected after the read began
 *                 ∨ (π cites s ? π ∈ B ∧ unread(π, s) : ∃τ ∈ B citing s : unread(τ, s))
 *
 * `π` is the one section of that heading, before and after the write; two of a name have none. After every step the
 * sources named are exactly the unread ones, a reminder exists while there are any, and a computer that imports the
 * project names at least them.
 */

const HISTORIES = 500;
const STEPS = 14;
const SLUG = "architecture";

interface Section {
  heading: string;
  cite: string[];
  content: string;
  unread: Set<string>;
}

interface Token {
  text: string;
  start: number;
  /** `B`: the headings whose sections the holder was not shown. */
  blind: Set<string>;
  version: number;
}

function history(store: WorkIntelligenceStore, other: WorkIntelligenceStore, projectRoot: string, seed: number) {
  let state = (seed * 48271) % 2147483647 || 1;
  const random = (bound: number) => {
    state = (state * 48271) % 2147483647;
    return state % bound;
  };
  let calls = 0;
  const key = () => `h${seed}-${(calls += 1)}`;
  const project = store.addProject(`Apiary ${seed}`, projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const sources = [0, 1, 2, 3].map(() => {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key(),
      title: "Source",
      summary: "Source.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  });
  const corrected = new Map<string, number>();
  let order = 0;
  let version = 0;
  let page: Section[] = [];
  let names = 0;
  let tokens: Token[] = [];
  const counts = { conflicts: 0, focused: 0, blindWrites: 0, renames: 0, added: 0, twins: 0, hidden: 0, exports: 0 };
  let now = Date.UTC(2030, 0, 1, 8) + seed * 3_600_000;
  /** Each operation on the store is a second after the one before it, as the other computer compares times. */
  const tick = () => vi.setSystemTime((now += 1000));
  const shared = (sections: readonly Section[], heading: string) =>
    sections.filter((one) => one.heading === heading).length > 1;

  const cite = () => [...new Set([sources[random(4)]!, sources[random(4)]!])];
  const section = (heading: string): Section => ({ heading, cite: cite(), content: key(), unread: new Set() });
  const sent = ({ heading, content, cite }: Section): KnowledgePageSection => ({
    heading,
    content,
    sourceSessionIds: cite,
  });

  const read = (focused: boolean): Token => {
    const headings = focused ? page.map((one) => one.heading).filter(() => random(2) === 0) : undefined;
    tick();
    const result = store.getKnowledgePageContext({
      projectRoot,
      slug: SLUG,
      ...(headings ? { headings: headings.length > 0 ? headings : ["Nothing"] } : {}),
    });
    if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
    if (focused) counts.focused += 1;
    return {
      text: result.reviewToken!,
      start: order,
      blind: new Set(page.map((one) => one.heading).filter((heading) => headings && !headings.includes(heading))),
      version,
    };
  };

  /** What a write of `written` from `token` leaves unread in it, one of the sections `after` the write. */
  const judge = (token: Token, written: Section, after: readonly Section[]): Set<string> => {
    const twin = shared(page, written.heading) || shared(after, written.heading);
    const previous = twin ? undefined : page.find((one) => one.heading === written.heading);
    return new Set(
      written.cite.filter(
        (id) =>
          (corrected.get(id) ?? 0) > token.start ||
          (previous?.cite.includes(id)
            ? token.blind.has(previous.heading) && previous.unread.has(id)
            : page.some((one) => token.blind.has(one.heading) && one.cite.includes(id) && one.unread.has(id))),
      ),
    );
  };

  const save = (token: Token, whole: boolean, written: Section[]): void => {
    const sections = written.map(sent);
    tick();
    const result = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key(),
      reviewToken: token.text,
      ...(whole ? { sections } : { upsertSections: sections }),
    });
    if (result.outcome === "version_conflict") {
      expect(token.version).toBeLessThan(version);
      expect(result).not.toHaveProperty("reviewToken");
      counts.conflicts += 1;
      save(read(random(2) > 0), whole, written);
      return;
    }
    if (result.outcome !== "knowledge_page_saved") throw new Error(`${seed}: ${result.outcome}`);
    // A section update replaces the first of a name; the headings it adds are new ones.
    const merged = whole
      ? written
      : [
          ...page.map((one, at) => {
            const first = page.findIndex((other) => other.heading === one.heading) === at;
            return (first && written.find((other) => other.heading === one.heading)) || one;
          }),
          ...written.filter((one) => !page.some((other) => other.heading === one.heading)),
        ];
    const judged = new Map(written.map((one) => [one, { ...one, unread: judge(token, one, merged) }]));
    // What a write leaves unread from before its read is what its own writer never saw.
    if ([...judged.values()].some((one) => [...one.unread].some((id) => (corrected.get(id) ?? 0) <= token.start))) {
      counts.blindWrites += 1;
    }
    page = merged.map((one) => judged.get(one) ?? one);
    version += 1;
  };

  const namedBy = (from: WorkIntelligenceStore) => {
    const listed = from.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
    return new Set(
      (listed.items[0]!.reviewSections ?? []).flatMap(({ heading, sources }) =>
        sources.map(({ sourceSessionId }) => `${heading}|${sourceSessionId}`),
      ),
    );
  };
  const reminders = (view?: "suppressed") => {
    const result = store.getAttention({
      projectId: project.id,
      kind: "knowledge_page",
      ...(view ? { view } : {}),
      limit: 50,
    });
    if (result.outcome !== "attention") throw new Error(result.outcome);
    return shownReminders(result.items);
  };
  const hide = () => {
    const item = reminders()[0];
    if (!item) return;
    tick();
    store.updateAttentionPreference({
      projectId: project.id,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference!.revision,
      action: "hide",
    });
    counts.hidden += 1;
  };
  /** A computer that imports the project names at least what this one does. */
  const exported = () => {
    tick();
    const bundle = store.exportProjectData({ projectIds: [project.id] });
    other.importProjectData({ bundle, strategy: "newer-wins" });
    other.updateProject(project.id, { status: "tracked" });
    const there = namedBy(other);
    expect([seed, [...namedBy(store)].filter((mark) => !there.has(mark))]).toEqual([seed, []]);
    counts.exports += 1;
  };
  const exportAt = random(STEPS);

  tick();
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const first = [section("Hive 0"), section("Hive 1"), section("Hive 2")];
  save(read(false), true, first);

  for (let step = 0; step < STEPS; step += 1) {
    const action = random(10);
    if (action < 3) {
      const id = sources[random(4)]!;
      order += 1;
      corrected.set(id, order);
      tick();
      const result = store.updateSessionSummary({ sessionId: id, idempotencyKey: key(), summary: key() });
      expect(result.outcome).toBe("summary_updated");
      for (const one of page) if (one.cite.includes(id)) one.unread.add(id);
    } else if (action < 5) {
      tokens.push(read(random(4) > 0));
    } else if (action < 9) {
      const token =
        tokens.length > 0 && random(4) > 0
          ? tokens[tokens.length - 1 - random(Math.min(2, tokens.length))]!
          : read(random(2) > 0);
      if (random(2) === 0) {
        const heading = random(4) === 0 ? `Hive ${3 + random(2)}` : page[random(page.length)]!.heading;
        if (!page.some((one) => one.heading === heading)) counts.added += 1;
        save(token, false, [section(heading)]);
      } else {
        const kept = [...page].sort(() => random(3) - 1);
        save(
          token,
          true,
          kept.map((one) => {
            // Two sections of one name, which neither then has as its predecessor.
            if (random(8) === 0) {
              counts.twins += 1;
              return section(kept[random(kept.length)]!.heading);
            }
            if (random(6) !== 0) return section(one.heading);
            counts.renames += 1;
            return section(`Name ${(names += 1)}`);
          }),
        );
      }
    } else if (page.every((one) => !shared(page, one.heading))) {
      // A Web edit keeps no time for two sections of one name, which names more than was left unread.
      const next = page.map((one) => section(one.heading));
      const listed = store.listKnowledgePages({ projectRoot });
      if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
      tick();
      store.updateKnowledgePage({ pageId: listed.items[0]!.id, baseVersion: version, sections: next.map(sent) });
      page = next;
      version += 1;
      tokens = tokens.slice(-2);
    }
    const named = namedBy(store);
    const truth = page.flatMap((one) => [...one.unread].map((id) => `${one.heading}|${id}`));
    expect([seed, step, [...named].sort()]).toEqual([seed, step, [...new Set(truth)].sort()]);
    if (truth.length > 0) expect(reminders().length + reminders("suppressed").length).toBeGreaterThan(0);
    if (random(5) === 0) hide();
    if (step === exportAt) exported();
  }
  return counts;
}

describe("a write counts only what its read showed", () => {
  it(`names exactly the unread sources over ${HISTORIES} histories`, { timeout: 600_000 }, () => {
    const directory = makeTemporaryDirectory("wi-read-shown-");
    const store = new WorkIntelligenceStore(":memory:");
    buildProjections(store);
    const other = new WorkIntelligenceStore(":memory:");
    const total = { conflicts: 0, focused: 0, blindWrites: 0, renames: 0, added: 0, twins: 0, hidden: 0, exports: 0 };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (let seed = 1; seed <= HISTORIES; seed += 1) {
        const projectRoot = join(directory, `apiary-${seed}`);
        mkdirSync(projectRoot);
        const counts = history(store, other, projectRoot, seed);
        for (const name of Object.keys(total) as Array<keyof typeof total>) total[name] += counts[name];
      }
    } finally {
      vi.useRealTimers();
      store.close();
      other.close();
      rmSync(directory, { recursive: true, force: true });
    }
    // Not vacuous: every path the model covers was taken.
    for (const count of Object.values(total)) expect(count).toBeGreaterThan(20);
  });
});
