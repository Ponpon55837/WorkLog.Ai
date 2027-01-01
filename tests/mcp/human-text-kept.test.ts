// What a person wrote in a Session is found again after an Agent or an import replaces it, and the Agent is told.
import { describe, expect, it } from "vitest";
import {
  carry,
  editSession,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";
import { buildProjections } from "../helpers/build-projections.js";
import { countByTime } from "../helpers/row-versions.js";

const STARTED = { verification: { status: "in_progress" } };
const SECTIONS = ["outcomes", "scope", "decisions", "verification", "nextSteps"] as const;
const HUMAN = {
  title: "HUMAN title",
  summary: "HUMAN summary",
  workSummary: Object.fromEntries(SECTIONS.map((section) => [section, [`HUMAN ${section}`]])),
};
const TEXT_FIELDS = ["title", "summary", ...SECTIONS.map((section) => `workSummary.${section}`)];
const agentText = (word: string) =>
  workSummary(Object.fromEntries(SECTIONS.map((section) => [section, [`${word} ${section}`]])));

const finalize = async (c: EntryComputer, key: string, more: object = {}): Promise<Answered> => {
  tick();
  return c.agent("work_finalize_session", {
    projectRoot: c.root,
    idempotencyKey: key,
    title: `Work ${key}`,
    summary: `Synthetic work ${key}.`,
    changedFiles: [],
    verification: { status: "passed" },
    ...workSummary({}),
    ...more,
  });
};

const detail = async (c: EntryComputer, id: string) => c.person("GET", `/sessions/${id}`);
const kept = async (c: EntryComputer, id: string) =>
  (await detail(c, id)).events
    .filter(({ details }: Answered) => details?.previous !== undefined)
    .map(({ details }: Answered) => [details.field, details.previous, details.replacedBy]);
const fieldsOf = (receipt: Answered) => receipt.replaced?.items ?? [];
const namesOf = (receipt: Answered): string[] => fieldsOf(receipt).map(({ field }: Answered) => field);
const codesOf = (receipt: Answered) => (receipt.notes?.items ?? []).map(({ code }: Answered) => code);

describe("text a person wrote in a start record", () => {
  it("is kept and told, field by field, when the Agent completes the record, and told again by a repeat", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { ...STARTED, ...agentText("Start") })).session.id;
    await editSession(c, id, { ...HUMAN, verification: { status: "in_progress", summary: "HUMAN check" } });
    const receipt = await finalize(c, "work", agentText("Done"));

    expect(fieldsOf(receipt)).toEqual([...TEXT_FIELDS, "verification"].map((field) => ({ field })));
    expect(codesOf(receipt)).toContain("text_replaced");
    const events = await kept(c, id);
    for (const field of TEXT_FIELDS) {
      const word = `HUMAN ${field.replace("workSummary.", "")}`;
      expect(events).toContainEqual([field, field.includes(".") ? [word] : word, "agent"]);
    }
    expect((await detail(c, id)).verificationHistory).toContainEqual(
      expect.objectContaining({ previous: expect.objectContaining({ summary: "HUMAN check" }) }),
    );
    const again = await finalize(c, "work", agentText("Done"));
    expect(again.duplicate).toBe(true);
    expect(again.replaced).toEqual(receipt.replaced);
    expect(await kept(c, id)).toEqual(events);
    // Where the receipt sends the Agent, the text is there to read.
    const read = JSON.stringify(await c.agent("work_get_session", { sessionId: id }));
    for (const word of ["HUMAN title", "HUMAN summary", "HUMAN scope", "HUMAN check"]) expect(read).toContain(word);
    // What was replaced is not found by a search.
    expect(JSON.stringify(await c.agent("work_search", { projectRoot: c.root, query: "HUMAN summary" }))).not.toContain(
      id,
    );
  });

  it("keeps the step the person added open, and counts it", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { ...STARTED, ...workSummary({ nextSteps: ["Start step"] }) })).session.id;
    await editSession(c, id, { workSummary: { nextSteps: ["Start step", "HUMAN step"] } });
    const receipt = await finalize(c, "work", workSummary({ nextSteps: ["Later step"] }));
    expect(receipt.counts).toMatchObject({ held: 1, notNeeded: 1 });
    expect(codesOf(receipt)).toContain("held_by_user");
    const open = await c.person("GET", "/outstanding-items?status=pending");
    expect(open.items.map(({ text }: Answered) => text).sort()).toEqual(["HUMAN step", "Later step"]);
  });

  it("is not told where nobody but the Agent wrote, and nothing more is stored", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { ...STARTED, ...agentText("Start") })).session.id;
    const receipt = await finalize(c, "work", agentText("Done"));
    expect(receipt).not.toHaveProperty("replaced");
    expect(receipt).not.toHaveProperty("notes");
    expect(await kept(c, id)).toEqual([]);
  });

  it("is told only for the fields the person changed and the Agent changed again", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { ...STARTED, ...agentText("Start") })).session.id;
    await editSession(c, id, { summary: "HUMAN summary", workSummary: { scope: ["HUMAN scope"] } });
    const receipt = await finalize(c, "work", { ...agentText("Done"), summary: "HUMAN summary" });
    expect(fieldsOf(receipt)).toEqual([{ field: "workSummary.scope" }]);
    // The next write of the Agent replaces its own words.
    const patched = await c.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "patch",
      mode: "patch",
      workSummary: { scope: ["Agent scope"] },
    });
    expect(patched).not.toHaveProperty("replaced");
  });
});

describe("text a person wrote in a finished record", () => {
  const world = async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", agentText("Done"))).session.id;
    await editSession(c, id, { ...HUMAN, verification: { status: "failed", summary: "HUMAN check" } });
    return { c, id };
  };
  const summary = { summary: "Agent summary", idempotencyKey: "s" };
  const WRITES: Array<[string, object, string[], unknown]> = [
    ["work_update_session_title", { title: "Agent title" }, ["title"], "HUMAN title"],
    ["work_update_session_summary", summary, ["summary"], "HUMAN summary"],
    [
      "work_update_session_work_summary",
      { idempotencyKey: "w", mode: "patch", workSummary: { outcomes: ["Agent outcome"] } },
      ["workSummary.outcomes"],
      ["HUMAN outcomes"],
    ],
  ];

  it.each(WRITES)("is kept and told by %s, once", async (operation, input, fields, previous) => {
    const { c, id } = await world();
    tick();
    const receipt = await c.agent(operation, { sessionId: id, ...input });
    expect(fieldsOf(receipt)).toEqual(fields.map((field) => ({ field })));
    expect(codesOf(receipt)).toEqual(["text_replaced"]);
    const events = await kept(c, id);
    expect(events).toContainEqual([fields[0], previous, "agent"]);
    const again = await c.agent(operation, { sessionId: id, ...input });
    expect(await kept(c, id)).toEqual(events);
    if ("idempotencyKey" in input) expect(again.replaced).toEqual(receipt.replaced);
  });

  it("is told by a metadata update that replaces the verification", async () => {
    const { c, id } = await world();
    const receipt = await c.agent("work_update_session_metadata", {
      sessionId: id,
      verification: { status: "passed", summary: "Agent check" },
    });
    expect(fieldsOf(receipt)).toEqual([{ field: "verification" }]);
    expect((await detail(c, id)).verificationHistory).toContainEqual(
      expect.objectContaining({ previous: expect.objectContaining({ summary: "HUMAN check" }) }),
    );
  });

  it("is a person's verification when it came over the REST metadata, and is told when an Agent replaces it", async () => {
    const c = await entryComputer();
    const id = await c.finalize("work", { verification: { status: "passed", summary: "Agent check" } });
    const saved = await c.person("PATCH", `/sessions/${id}/metadata`, {
      verification: { status: "failed", summary: "HUMAN check" },
    });
    expect(saved.outcome, JSON.stringify(saved)).toBe("updated");
    const receipt = await c.agent("work_update_session_metadata", {
      sessionId: id,
      verification: { status: "passed", summary: "Agent check" },
    });
    expect(fieldsOf(receipt)).toEqual([{ field: "verification" }]);
    expect((await detail(c, id)).verificationHistory.map(({ source }: Answered) => source)).toContain("web");
  });

  it("is not told by a repeat of the first verification a Session has", async () => {
    const { c, id } = await world();
    c.store.databaseHandle.exec("UPDATE sessions SET verification_json = NULL");
    const verification = { status: "passed", summary: "Agent check" };
    for (const _sent of ["first", "again"])
      expect(await c.agent("work_update_session_metadata", { sessionId: id, verification })).not.toHaveProperty(
        "replaced",
      );
  });

  it("stays the person's where the Agent only adds to it, and is kept whole when the Agent replaces it", async () => {
    const { c, id } = await world();
    const before = await kept(c, id);
    const write = (idempotencyKey: string, more: object) =>
      c.agent("work_update_session_summary", { sessionId: id, idempotencyKey, ...more });
    expect(await write("add", { mode: "append", summary: "Agent words" })).not.toHaveProperty("replaced");
    expect(await kept(c, id)).toEqual(before);
    await write("all", { summary: "Agent summary" });
    expect(await kept(c, id)).toContainEqual(["summary", "HUMAN summary\n\nAgent words", "agent"]);
  });

  it("hides in the kept copy a private block that is hidden later", async () => {
    const { c, id } = await world();
    const block = "<private>synthetic quokka words</private>";
    await editSession(c, id, { summary: `HUMAN ${block}` });
    await c.agent("work_update_session_summary", { sessionId: id, idempotencyKey: "s", summary: "Agent summary" });
    expect(JSON.stringify(await kept(c, id))).toContain("quokka");
    const start = "Again ".length;
    await editSession(c, id, {
      summary: `Again ${block}`,
      privateBlocks: [{ field: "summary", start, end: start + block.length }],
    });
    expect(JSON.stringify(await detail(c, id))).not.toContain("quokka");
  });

  it("is kept once, whoever wrote it, when it is from before this version", async () => {
    const { c, id } = await world();
    c.store.databaseHandle.exec(
      "UPDATE sessions SET request_fingerprint = json_remove(request_fingerprint, '$.marks')",
    );
    const write = (key: string, text: string) =>
      c.agent("work_update_session_summary", { sessionId: id, idempotencyKey: key, summary: text });
    const receipt = await write("s", "Agent summary");
    expect(fieldsOf(receipt)).toEqual([{ field: "summary" }]);
    expect(await kept(c, id)).toContainEqual(["summary", "HUMAN summary", "agent"]);
    expect(await write("s2", "Agent summary again")).not.toHaveProperty("replaced");
  });
});

describe("text a person wrote on a computer that imports a newer file", () => {
  it("is kept, found again after more exchanges, and noted once", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", { ...STARTED, ...agentText("Start") })).session.id;
    await carry(one, two);
    await editSession(two, id, HUMAN);
    tick();
    await finalize(one, "work", agentText("Done"));
    countByTime(one.store, two.store);
    const bundle = await one.file();
    await carry(one, two);
    const events = await kept(two, id);
    for (const field of TEXT_FIELDS.slice(1)) {
      const word = `HUMAN ${field.replace("workSummary.", "")}`;
      expect(events).toContainEqual([field, field.includes(".") ? [word] : word, "import"]);
    }
    // The note of the person's own correction holds their title already.
    expect(JSON.stringify((await detail(two, id)).events)).toContain('"next":"HUMAN title"');
    const dump = () => JSON.stringify(two.store.databaseHandle.prepare("SELECT * FROM work_events ORDER BY id").all());
    const before = dump();
    const remap = [{ from: one.root, to: two.root }];
    await two.person("POST", "/import", { bundle, remap, strategy: "newer-wins" });
    expect(dump()).toBe(before);
    const renamed = await two.agent("work_update_session_title", { sessionId: id, title: "Agent title" });
    expect(fieldsOf(renamed)).toEqual([{ field: "title" }]);
    // The other computer takes the notes in, and an Agent's write there replaces what that Agent left.
    await carry(two, one);
    expect(JSON.stringify(await kept(one, id))).toContain("HUMAN summary");
    const receipt = await one.agent("work_update_session_summary", {
      sessionId: id,
      idempotencyKey: "after",
      summary: "Agent summary",
    });
    expect(receipt).not.toHaveProperty("replaced");
  });

  const HUMAN_ITEMS = { decisions: ["HUMAN decision"], scope: ["HUMAN scope"] };
  const patch = (c: EntryComputer, id: string, key: string, sections: object) =>
    c.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: key,
      mode: "patch",
      workSummary: sections,
    });

  it("is kept where the file brought a later write of an Agent and left the text as it was", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", agentText("Done"))).session.id;
    await carry(one, two);
    await editSession(two, id, { summary: "HUMAN summary", workSummary: HUMAN_ITEMS });
    tick();
    await one.agent("work_update_session_summary", { sessionId: id, idempotencyKey: "s", summary: "Agent summary" });
    await patch(one, id, "w", { decisions: ["Agent decision"], scope: ["Agent scope"] });
    const remap = [{ from: one.root, to: two.root }];
    await two.person("POST", "/import", { bundle: await one.file(), remap, strategy: "merge" });
    expect((await detail(two, id)).session.summary).toBe("HUMAN summary");

    const write = { sessionId: id, idempotencyKey: "s2", summary: "Agent summary again" };
    expect(fieldsOf(await two.agent("work_update_session_summary", write))).toEqual([{ field: "summary" }]);
    expect(fieldsOf(await patch(two, id, "w2", { scope: ["Agent scope again"] }))).toEqual([
      { field: "workSummary.scope" },
    ]);
    const events = await kept(two, id);
    expect(events).toContainEqual(["summary", "HUMAN summary", "agent"]);
    expect(events).toContainEqual(["workSummary.scope", ["HUMAN scope"], "agent"]);
  });

  it("is told when an Agent drops the person's item, not while it sends it back with its own", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", agentText("Done"))).session.id;
    await editSession(one, id, { workSummary: HUMAN_ITEMS });
    await carry(one, two);
    const both = (word: string) => ({
      scope: [...HUMAN_ITEMS.scope, `${word} scope`],
      decisions: [...HUMAN_ITEMS.decisions, `${word} decision`],
    });
    const fields = ["workSummary.scope", "workSummary.decisions"];
    for (const [sent, told] of [
      [both("One"), []],
      [both("Two"), []],
      [{ scope: ["Agent"], decisions: ["Agent"] }, fields],
    ] as const) {
      expect(namesOf(await patch(two, id, JSON.stringify(sent), sent)), JSON.stringify(sent)).toEqual(told);
    }
    expect(await kept(two, id)).toContainEqual(["workSummary.scope", both("Two").scope, "agent"]);
    // From here on the lists are the Agent's own.
    expect(await patch(two, id, "own", { scope: ["Agent again"], decisions: ["Agent again"] })).not.toHaveProperty(
      "replaced",
    );
  });
});

describe("a title that comes back to words the Agent once wrote", () => {
  const rename = (c: EntryComputer, id: string, title: string) => {
    tick();
    return c.agent("work_update_session_title", { sessionId: id, title });
  };

  it("is the person's when the person brought it back", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { title: "Title X" })).session.id;
    expect(await rename(c, id, "Title Y")).not.toHaveProperty("replaced");
    await editSession(c, id, { title: "Title X" });
    expect(fieldsOf(await rename(c, id, "Title Z"))).toEqual([{ field: "title" }]);
    expect(JSON.stringify((await detail(c, id)).events)).toContain('"previous":"Title X","next":"Title Z"');
  });

  it("is nobody's proven when an import brought it back", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", { title: "Title X" })).session.id;
    await carry(one, two);
    expect(fieldsOf(await rename(two, id, "Title W"))).toEqual([{ field: "title" }]);
    expect(await rename(two, id, "Title Y")).not.toHaveProperty("replaced");
    await carry(two, one);
    await editSession(one, id, { title: "Title W" });
    await carry(one, two);
    expect((await detail(two, id)).session.title).toBe("Title W");
    expect(fieldsOf(await rename(two, id, "Title Z"))).toEqual([{ field: "title" }]);
    expect(JSON.stringify((await detail(two, id)).events)).toContain('"previous":"Title W","next":"Title Z"');
  });

  it("is nobody's proven when one file took the Agent's words away and the next brought them back", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", { title: "Title X" })).session.id;
    await carry(one, two);
    for (const title of ["Title P", "Title X"]) {
      tick();
      await editSession(two, id, { title });
      await carry(two, one);
      expect((await detail(one, id)).session.title).toBe(title);
    }
    expect(fieldsOf(await rename(one, id, "Title Z"))).toEqual([{ field: "title" }]);
  });

  it("is told by neither answer when the Agent replaces its own and sends the call again", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { title: "Title X" })).session.id;
    expect(await rename(c, id, "Title Y")).not.toHaveProperty("replaced");
    expect(await rename(c, id, "Title Y")).not.toHaveProperty("replaced");
  });

  it("is not told by a repeat of the second of two writes in one instant, which replaced the Agent's own", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { title: "Title X" })).session.id;
    await editSession(c, id, { title: "HUMAN title" });
    expect(fieldsOf(await rename(c, id, "Title Y"))).toEqual([{ field: "title" }]);
    const second = () => c.agent("work_update_session_title", { sessionId: id, title: "Title Z" });
    for (const _sent of ["first", "again"]) expect(await second()).not.toHaveProperty("replaced");
  });
});

describe("a call of an Agent that finds what it sends", () => {
  const rename = (c: EntryComputer, id: string, title: string) => {
    tick();
    return c.agent("work_update_session_title", { sessionId: id, title });
  };
  const check = { status: "failed", summary: "HUMAN check" };

  it("is told nothing where a person wrote that text last", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { title: "Title X" })).session.id;
    await editSession(c, id, { title: "HUMAN title" });
    expect(await rename(c, id, "HUMAN title")).not.toHaveProperty("replaced");
    await editSession(c, id, { verification: check });
    const verified = await c.agent("work_update_session_metadata", { sessionId: id, verification: check });
    expect(verified).not.toHaveProperty("replaced");
  });

  it("is told nothing once a person wrote another text after it", async () => {
    const c = await entryComputer();
    const id = (await finalize(c, "work", { title: "Title X" })).session.id;
    await editSession(c, id, { title: "HUMAN title" });
    expect(fieldsOf(await rename(c, id, "Title Z"))).toEqual([{ field: "title" }]);
    tick();
    await editSession(c, id, { summary: "HUMAN summary" });
    expect(await rename(c, id, "Title Z")).not.toHaveProperty("replaced");
  });

  it("is told what the file it came with says of that write, whatever its own last write here replaced", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", { title: "Title X" })).session.id;
    await rename(one, id, "Title Y");
    await carry(one, two);
    tick();
    await editSession(two, id, { title: "HUMAN title" });
    expect(fieldsOf(await rename(two, id, "Title Z"))).toEqual([{ field: "title" }]);
    await carry(two, one);
    expect((await detail(one, id)).session.title).toBe("Title Z");
    expect(fieldsOf(await rename(one, id, "Title Z"))).toEqual([{ field: "title" }]);
  });
});

describe("the marks of what an Agent wrote", () => {
  const cellOf = (c: EntryComputer, id: string) =>
    JSON.parse(
      (
        c.store.databaseHandle
          .prepare("SELECT request_fingerprint AS cell FROM sessions WHERE id = ?")
          .get(id) as Answered
      ).cell,
    ) as Answered;
  const write = (c: EntryComputer, id: string, key: string, summary: string) =>
    c.agent("work_update_session_summary", { sessionId: id, idempotencyKey: key, summary });

  it("leave the print of the call that wrote the Session, so a repeat of it is still known", async () => {
    const c = await entryComputer();
    const first = await finalize(c, "work", agentText("Done"));
    const id = first.session.id;
    const { marks, ...rest } = cellOf(c, id);
    expect(Object.keys(marks).sort()).toEqual([...TEXT_FIELDS, "verification"].sort());
    await write(c, id, "s", "Agent summary");
    const after = cellOf(c, id);
    expect(after).toEqual({
      ...rest,
      marks: { ...marks, summary: expect.stringMatching(/^[0-9a-f]{8}$/), "summary.quiet": "" },
    });
    expect(after.marks.summary).not.toBe(marks.summary);
    expect(await finalize(c, "work", agentText("Done"))).toMatchObject({ outcome: "finalized", duplicate: true });
  });

  it("are only of this computer: no file holds them", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", agentText("Done"))).session.id;
    const file = JSON.stringify(await one.file());
    for (const mark of Object.values(cellOf(one, id).marks)) expect(file).not.toContain(mark);
    await carry(one, two);
    expect(fieldsOf(await write(two, id, "s", "Agent summary"))).toEqual([{ field: "summary" }]);
  });

  it("go when a private block is hidden, since the mark of a short text could tell it", async () => {
    const c = await entryComputer();
    const block = "<private>synthetic quokka words</private>";
    const id = (await finalize(c, "work", { ...agentText("Done"), summary: `Agent ${block}` })).session.id;
    expect(cellOf(c, id).marks).toHaveProperty("summary");
    const start = "Agent ".length;
    await editSession(c, id, {
      summary: `Agent ${block}`,
      privateBlocks: [{ field: "summary", start, end: start + block.length }],
    });
    expect(cellOf(c, id)).not.toHaveProperty("marks");
    expect(fieldsOf(await write(c, id, "s", "Agent summary"))).toEqual([{ field: "summary" }]);
  });
});

describe("the kept text, for who reads the Session", () => {
  /** What each read an Agent has gives of the Session, as text. */
  async function readsOf(c: EntryComputer, sessionId: string): Promise<Record<string, string>> {
    buildProjections(c.store);
    const read = async (operation: string, input: object) => JSON.stringify(await c.agent(operation, input));
    const { request } = await c.agent("work_request_report_synthesis", {
      period: "month",
      projectId: await c.projectId(),
      idempotencyKey: "report",
    });
    return {
      whole: await read("work_get_session", { sessionId }),
      handoff: await read("work_get_session", { sessionId, view: "handoff" }),
      completion: await read("work_get_session", { sessionId, view: "completion" }),
      search: await read("work_search", { q: "quokka" }),
      list: await read("work_list_sessions", { q: "quokka" }),
      context: await read("work_get_context", { projectRoot: c.root }),
      report: await read("work_get_report_context", { requestId: request.id }),
    };
  }

  it("is in the whole Session alone: no search, view, context or report brings it back, here or once imported", async () => {
    const [one, two] = [await entryComputer(), await entryComputer({ tracked: false })];
    const id = (await finalize(one, "work", agentText("Done"))).session.id as string;
    await editSession(one, id, { summary: "Zebra quokka", workSummary: { outcomes: ["Zebra quokka"] } });
    await one.agent("work_update_session_summary", { sessionId: id, idempotencyKey: "s", summary: "Zebra words" });
    await one.agent("work_update_session_work_summary", {
      sessionId: id,
      idempotencyKey: "w",
      mode: "patch",
      workSummary: { outcomes: ["Zebra words"] },
    });
    await carry(one, two);
    for (const c of [one, two]) {
      const reads = await readsOf(c, id);
      expect(Object.keys(reads).filter((name) => reads[name]!.includes("Zebra quokka"))).toEqual(["whole"]);
      expect(reads.report).toContain("Zebra words");
      expect(JSON.parse(reads.list!).items).toEqual([]);
      expect(JSON.parse(reads.search!).hits).toEqual([]);
    }
  });
});
