import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { KnowledgePageSection } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * Random histories of focused and full reads, saves of one or all sections, refused saves retried, saves from receipts,
 * renamed, reordered and added sections, new and differing citations, Web edits and corrected sources (#659), against
 * what each write really read. `B` are the sections the writer was not shown, `π` the predecessor of σ′:
 *
 *   unread(σ′, s) ⟺ s corrected after the read began
 *                 ∨ (π cites s ? π ∈ B ∧ unread(π, s) : ∃τ ∈ B citing s : unread(τ, s))
 *
 * After every step the sources named are exactly the unread ones.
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
  /** The page as the read found it, to tell what another write changed. */
  seen: Map<string, string>;
}

const fingerprint = (section: Section) => JSON.stringify([section.content, section.cite]);

function history(store: WorkIntelligenceStore, projectRoot: string, seed: number) {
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
  const counts = { conflicts: 0, receipts: 0, focused: 0, blindWrites: 0, renames: 0, added: 0 };

  const cite = () => [...new Set([sources[random(4)]!, sources[random(4)]!])];
  const section = (heading: string): Section => ({ heading, cite: cite(), content: key(), unread: new Set() });
  const sent = ({ heading, content, cite }: Section): KnowledgePageSection => ({
    heading,
    content,
    sourceSessionIds: cite,
  });

  const after = () => new Map(page.map((one) => [one.heading, fingerprint(one)]));
  const read = (focused: boolean): Token => {
    const headings = focused ? page.map((one) => one.heading).filter(() => random(2) === 0) : undefined;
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
      seen: after(),
    };
  };

  /** What a write of `written` from `token` leaves unread in it. */
  const judge = (token: Token, written: Section): Set<string> => {
    const previous = page.find((one) => one.heading === written.heading);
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
    const result = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key(),
      reviewToken: token.text,
      ...(whole ? { sections } : { upsertSections: sections }),
    });
    if (result.outcome === "version_conflict") {
      expect(token.version).toBeLessThan(version);
      counts.conflicts += 1;
      const changed = page.filter((one) => token.seen.get(one.heading) !== fingerprint(one)).map((one) => one.heading);
      const blind = new Set([...token.blind, ...changed]);
      save({ text: result.reviewToken!, start: token.start, blind, version, seen: after() }, whole, written);
      return;
    }
    if (result.outcome !== "knowledge_page_saved") throw new Error(`${seed}: ${result.outcome}`);
    const next = written.map((one) => ({ ...one, unread: judge(token, one) }));
    // What a write leaves unread from before its read is what its own writer never saw.
    const unseen = next
      .filter((one) => [...one.unread].some((id) => (corrected.get(id) ?? 0) <= token.start))
      .map((one) => one.heading);
    if (unseen.length > 0) counts.blindWrites += 1;
    page = whole
      ? next
      : [
          ...page.map((one) => next.find((other) => other.heading === one.heading) ?? one),
          ...next.filter((one) => !page.some((other) => other.heading === one.heading)),
        ];
    version += 1;
    if (!whole && result.reviewToken) {
      const names = new Set(written.map((one) => one.heading));
      const blind = new Set([...[...token.blind].filter((heading) => !names.has(heading)), ...unseen]);
      tokens.push({ text: result.reviewToken, start: token.start, blind, version, seen: after() });
      counts.receipts += 1;
    }
  };

  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const first = [section("Hive 0"), section("Hive 1"), section("Hive 2")];
  save(read(false), true, first);

  for (let step = 0; step < STEPS; step += 1) {
    const action = random(10);
    if (action < 3) {
      const id = sources[random(4)]!;
      order += 1;
      corrected.set(id, order);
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
            if (random(6) !== 0) return section(one.heading);
            counts.renames += 1;
            return section(`Name ${(names += 1)}`);
          }),
        );
      }
    } else {
      const next = page.map((one) => section(one.heading));
      const listed = store.listKnowledgePages({ projectRoot });
      if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
      store.updateKnowledgePage({ pageId: listed.items[0]!.id, baseVersion: version, sections: next.map(sent) });
      page = next;
      version += 1;
      tokens = tokens.slice(-2);
    }
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
    const named = new Set(
      (listed.items[0]!.reviewSections ?? []).flatMap(({ heading, sources }) =>
        sources.map(({ sourceSessionId }) => `${heading}|${sourceSessionId}`),
      ),
    );
    const truth = page.flatMap((one) => [...one.unread].map((id) => `${one.heading}|${id}`));
    expect([seed, step, [...named].sort()]).toEqual([seed, step, truth.sort()]);
  }
  return counts;
}

describe("a write counts only what its read showed", () => {
  it(`names exactly the unread sources over ${HISTORIES} histories`, { timeout: 600_000 }, () => {
    const directory = mkdtempSync(join(tmpdir(), "wi-read-shown-"));
    const store = new WorkIntelligenceStore(":memory:");
    const total = { conflicts: 0, receipts: 0, focused: 0, blindWrites: 0, renames: 0, added: 0 };
    try {
      for (let seed = 1; seed <= HISTORIES; seed += 1) {
        const projectRoot = join(directory, `apiary-${seed}`);
        mkdirSync(projectRoot);
        const counts = history(store, projectRoot, seed);
        for (const name of Object.keys(total) as Array<keyof typeof total>) total[name] += counts[name];
      }
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
    // Not vacuous: every path the model covers was taken.
    for (const count of Object.values(total)) expect(count).toBeGreaterThan(20);
  });
});
