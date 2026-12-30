// What the key of a finalize means after an import brought in records of other computers (#659).
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FinalizeSessionResult, ProjectDataExport } from "../../packages/core/src/index.js";
import { at } from "../helpers/repro-fixture.js";
import {
  bringIn,
  deleteForGood,
  exportOf,
  finalizedId,
  finalizeUnderKey,
  firstComputer,
  KEY,
  nextComputer,
  partsOf,
  record,
  start,
  summaries,
  type Computer,
} from "../helpers/two-computers.js";

const address = (id: string) => `record:${id}`;

function pair(): [Computer, Computer] {
  const a = firstComputer();
  return [a, nextComputer(a)];
}

function asked(result: FinalizeSessionResult) {
  if (result.outcome !== "idempotency_conflict") throw new Error(result.outcome);
  return { cause: result.cause, ...result.candidates };
}

const keysOf = (on: Computer, id: string) =>
  on.f.db
    .prepare("SELECT idempotency_key AS key, first_idempotency_key AS first FROM sessions WHERE id = ?")
    .get(id) as object;

/** The file with `count` more copies of one Session, each a record of its own under the same key. */
function withCopies(bundle: ProjectDataExport, id: string, count: number): ProjectDataExport {
  const row = bundle.tables.sessions.find((session) => session.id === id)!;
  const copies = Array.from({ length: count }, (_, at) => ({
    ...row,
    id: randomUUID(),
    title: `Copy ${at}`,
    completed_at: `2026-02-0${at + 1}T00:00:00.000Z`,
  }));
  return { ...bundle, tables: { ...bundle.tables, sessions: [...bundle.tables.sessions, ...copies] } };
}

describe("a call sent again", () => {
  it("answers its own record on each computer, whatever came in between", () => {
    const [a, b] = pair();
    const idA = record(a, "one");
    const idB = record(b, "two");
    for (const [from, into] of [
      [a, b],
      [b, a],
      [a, b],
    ] as const) {
      expect(bringIn(into, exportOf(from)).conflictGroups).toEqual([]);
      expect(finalizeUnderKey(a, "one")).toMatchObject({ duplicate: true, session: { id: idA } });
      expect(finalizeUnderKey(b, "two")).toMatchObject({ duplicate: true, session: { id: idB } });
    }
    expect(summaries(a)).toEqual({ [idA]: "Summary one.", [idB]: "Summary two." });
    expect(summaries(b)).toEqual(summaries(a));
  });

  it("answers the start record it made, though another computer's stands beside it", () => {
    const [a, b] = pair();
    start(a, "one");
    const own = start(b, "two");
    bringIn(b, exportOf(a));
    expect(finalizeUnderKey(b, "two", "in_progress")).toMatchObject({ duplicate: true, session: { id: own } });
  });
});

describe("a key only another computer used", () => {
  it.each(["passed", "in_progress"] as const)(
    "is a question for another work, sent as %s; nothing is written",
    (status) => {
      const [a, b] = pair();
      const started = start(a, "one");
      bringIn(b, exportOf(a));
      const before = partsOf(b, started);

      const answer = finalizeUnderKey(b, "two", status);
      expect(asked(answer)).toEqual({
        cause: "which_record",
        total: 1,
        deleted: 0,
        items: [
          {
            sessionId: started,
            idempotencyKey: address(started),
            title: "Title one",
            summary: "Summary one.",
            completedAt: at(2),
            inProgress: true,
            madeHere: false,
            checkout: "unknown",
          },
        ],
      });
      expect(summaries(b)).toEqual({ [started]: "Summary one." });
      expect(partsOf(b, started)).toEqual(before);

      const other = finalizedId(finalizeUnderKey(b, "two", status, "another-key"));
      expect(summaries(b)).toEqual({ [started]: "Summary one.", [other]: "Summary two." });
    },
  );

  it("names the record by its address, which completes it here and brings it home complete", () => {
    const [a, b] = pair();
    const started = start(a, "one");
    bringIn(b, exportOf(a));

    expect(finalizedId(finalizeUnderKey(b, "one, finished", "passed", address(started)))).toBe(started);
    for (const key of [address(started), KEY]) {
      expect(finalizeUnderKey(b, "one, finished", "passed", key)).toMatchObject({ duplicate: true });
    }
    bringIn(a, exportOf(b));
    expect(summaries(a)).toEqual({ [started]: "Summary one, finished." });
    expect(keysOf(a, started)).toEqual({ key: KEY, first: null });
  });

  it("is a question once more beside this computer's own start record, which its address completes", () => {
    const [a, b] = pair();
    const theirs = record(a, "one");
    const own = start(b, "two");
    bringIn(b, exportOf(a));

    const question = asked(finalizeUnderKey(b, "two, finished"));
    expect(question).toMatchObject({ cause: "which_record", total: 2 });
    expect(question.items?.map(({ sessionId, madeHere }) => [sessionId, madeHere])).toEqual([
      [own, true],
      [theirs, false],
    ]);
    expect(finalizedId(finalizeUnderKey(b, "two, finished", "passed", address(own)))).toBe(own);
    expect(summaries(b)).toEqual({ [theirs]: "Summary one.", [own]: "Summary two, finished." });
  });

  it.each([
    [0, 1],
    [1, 0],
  ] as const)("asks on a third computer whichever file came first (%i, %i)", (first, second) => {
    const [a, b] = pair();
    const c = nextComputer(a);
    const ids = [start(a, "one"), start(b, "two")];
    for (const from of [first, second]) bringIn(c, exportOf([a, b][from]!));
    const { cause, total, items } = asked(finalizeUnderKey(c, "one, finished"));
    expect([cause, total, items?.map(({ sessionId }) => sessionId).sort()]).toEqual(["which_record", 2, ids.sort()]);
  });
});

describe("the candidates of a question", () => {
  it("are five at most with the exact total, the latest first, and of the call's project alone", () => {
    const [a, b] = pair();
    const id = record(a, "one");
    const elsewhere = { ...a, ...a.f.project("elsewhere") };
    a.f.store.finalizeSession({
      projectRoot: elsewhere.root,
      idempotencyKey: "issue-42 elsewhere",
      title: "Not of this project",
      summary: "Not of this project.",
    });
    const file = withCopies(exportOf(a, true), id, 8);
    for (const row of file.tables.sessions) if (row.title === "Not of this project") row.idempotency_key = KEY;
    expect(bringIn(b, file).conflictGroups).toEqual([]);

    const { total, items } = asked(finalizeUnderKey(b, "two"));
    expect(total).toBe(9);
    expect(items?.map(({ title }) => title)).toEqual(["Copy 7", "Copy 6", "Copy 5", "Copy 4", "Copy 3"]);
  });
});

describe("the address of a record", () => {
  it("makes no record where its file has not come, and says so", () => {
    const [a, b] = pair();
    const id = record(a, "one");
    expect(asked(finalizeUnderKey(b, "one", "passed", address(id)))).toEqual({ cause: "record_not_here" });
    expect(asked(finalizeUnderKey(b, "one", "passed", "record:my own key"))).toEqual({ cause: "record_not_here" });
    expect(summaries(b)).toEqual({});
  });

  it("says that the record was deleted", () => {
    const [a] = pair();
    const id = record(a, "one");
    deleteForGood(a, id);
    expect(asked(finalizeUnderKey(a, "one", "passed", address(id)))).toEqual({ cause: "record_deleted" });
    expect(summaries(a)).toEqual({});
  });

  it("tells nothing of another project's record", () => {
    const [a] = pair();
    const id = record(a, "one");
    const other = { ...a, ...a.f.project("elsewhere") };
    expect(asked(finalizeUnderKey(other, "one", "passed", address(id)))).toEqual({ cause: "record_not_here" });
  });
});

describe("a key of a record deleted for good", () => {
  it("does not make that work anew, on the computer that made it and on one that took it from a file", () => {
    const [a, b] = pair();
    const id = record(a, "one");
    bringIn(b, exportOf(a));
    for (const on of [a, b]) {
      deleteForGood(on, id);
      expect(asked(finalizeUnderKey(on, "one"))).toEqual({ cause: "record_deleted" });
      expect(summaries(on)).toEqual({});
      expect(finalizeUnderKey(on, "two", "passed", "another-key")).toMatchObject({ outcome: "finalized" });
    }
  });

  it("is a question beside a record that is left, and the call of that record still is not", () => {
    const [a, b] = pair();
    const own = record(a, "one");
    const theirs = record(b, "two");
    bringIn(a, exportOf(b));
    deleteForGood(a, theirs);

    expect(finalizeUnderKey(a, "one")).toMatchObject({ duplicate: true, session: { id: own } });
    const question = asked(finalizeUnderKey(a, "two"));
    expect(question).toMatchObject({ cause: "which_record", total: 1, deleted: 1, items: [{ sessionId: own }] });
    expect(summaries(a)).toEqual({ [own]: "Summary one." });
  });

  it("stays taken when a file puts the deleted project back, for the records deleted before it alone", () => {
    const [a, b] = pair();
    const id = record(a, "one");
    const kept = finalizedId(finalizeUnderKey(a, "two", "passed", "another-key"));
    bringIn(b, exportOf(a));
    deleteForGood(a, id);
    a.f.store.deleteProject(a.id, a.f.store.listProjects().find((project) => project.id === a.id)!.name);
    a.f.store.importProjectData({
      bundle: exportOf(b),
      strategy: "newer-wins",
      takeBack: [a.id],
      remap: [{ from: b.root, to: a.root }],
    });
    a.f.store.updateProject(a.id, { status: "tracked" });

    expect(summaries(a)).toEqual({ [kept]: "Summary two." });
    expect(asked(finalizeUnderKey(a, "one"))).toEqual({ cause: "record_deleted" });
    expect(asked(finalizeUnderKey(a, "two", "passed", "another-key"))).toMatchObject({
      cause: "which_record",
      total: 1,
      deleted: 0,
    });
  });
});

describe("the key a file carries", () => {
  it("is the one the record was made under, through a computer in between", () => {
    const [a, b] = pair();
    const id = record(a, "one");
    bringIn(b, exportOf(a));
    expect(keysOf(b, id)).toEqual({ key: address(id), first: KEY });
    const file = exportOf(b);
    expect(file.tables.sessions.find((row) => row.id === id)).toEqual(
      expect.objectContaining({ idempotency_key: KEY }),
    );
    expect(file.tables.sessions[0]).not.toHaveProperty("first_idempotency_key");

    const c = nextComputer(b);
    expect(keysOf(c, id)).toEqual({ key: address(id), first: KEY });
    bringIn(a, file);
    expect(keysOf(a, id)).toEqual({ key: KEY, first: null });
  });
});

describe("one handoff file on two computers", () => {
  const HANDOFF = ".openspec/handoffs/one.md";
  const write = (on: Computer, text: string) => {
    mkdirSync(join(on.root, ".openspec/handoffs"), { recursive: true });
    writeFileSync(
      join(on.root, HANDOFF),
      `# Fictional handoff\n\nStatus: completed\nDate: 2026-01-01\n\n## Summary\n\n${text}\n`,
    );
  };
  const apply = (on: Computer) => on.f.store.importHandoffs({ projectRoot: on.root, sourcePaths: [HANDOFF] });
  const importedId = (on: Computer, text: string) => {
    write(on, text);
    const applied = apply(on);
    if (applied.outcome !== "imported" || !applied.imported[0]) throw new Error(JSON.stringify(applied));
    return applied.imported[0].id;
  };
  const offered = (on: Computer) => {
    const preview = on.f.store.previewHandoffImport({ projectRoot: on.root });
    if (preview.outcome !== "preview") throw new Error(preview.outcome);
    return preview.items.map(({ decision, existingSessionId }) => [decision, existingSessionId]);
  };

  it("leaves a record for each, and each computer shows its own as imported", () => {
    const [a, b] = pair();
    const idA = importedId(a, "Done.");
    const idB = importedId(b, "Done.");
    bringIn(a, exportOf(b));
    bringIn(b, exportOf(a));
    expect(Object.keys(summaries(a)).sort()).toEqual([idA, idB].sort());
    expect(offered(a)).toEqual([["already_imported", idA]]);
    expect(offered(b)).toEqual([["already_imported", idB]]);
  });

  it("is already imported where only the other computer's record is, also when that comes after the preview", () => {
    const [a, b] = pair();
    const idA = importedId(a, "Done.");
    write(b, "Done.");
    const input = { projectRoot: b.root, sourcePaths: [HANDOFF] };
    const observed = b.f.store.observeHandoffImport(input);
    bringIn(b, exportOf(a));

    expect(offered(b)).toEqual([["already_imported", idA]]);
    const skipped = [expect.objectContaining({ decision: "already_imported", existingSessionId: idA })];
    expect(b.f.store.importHandoffs(input, observed)).toMatchObject({ imported: [], failures: [], skipped });
    expect(apply(b)).toMatchObject({ imported: [], failures: [], skipped });
    expect(Object.keys(summaries(b))).toEqual([idA]);
  });

  it("does not come back after its record was deleted for good, also when that comes after the preview", () => {
    const [a] = pair();
    const id = importedId(a, "Done.");
    a.f.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional reason." });
    const input = { projectRoot: a.root, sourcePaths: [HANDOFF] };
    a.f.store.deleteSession(id);

    expect(offered(a)).toEqual([["excluded", undefined]]);
    const skipped = [expect.objectContaining({ decision: "excluded", reason: "record_deleted" })];
    expect(a.f.store.importHandoffs(input)).toMatchObject({ imported: [], failures: [], skipped });
    expect(summaries(a)).toEqual({});
  });
});

describe("a request made under one key on each computer", () => {
  const requested = (on: Computer, text: string) => {
    on.f.store.finalizeSession({
      projectRoot: on.root,
      idempotencyKey: `own-${text}`,
      title: text,
      summary: `Summary ${text}.`,
      workSummary: {
        outcomes: [`Outcome ${text}`],
        scope: ["src"],
        decisions: [{ text: `Decision ${text}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    const made = on.f.store.createAgentReviewRequest({ projectId: on.id, idempotencyKey: KEY });
    if (made.outcome !== "agent_review_request") throw new Error(JSON.stringify(made));
    return made.request.id;
  };

  it("arrives as its address, so a call here is not answered with the other computer's", () => {
    const [a, b] = pair();
    const idA = requested(a, "one");
    a.f.store.cancelAgentReviewRequest(idA);
    bringIn(b, exportOf(a));
    const idB = requested(b, "two");
    const keys = b.f.db.prepare("SELECT id, idempotency_key AS key FROM agent_review_requests ORDER BY key").all();
    expect(keys).toEqual([
      { id: idB, key: KEY },
      { id: idA, key: address(idA) },
    ]);
  });

  it("is no change when it comes home from the other computer, under the key it was made with", () => {
    const [a, b] = pair();
    const id = requested(a, "one");
    bringIn(b, exportOf(a));
    const home = bringIn(a, exportOf(b));
    const tables = ["agent_review_requests", "agent_review_request_items"] as const;
    const written = [home.additions, home.updates, home.conflicts].map((counts) =>
      tables.map((table) => counts[table] ?? 0),
    );
    expect(written).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
    expect([home.keptLocal, home.skipped].map((counts) => counts.agent_review_requests ?? 0)).toEqual([1, 0]);
    expect(a.f.db.prepare("SELECT id, idempotency_key AS key FROM agent_review_requests").all()).toEqual([
      { id, key: KEY },
    ]);
  });
});
