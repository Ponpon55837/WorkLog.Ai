// A block hidden in a title on one computer is in no history another computer keeps of that title. Synthetic data only.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ExchangedRecord, type Computer } from "../helpers/exchanged-record.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { everyProject } from "../helpers/every-project.js";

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
    ...(JSON.stringify(on.store.exportProjectData(everyProject(on.store))).includes(SECRET) ? ["export"] : []),
    ...(JSON.stringify(on.store.search(SECRET)).includes(SECRET) ? ["search"] : []),
  ];
}

/** What the title history of a computer tells, the entry of the write or of the import alike. */
const titleHistory = (made: ExchangedRecord, on: Computer) =>
  made
    .detail(on)
    .events.filter(({ details }) => details?.field === "title")
    .map(({ details }) => [details!.previous, details!.next]);

const titleNote = (made: ExchangedRecord, on: Computer) => made.importNotes(on).find(({ field }) => field === "title");

describe("a block hidden on the other computer", () => {
  it.each(IMPORT_PATHS)("is nowhere on either computer once each took the other's file (%s)", (path) => {
    const { made, one, two } = world();
    made.finish(one, { title: `Deploy ${BLOCK} here` });
    expect(shownIn(made, one)).toEqual(expect.arrayContaining(["sessions", "export", "search"]));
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
    ["two tags never opened", `Old a</private> ${SECRET}</private> end`, "New", `${HIDDEN} end`],
    ["a block in other letters", `Old ${BLOCK}`, `New ${BLOCK.toLowerCase()}`, `Old ${HIDDEN}`],
    ["a block the title shows in a larger one", `Old ${BLOCK}`, `New <private>a ${BLOCK} b</private>`, `Old ${BLOCK}`],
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

describe("a block in the corrections of a title made on this computer", () => {
  const SHOWN = "<private>numbat</private>";

  /** One computer titled the start record twice and the other took it. */
  function correctedTwice() {
    const { made, one, two } = world();
    made.retitle(one, `Deploy ${BLOCK} ${SHOWN} here`);
    made.retitle(one, `Deploy ${BLOCK} ${SHOWN} again`);
    made.take(two, one);
    return { made, one, two };
  }

  const hidden = (word: string) => `Deploy ${HIDDEN} ${SHOWN} ${word}`;

  it.each(IMPORT_PATHS)("is nowhere after the import, nor once the record is completed in place (%s)", (path) => {
    const { made, one, two } = correctedTwice();
    made.finish(two, { title: `Ship ${BLOCK} later`, inProgress: true, hide: true });
    made.retitle(two, `Ship ${SHOWN} later`);
    made.take(one, two, path);
    expect(shownIn(made, one)).toEqual([]);
    expect(titleHistory(made, one)).toEqual(
      expect.arrayContaining([
        ["Start", hidden("here")],
        [hidden("here"), hidden("again")],
      ]),
    );
    made.finish(one, { title: "Done" });
    expect(shownIn(made, one)).toEqual([]);
    expect(titleHistory(made, one)).toContainEqual([hidden("here"), hidden("again")]);
  });

  it.each(IMPORT_PATHS)("is hidden in every entry by a file that brings a title and no event (%s)", (path) => {
    const { made, one, two } = correctedTwice();
    made.retitle(two, "Later");
    const file = two.store.exportProjectData(everyProject(two.store));
    file.tables.work_events = [];
    importThrough(path, one.store, file, { strategy: "newer-wins" });
    expect(made.session(one).title).toBe("Later");
    expect(shownIn(made, one)).toEqual([]);
    expect(titleHistory(made, one)).toEqual([
      ["Start", `Deploy ${HIDDEN} ${HIDDEN} here`],
      [`Deploy ${HIDDEN} ${HIDDEN} here`, `Deploy ${HIDDEN} ${HIDDEN} again`],
    ]);
  });

  it.each(IMPORT_PATHS)("leaves two entries, not a third for the title the import replaced (%s)", (path) => {
    const { made, one, two } = world();
    made.retitle(one, `Deploy ${BLOCK} here`);
    made.retitle(two, "Later");
    made.take(one, two, path);
    expect(titleHistory(made, one)).toEqual([
      ["Start", `Deploy ${HIDDEN} here`],
      ["Start", "Later"],
    ]);
  });

  it("stays as it was worded while the title is only worded anew here and nothing is imported", () => {
    const { made, one } = correctedTwice();
    made.retitle(one, "Later");
    made.finish(one, { title: "Done" });
    expect(titleHistory(made, one)).toEqual(
      expect.arrayContaining([
        ["Start", `Deploy ${BLOCK} ${SHOWN} here`],
        [`Deploy ${BLOCK} ${SHOWN} here`, `Deploy ${BLOCK} ${SHOWN} again`],
        [`Deploy ${BLOCK} ${SHOWN} again`, "Later"],
      ]),
    );
  });

  it("stays in an event an Agent of this computer sent, byte for byte", () => {
    const { made, one, two } = correctedTwice();
    const said = `{ "field": "title",  "previous": "Said ${BLOCK}" }`;
    one.db
      .prepare(
        `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
         VALUES ('said', ?, 'note', 'Synthetic.', ?, ?, NULL)`,
      )
      .run(made.sessionId, said, made.time());
    made.retitle(two, "Later");
    made.take(one, two);
    expect(one.db.prepare("SELECT details_json, origin FROM work_events WHERE id = 'said'").get()).toEqual({
      details_json: said,
      origin: null,
    });
    expect(JSON.stringify(titleHistory(made, one).filter(([, next]) => next !== undefined))).not.toContain(SECRET);
  });
});
