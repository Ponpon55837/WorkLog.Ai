// The history an import left stays when the start record it belongs to is completed in place. Synthetic data only.
import { afterEach, describe, expect, it } from "vitest";
import { ExchangedRecord, type Computer } from "../helpers/exchanged-record.js";
import { IMPORT_PATHS } from "../helpers/import-paths.js";

const COMMIT = { one: "a1".repeat(20), two: "b2".repeat(20) };

const worlds: ExchangedRecord[] = [];
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});
function world() {
  const made = new ExchangedRecord(["one", "two"]);
  worlds.push(made);
  const [one, two] = made.computers as [Computer, Computer];
  return { made, one, two };
}

describe("a start record completed in place", () => {
  it.each(IMPORT_PATHS)("keeps every value an import replaced before (%s)", (path) => {
    const { made, one, two } = world();
    made.finish(one, { title: "Title of one", inProgress: true, commitSha: COMMIT.one, branch: "branch-one" });
    made.finish(two, { title: "Title of two", inProgress: true, commitSha: COMMIT.two, branch: "branch-two" });
    made.take(one, two, path);
    const notes = made.importNotes(one);
    expect(notes.map(({ field }) => field)).toEqual(expect.arrayContaining(["title", "startedAt", "git"]));
    made.finish(one, { title: "Done", commitSha: "c3".repeat(20), branch: "branch-one" });
    expect(made.importNotes(one)).toEqual(notes);
  });

  it("is history only by what an event holds and who wrote it", () => {
    const { made, one } = world();
    const add = one.db.prepare(
      `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
       VALUES (?, ?, 'note', 'Synthetic.', ?, ?, ?)`,
    );
    const events: Array<[string, string | null, string | null]> = [
      ["kept: the server's", '{"field":"title","previous":"a"}', "server"],
      ["kept: a file's", '{"field":"title","previous":"a"}', "unverified"],
      ["kept: an empty value", '{"field":"startedAt","previous":null}', "unverified"],
      ["kept: a field of a later version", '{"field":"later","previous":["a"]}', "unverified"],
      ["replaced: an Agent's", '{"field":"title","previous":"a"}', null],
      ["replaced: no value", '{"field":"title","next":"a"}', "server"],
      ["replaced: no field", '{"next":"a"}', "unverified"],
      ["replaced: no details", null, "unverified"],
      ["replaced: no JSON", '{"previous":', "unverified"],
      ["replaced: no object", '["previous"]', "unverified"],
    ];
    for (const [id, details, origin] of events) add.run(id, made.sessionId, details, made.time(), origin);
    made.finish(one, { title: "Done" });
    const left = one.db.prepare("SELECT id FROM work_events WHERE id LIKE '%: %' ORDER BY id").all();
    expect(left.map(({ id }) => id)).toEqual(
      events
        .map(([id]) => id)
        .filter((id) => id.startsWith("kept"))
        .sort(),
    );
  });
});
