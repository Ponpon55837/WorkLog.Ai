// A block hidden in a title on one computer is in no history another computer keeps of that title. Synthetic data only.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ExchangedRecord, type Computer } from "../helpers/exchanged-record.js";
import { IMPORT_PATHS } from "../helpers/import-paths.js";

const SECRET = "quokkaVaultPhrase";
const BLOCK = `<private>${SECRET}</private>`;
const HIDDEN = "[REDACTED:private_block]";

const worlds: ExchangedRecord[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});
function world(title?: string) {
  const made = new ExchangedRecord(["one", "two"], title);
  worlds.push(made);
  const [one, two] = made.computers as [Computer, Computer];
  return { made, one, two };
}

/** Every place of a computer that shows the text: its tables, its export, its search. */
function shownIn(made: ExchangedRecord, on: Computer): string[] {
  return [
    ...made.tablesHolding(on, SECRET),
    ...(JSON.stringify(on.store.exportProjectData({ type: "all" })).includes(SECRET) ? ["export"] : []),
    ...(JSON.stringify(on.store.search(SECRET)).includes(SECRET) ? ["search"] : []),
  ];
}

const titleNote = (made: ExchangedRecord, on: Computer) => made.importNotes(on).find(({ field }) => field === "title");

describe("a block hidden on the other computer", () => {
  it.each(IMPORT_PATHS)("is nowhere on either computer once each took the other's file (%s)", (path) => {
    const { made, one, two } = world();
    made.finish(one, { title: `Deploy ${BLOCK} here` });
    expect(shownIn(made, one)).toEqual(expect.arrayContaining(["sessions", "search_chunks", "export", "search"]));
    made.take(two, one, path);
    made.retitle(two, `Deploy ${BLOCK} there`, true);
    expect(shownIn(made, two)).toEqual([]);
    made.take(one, two, path);
    expect(made.session(one).title).toBe(`Deploy ${HIDDEN} there`);
    // The other computer's own note holds the title that was replaced, its block hidden there.
    expect(made.importNotes(one).filter(({ field }) => field === "title")).toMatchObject([{ previous: "Start" }]);
    expect(shownIn(made, one)).toEqual([]);
    made.take(two, one, path);
    for (const on of [one, two]) expect(shownIn(made, on), on.name).toEqual([]);
    expect(made.take(one, two, path).changed).toBe(false);
  });

  it("leaves the backup taken before the import as this computer was, the clear title in it", () => {
    const { made, one, two } = world();
    made.finish(one, { title: `Deploy ${BLOCK} here` });
    made.take(two, one);
    made.retitle(two, `Deploy ${BLOCK} there`, true);
    const { backupFileName } = made.take(one, two);
    expect(readdirSync(one.backups)).toContain(backupFileName);
    const backup = new DatabaseSync(join(one.backups, backupFileName!), { readOnly: true });
    expect(backup.prepare("SELECT title FROM sessions").all()).toEqual([{ title: `Deploy ${BLOCK} here` }]);
    backup.close();
  });

  it("is masked in the title that is kept, whose other words stay", () => {
    const { made, one, two } = world();
    made.finish(one, { title: `Deploy ${BLOCK} here` });
    made.finish(two, { title: `Ship ${BLOCK} there`, hide: true });
    made.take(one, two);
    expect(titleNote(made, one)).toMatchObject({ previous: `Deploy ${HIDDEN} here`, next: `Ship ${HIDDEN} there` });
    expect(shownIn(made, one)).toEqual([]);
  });

  it("is no replaced value of its own when nothing but the block changed", () => {
    const { made, one, two } = world();
    made.finish(one, { title: `Deploy ${BLOCK}` });
    made.finish(two, { title: `Deploy ${BLOCK}`, hide: true });
    made.take(one, two);
    expect(titleNote(made, one)).toBeUndefined();
  });

  it.each<[string, string, string, string]>([
    ["a block the title still shows", `Old ${BLOCK}`, `New ${BLOCK}`, `Old ${BLOCK}`],
    ["a tag the title still shows", "How a <private> tag", "Now a <private> tag", "How a <private> tag"],
    ["a block worded anew", `Old ${BLOCK}`, "New <private>other</private>", `Old ${HIDDEN}`],
    ["a block without its tags", `Old ${BLOCK}`, `New ${SECRET}`, `Old ${HIDDEN}`],
    ["a block never closed", `Old <private>${SECRET} end`, "New", `Old ${HIDDEN}`],
    ["a block never opened", `Old ${SECRET}</private> end`, "New", `${HIDDEN} end`],
    ["a block in one never closed", `Old <private>a ${BLOCK}`, `New <private>a ${HIDDEN}`, `Old ${HIDDEN}`],
    [
      "a block in another",
      `Old <private>a ${BLOCK} b</private>`,
      `New <private>a ${HIDDEN} b</private>`,
      `Old ${HIDDEN}`,
    ],
    [
      "one of two blocks",
      `Old ${BLOCK} <private>b</private>`,
      "New <private>b</private>",
      `Old ${HIDDEN} <private>b</private>`,
    ],
  ])("%s", (_name, before, after, kept) => {
    const { made, one, two } = world();
    made.finish(one, { title: before });
    made.finish(two, { title: after });
    made.take(one, two);
    expect(titleNote(made, one)?.previous).toBe(kept);
  });

  /** A note of an import shows the block, as the title of its day did. */
  function noted() {
    const { made, one, two } = world();
    made.finish(one, { title: `Deploy ${BLOCK} here` });
    made.finish(two, { title: `Ship ${BLOCK} there` });
    made.take(one, two);
    expect(titleNote(made, one)).toMatchObject({ previous: `Deploy ${BLOCK} here`, next: `Ship ${BLOCK} there` });
    return { made, one, two };
  }

  it.each(IMPORT_PATHS)("is hidden in the note an earlier import left here (%s)", (path) => {
    const { made, one, two } = noted();
    made.retitle(two, `Ship ${BLOCK} later`, true);
    made.take(one, two, path);
    expect(titleNote(made, one)).toMatchObject({ previous: `Deploy ${HIDDEN} here`, next: `Ship ${HIDDEN} there` });
    expect(shownIn(made, one)).toEqual([]);
  });

  it.each(IMPORT_PATHS)("does not come back with a note of the computer that still shows it (%s)", (path) => {
    const { made, one, two } = noted();
    made.retitle(two, `Ship ${BLOCK} later`, true);
    made.take(two, one, path);
    expect(titleNote(made, two)).toMatchObject({ previous: `Deploy ${HIDDEN} here`, next: `Ship ${HIDDEN} there` });
    expect(shownIn(made, two)).toEqual([]);
  });
});
