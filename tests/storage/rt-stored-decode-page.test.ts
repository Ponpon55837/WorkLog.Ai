/*
 * A page from before pages had a stored basis, written again while a text it depends on cannot be read. A read lists no
 * passed Session of such a page, so the write has judged none; the whole world, which differs in that text alone, is the
 * judge. `it.fails` holds a finding.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { holdClock, PageComputer, SLUG, tick } from "../helpers/page-request-world.js";

const OLDEST = 46;
const DAMAGES = {
  "the page's sections": "UPDATE knowledge_pages SET sections_json = '[1'",
  "the files of its source": "UPDATE sessions SET changed_files_json = '[' WHERE title = 'cited'",
} as const;
const REPAIR = `UPDATE sessions SET changed_files_json = '["src/a.ts"]' WHERE title = 'cited'`;

beforeEach(holdClock);

/** Whether the work on `src/b.ts`, which the page has passed, is ever listed once the page cites other such work. */
function isListed(schema: number | undefined, damage?: keyof typeof DAMAGES): boolean {
  let a = PageComputer.withProject();
  const ids = new Map<string, string>();
  const finish = (title: string, file: string, minutes: number) => {
    tick();
    const saved = a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: title,
      title,
      summary: "Fictional summary.",
      changedFiles: [file],
      completedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    ids.set(title, saved.session.id);
  };
  const sections = (title: string) => [
    { heading: "Rules", content: `As ${title} says.`, sourceSessionIds: [ids.get(title)!] },
  ];
  const look = () => {
    tick();
    const read = a.read();
    if (!("sessions" in read)) throw new Error("Expected a whole read.");
    return read;
  };
  const mark = () => {
    const { reviewToken, sessions } = look();
    const last = sessions.at(-1)?.id;
    const through = last === undefined ? {} : { throughSessionId: last };
    a.store.markKnowledgePageChecked({ projectRoot: a.root, slug: SLUG, reviewToken, ...through });
  };
  finish("cited", "src/a.ts", 50);
  a.request();
  a.save(look().reviewToken, undefined, sections("cited"));
  mark();
  for (const [title, minutes] of [
    ["passed", 40],
    ["next", 30],
  ] as const) {
    finish(title, "src/b.ts", minutes);
    mark();
  }
  if (schema !== undefined) a = a.upgraded(a.olderFile(schema));
  const db = a.store.databaseHandle;
  if (damage) expect(db.prepare(DAMAGES[damage]).run().changes).toBe(1);

  const read = look();
  const wasListed = () =>
    look().sessions.some(({ id, reasons }) => id === ids.get("passed") && (reasons?.length ?? 0) > 0);
  const early = wasListed();
  expect(a.save(read.reviewToken, undefined, sections("next")).outcome).toBe("knowledge_page_saved");
  db.exec(REPAIR);
  return early || wasListed();
}

describe("passed work that the new sources of a page make related", () => {
  it.each([OLDEST, undefined])("is listed where every text can be read (schema %s)", (schema) => {
    expect(isListed(schema)).toBe(true);
  });

  it.each(Object.keys(DAMAGES) as (keyof typeof DAMAGES)[])("is listed by a page with a basis beside %s", (damage) => {
    expect(isListed(undefined, damage)).toBe(true);
  });

  it.fails.each(Object.keys(DAMAGES) as (keyof typeof DAMAGES)[])(
    "R4-H10: is taken for seen though no read listed it, of a page without a basis beside %s",
    (damage) => {
      expect(isListed(OLDEST, damage)).toBe(true);
    },
  );
});
