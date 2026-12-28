import { describe, expect, it } from "vitest";
import {
  assertBodyLedger,
  columnsOf,
  DECODED,
  DECODERS,
  differingPaths,
  judgeBody,
  digestsToRecord,
  memberPath,
  ROOT_MARK,
  SHAPES,
  subtreeDigest,
  VOLATILE,
  type BodyEntry,
} from "../../packages/storage/bench/equivalence/body.mjs";
import { CASES, isWriteCase } from "../../packages/storage/bench/equivalence/cases.mjs";
import { compareRuns, loadBodyLedger, parseRunArguments } from "../../packages/storage/bench/equivalence/run.mjs";

const salt = "0".repeat(64);
const window = { from: Date.parse("2026-12-01T12:00:01.000Z"), to: Date.parse("2026-12-01T12:00:02.000Z") };
const side = (answers: unknown[], volatile?: Record<string, string>) => columnsOf({ answers, salt, volatile, window });
const differing = (a: unknown[], b: unknown[]) => differingPaths(side(a).body, side(b).body);
/** An entry for `paths`, pinned to what `branch` answers there (the digests `--record-digests` would write). */
const listed = (paths: string[], tiers = ["S"], branch?: Record<string, string>): BodyEntry =>
  Object.fromEntries(
    paths.map((path) => [
      path,
      {
        tiers,
        issue: "#659",
        why: "test",
        digests: Object.fromEntries(tiers.map((tier) => [tier, subtreeDigest(branch ?? {}, path)])),
      },
    ]),
  );

const detail = {
  outcome: "session_detail",
  projection: { view: "completion", includedFields: ["session.summary", "links"] },
  session: { id: "s-1", title: "One", summary: "# Heading\n\nA line of Markdown.\n" },
  links: [],
};

describe("the columns of an answer's body", () => {
  it("are equal exactly when the answers are: key order and undefined keys are not part of an answer", () => {
    expect(differing([detail], [structuredClone(detail)])).toEqual([]);
    const reordered = { links: [], session: { summary: detail.session.summary, title: "One", id: "s-1" } };
    expect(
      differing([{ ...detail }], [{ ...reordered, projection: detail.projection, outcome: detail.outcome }]),
    ).toEqual([]);
    expect(differing([detail], [{ ...detail, extra: undefined }])).toEqual([]);
  });

  it("name the field that differs: one character of a text, one more key, one more included field", () => {
    const text = { ...detail, session: { ...detail.session, summary: detail.session.summary.replace("line", "lime") } };
    expect(differing([detail], [text])).toEqual(["[].session.summary#3"]);
    const key = { ...detail, session: { ...detail.session, writeRevision: "d16e55e7.0" } };
    expect(differing([detail], [key])).toEqual(["[].session.writeRevision"]);
    const view = { ...detail, projection: { ...detail.projection, extra: true } };
    expect(differing([detail], [view])).toEqual(["[].projection.extra"]);
    const field = {
      ...detail,
      projection: { ...detail.projection, includedFields: ["session.summary", "links", "x"] },
    };
    expect(differing([detail], [field])).toEqual(["[].projection.includedFields[]"]);
  });

  it("name the line of a text of several lines: its other lines are still compared", () => {
    const report = (content: string) => [{ format: "markdown", content }];
    const base = "# Report\n\n2026-12-01\n\n## 主要成果\n\n- one\n";
    const dated = base.replace("2026-12-01", "2026-12-01（時區未記錄）");
    expect(differing(report(base), report(dated))).toEqual(["[].content#3"]);
    expect(differing(report(base), report(dated.replace("成果", "成杲")))).toEqual(["[].content#3", "[].content#5"]);
    expect(differing(report(base), report(`${base}- two\n`))).toEqual(["[].content#8", "[].content#9"]);
    expect(differing(report(base), report("one line"))).toEqual(["[].content"]);
    expect(differing([{ title: "One" }], [{ title: "Two" }])).toEqual(["[].title"]);
  });

  it("tell two rows that swapped a value, and a key that moved to another row, from the same rows", () => {
    const rows = { items: [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c" }] };
    const swapped = { items: [{ id: "a", title: "B" }, { id: "b", title: "A" }, { id: "c" }] };
    expect(differing([rows], [swapped])).toEqual(["[].items[].title"]);
    const moved = { items: [{ id: "a", title: "A" }, { id: "b" }, { id: "c", title: "B" }] };
    expect(differing([rows], [moved])).toEqual(["[].items[].title"]);
    expect(differing([{ a: null }], [{ a: "null" }])).toEqual(["[].a"]);
    expect(differing([{ a: [] }], [{ a: {} }])).toEqual(["[].a"]);
  });

  it("name only the topmost path: below a list of another length, or another number of calls, nothing lines up", () => {
    const rows = { items: [{ id: "a" }, { id: "b" }], total: 2 };
    expect(differing([rows], [{ items: [{ id: "a" }], total: 2 }])).toEqual(["[].items[]"]);
    expect(differing([rows], [rows, rows])).toEqual(["[]"]);
    // A page where the base had an array: the node itself differs, and its fields are not listed apart.
    expect(differing([{ links: [] }], [{ links: { items: [], completeness: { state: "complete" } } }])).toEqual([
      "[].links",
    ]);
  });

  it("hold digests only, one per field, whatever the number of rows", () => {
    const many = {
      items: Array.from({ length: 500 }, (_, index) => ({ id: `s-${index}`, title: `Session ${index}` })),
    };
    const { body } = side([many]);
    expect(Object.keys(body)).toEqual(["[]", "[].items", "[].items[]", "[].items[].id", "[].items[].title"]);
    expect(Object.values(body).every((digest) => /^[0-9a-f]{16}$/.test(digest))).toBe(true);
    expect(JSON.stringify(body)).not.toContain("Session");
    expect(columnsOf({ answers: [many], salt: "1".repeat(64), window }).body).not.toEqual(body);
  });
});

describe("a volatile path", () => {
  const context = (serverTime: unknown, title = "One") => ({ clock: { serverTime, timeZone: "UTC" }, title });
  const volatile = { "[].clock.serverTime": "instant of this read" };

  it("is masked once its value has the shape, so two reads at two instants are equal", () => {
    const a = side([context("2026-12-01T12:00:01.100Z")], volatile);
    const b = side([context("2026-12-01T12:00:01.900Z")], volatile);
    expect(differingPaths(a.body, b.body)).toEqual([]);
    expect([a.bodyShape, a.bodySeen]).toEqual([[], ["[].clock.serverTime"]]);
    expect(differingPaths(a.body, side([context("2026-12-01T12:00:01.900Z", "Two")], volatile).body)).toEqual([
      "[].title",
    ]);
  });

  it("is red when its value has another shape: a stored instant, a text, a missing clock", () => {
    for (const value of ["2026-11-30T09:00:00.000Z", "2026-12-01T12:00:02.001Z", "soon", 1_796_000_000_000, null, {}])
      expect(side([context(value)], volatile).bodyShape, String(value)).toEqual(["[].clock.serverTime"]);
  });

  it("cannot swallow a field that does not follow the clock", () => {
    // A title, an id and a stored completion time listed as volatile all fail the shape they are given.
    const fields: Array<[string, string]> = [
      ["[].title", "One"],
      ["[].id", "f28aae92-3b0d-4da0-90c7-cdafc18b4622"],
      ["[].completedAt", "2026-04-04T01:00:00.000Z"],
    ];
    for (const [path, value] of fields)
      for (const shape of Object.keys(SHAPES))
        expect(
          side([{ title: "One", id: value, completedAt: value, [path.slice(3)]: value }], { [path]: shape }).bodyShape,
        ).toEqual([path]);
  });

  it("has a plan digest of 64 hex digits", () => {
    expect(SHAPES["plan digest"]("a".repeat(64))).toBe(true);
    expect(SHAPES["plan digest"]("a".repeat(63))).toBe(false);
  });

  it("is listed only for a case that has a body, with a shape that exists", () => {
    const names = new Set(CASES.map((entry) => entry.name));
    for (const [name, paths] of Object.entries(VOLATILE)) {
      expect(names.has(name) && !isWriteCase(name), name).toBe(true);
      for (const shape of Object.values(paths)) expect(Object.keys(SHAPES)).toContain(shape);
    }
    for (const [name, paths] of Object.entries(DECODED)) {
      expect(names.has(name) && !isWriteCase(name), name).toBe(true);
      for (const decoder of Object.values(paths)) expect(Object.keys(DECODERS)).toContain(decoder);
    }
  });
});

describe("a review token", () => {
  const token = (payload: object, prefix = "kpr3.") =>
    `${prefix}${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  const volatile = { "[].reviewToken.payload.t": "instant of this read" };
  const decoded = { "[].reviewToken": "review token" };
  const read = (payload: object, prefix?: string) =>
    columnsOf({ answers: [{ reviewToken: token(payload, prefix) }], salt, volatile, decoded, window });
  const payload = { p: "pg", v: 60, at: "", rv: 7447, t: "2026-12-01T12:00:01.100Z" };

  it("is opened into its fields: version and payload", () => {
    expect(DECODERS["review token"](token({ p: "pg" }))).toEqual({ version: "kpr3", payload: { p: "pg" } });
    expect(DECODERS["review token"]("kpr3.not json")).toBeUndefined();
    expect(DECODERS["review token"](token([1]))).toBeUndefined();
    expect(DECODERS["review token"]("page-0")).toBeUndefined();
  });

  it("masks only the read time: any other field of the token that changes is a difference", () => {
    const base = read(payload);
    expect(base.bodyShape).toEqual([]);
    expect(Object.keys(base.body)).toContain("[].reviewToken.payload.t");
    expect(differingPaths(base.body, read({ ...payload, t: "2026-12-01T12:00:01.900Z" }).body)).toEqual([]);
    // The mutants a whole-token mask let through: the version of the page, the data revision, the cursor of the window.
    for (const change of [{ v: 61 }, { rv: 7448 }, { at: "2026-05-01T00:00:00.000Z" }, { fi: "id-1" }])
      expect(differingPaths(base.body, read({ ...payload, ...change }).body), JSON.stringify(change)).toEqual([
        `[].reviewToken.payload.${Object.keys(change)[0]}`,
      ]);
    expect(differingPaths(base.body, read(payload, "kpr1.").body)).toEqual(["[].reviewToken.version"]);
  });

  it("is red when the read time is not of this read, and when the token is no token", () => {
    expect(read({ ...payload, t: "2026-05-01T00:00:00.000Z" }).bodyShape).toEqual(["[].reviewToken.payload.t"]);
    const broken = columnsOf({ answers: [{ reviewToken: "kpr3.!" }], salt, volatile, decoded, window });
    expect(broken.bodyShape).toEqual(["[].reviewToken"]);
    const notText = columnsOf({ answers: [{ reviewToken: 7 }], salt, volatile, decoded, window });
    expect(notText.bodyShape).toEqual(["[].reviewToken"]);
  });
});

describe("the path of a field", () => {
  it("tells keys apart: a key with a dot, a bracket or a hash is not a path of fields", () => {
    expect(memberPath("[]", "title")).toBe("[].title");
    expect(memberPath("[]", "a.b")).toBe('[]["a.b"]');
    expect(memberPath("[]", "a[]")).toBe('[]["a[]"]');
    expect(memberPath("[]", "#1")).toBe('[]["#1"]');
    expect(memberPath("[]", "")).toBe('[][""]');
    expect(memberPath("[]", 'q"uote')).toBe('[]["q\\"uote"]');
  });

  it("never gives two different answers one path: {a:{b:1}} and {a:{}, 'a.b':1} differ", () => {
    // Joined with dots, both had a column `[].a.b` of one node holding 1, and the two answers differed nowhere.
    expect(differing([{ a: { b: 1 } }], [{ a: {}, "a.b": 1 }])).toEqual(["[].a.b", '[]["a.b"]']);
    expect(differing([{ a: { b: 1 } }], [{ "a.b": 1 }])).toEqual(["[].a", '[]["a.b"]']);
    expect(differing([{ "a#1": "x" }], [{ a: "x\ny" }])).toEqual(["[].a", '[]["a#1"]']);
  });

  it("is a prefix of another path only for a field below it", () => {
    const body = side([{ a: { b: 1 }, "a.b": 2, ab: 3 }]).body;
    expect(Object.keys(body).sort()).toEqual(["[]", "[].a", "[].a.b", "[].ab", '[]["a.b"]']);
    expect(
      differingPaths({ "[].a": "1", "[].a.b": "1", "[].ab": "1" }, { "[].a": "2", "[].a.b": "2", "[].ab": "2" }),
    ).toEqual(["[].a", "[].ab"]);
  });
});

describe("the directory of a run", () => {
  it("is a mark in the column and stays in the answer: two runs in two directories are equal", () => {
    const answer = (root: string) => [{ rootPath: `${root}/Window one`, note: `see ${root}/x\nand ${root}`, n: 1 }];
    const first = columnsOf({
      answers: answer("/tmp/wi-equivalence-aaa/source"),
      salt,
      roots: ["/tmp/wi-equivalence-aaa/source"],
      window,
    });
    const second = columnsOf({
      answers: answer("/tmp/wi-equivalence-bbb/source"),
      salt,
      roots: ["/tmp/wi-equivalence-bbb/source"],
      window,
    });
    expect(differingPaths(first.body, second.body)).toEqual([]);
    expect(ROOT_MARK).toBe("@root");
    // Without the directory named, the paths differ; a path under another directory is not masked.
    expect(
      differingPaths(first.body, columnsOf({ answers: answer("/tmp/wi-equivalence-bbb/source"), salt, window }).body),
    ).toEqual(["[].note#1", "[].note#2", "[].rootPath"]);
    const elsewhere = columnsOf({
      answers: answer("/home/user/x"),
      salt,
      roots: ["/tmp/wi-equivalence-bbb/source"],
      window,
    });
    expect(differingPaths(first.body, elsewhere.body)).toContain("[].rootPath");
  });
});

describe("the judgement of a body against its expected differences", () => {
  const base = side([detail]);
  const branch = side([
    { ...detail, links: { items: [] }, session: { ...detail.session, writeRevision: "d16e55e7.0" } },
  ]);
  const judged = (entry: BodyEntry | undefined, tier = "S") =>
    judgeBody({ name: "getSessionDetail", tier, base, branch, entry });
  const pinned = (paths: string[], tiers = ["S"]) => listed(paths, tiers, branch.body);

  it("passes when the paths that differ are exactly the paths listed for the tier, with the values pinned for them", () => {
    expect(judged(pinned(["[].links", "[].session.writeRevision"]))).toEqual([]);
    expect(judgeBody({ name: "getSessionDetail", tier: "S", base, branch: base })).toEqual([]);
  });

  it("is red for a difference that is not listed, and for a listed one that did not happen", () => {
    expect(judged(pinned(["[].links"]))).toEqual(["body:unlisted [].session.writeRevision"]);
    expect(judged(undefined)).toEqual(["body:unlisted [].links", "body:unlisted [].session.writeRevision"]);
    expect(judged(pinned(["[].links", "[].session.writeRevision", "[].session.title"]))).toEqual([
      "body:stale [].session.title",
    ]);
    // Listed for another tier is not listed for this one.
    expect(judged(pinned(["[].links", "[].session.writeRevision"], ["W"]))).toEqual([
      "body:unlisted [].links",
      "body:unlisted [].session.writeRevision",
    ]);
    // A parent listed in place of its field is not the path that differs.
    expect(judged(pinned(["[].links", "[].session"]))).toEqual([
      "body:unlisted [].session.writeRevision",
      "body:stale [].session",
    ]);
  });

  it("is red when a listed path answers another value than the one pinned, and when none is pinned", () => {
    const entry = pinned(["[].links", "[].session.writeRevision"]);
    expect(judged(entry)).toEqual([]);
    // The value of a listed leaf moves.
    const otherRevision = side([
      { ...detail, links: { items: [] }, session: { ...detail.session, writeRevision: "d16e55e7.1" } },
    ]);
    expect(judgeBody({ name: "getSessionDetail", tier: "S", base, branch: otherRevision, entry })).toEqual([
      "body:digest [].session.writeRevision",
    ]);
    // A field below a listed path moves, where the base build has nothing to compare it with.
    const below = side([
      { ...detail, links: { items: [{ id: "l-1" }] }, session: { ...detail.session, writeRevision: "d16e55e7.0" } },
    ]);
    expect(judgeBody({ name: "getSessionDetail", tier: "S", base, branch: below, entry })).toEqual([
      "body:digest [].links",
    ]);
    // No digest pinned for the tier.
    const bare = { ...entry, "[].links": { ...entry["[].links"]!, digests: {} } };
    expect(judged(bare)).toEqual(["body:digest [].links"]);
  });

  it("is red for a wrong shape on either side and for a volatile path no answer has", () => {
    const name = "getContext (task)";
    const read = (serverTime: string) => side([{ clock: { serverTime } }], VOLATILE[name]);
    const good = read("2026-12-01T12:00:01.100Z");
    expect(judgeBody({ name, tier: "S", base: good, branch: read("2026-12-01T12:00:01.700Z") })).toEqual([]);
    expect(judgeBody({ name, tier: "S", base: good, branch: read("2026-04-04T01:00:00.000Z") })).toEqual([
      "body:shape [].clock.serverTime",
    ]);
    const without = side([{ title: "One" }], VOLATILE[name]);
    expect(judgeBody({ name, tier: "S", base: without, branch: without })).toEqual(["body:unused [].clock.serverTime"]);
  });

  it("compares nothing where a side has no body, so a difference expected there is stale", () => {
    expect(judgeBody({ name: "getSessionDetail", tier: "S", base: {}, branch, entry: pinned(["[].links"]) })).toEqual([
      "body:stale [].links",
    ]);
    expect(judgeBody({ name: "getSessionDetail", tier: "S", base: {}, branch: {} })).toEqual([]);
  });
});

describe("a cursor that holds the instant of its read", () => {
  const cursor = (...values: unknown[]) => Buffer.from(JSON.stringify(values)).toString("base64url");
  const open = DECODERS["cursor with an instant"];
  const decoded = { "[].nextCursor": "cursor with an instant" };
  const read = (nextCursor: string) => columnsOf({ answers: [{ nextCursor }], salt, decoded, window });

  it("is the same column at another instant, and another one when any other field moves", () => {
    const answer = read(cursor(1, "attention", 7, "2026-12-01T12:00:01.100Z"));
    expect(answer.bodyShape).toEqual([]);
    expect(read(cursor(1, "attention", 7, "2026-12-01T12:00:01.900Z")).body).toEqual(answer.body);
    expect(read(cursor(1, "attention", 8, "2026-12-01T12:00:01.100Z")).body).not.toEqual(answer.body);
  });

  it("is a wrong shape without a canonical instant at its end, or when it does not open", () => {
    for (const value of [cursor(1, "attention", 7), cursor(1, "2026-12-01"), cursor(1, "soon"), cursor(), "page-0"]) {
      expect(open(value)).toBeUndefined();
      expect(read(value).bodyShape).toEqual(["[].nextCursor"]);
    }
  });
});

describe("the digest of a subtree", () => {
  const body = (answer: unknown) => side([answer]).body;
  const rows = {
    items: [
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ],
    total: 2,
    note: "x",
  };

  it("holds everything at and below the path, and nothing beside it", () => {
    const digest = subtreeDigest(body(rows), "[].items");
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(subtreeDigest(body({ ...rows, total: 3, note: "y" }), "[].items")).toBe(digest);
    // One character of any field below the path, a new field below it, a row less, another order.
    for (const changed of [
      { ...rows, items: [{ id: "a", title: "A!" }, rows.items[1]] },
      { ...rows, items: [{ id: "a", title: "A", extra: 1 }, rows.items[1]] },
      { ...rows, items: [rows.items[0]] },
      { ...rows, items: [rows.items[1], rows.items[0]] },
    ])
      expect(subtreeDigest(body(changed), "[].items"), JSON.stringify(changed)).not.toBe(digest);
    // The path `[]` is the whole answer: the entries that stand for a different number of calls.
    expect(subtreeDigest(body(rows), "[]")).not.toBe(subtreeDigest(body({ ...rows, note: "y" }), "[]"));
    // A key that only starts like the path is not below it.
    expect(subtreeDigest(body({ a: 1, ab: 2 }), "[].a")).toBe(subtreeDigest(body({ a: 1, ab: 3 }), "[].a"));
    expect(subtreeDigest(body({ a: { b: 1 }, "a.b": 1 }), "[].a")).toBe(
      subtreeDigest(body({ a: { b: 1 }, "a.b": 2 }), "[].a"),
    );
  });

  it("is the digest of nothing for a path the answer does not have, the same for any answer", () => {
    expect(subtreeDigest(body(rows), "[].gone")).toBe(subtreeDigest(body({ other: 1 }), "[].gone"));
    expect(subtreeDigest(body(rows), "[].gone")).not.toBe(subtreeDigest(body(rows), "[].total"));
  });

  it("is what --record-digests writes: the value now, the value pinned, and the first value of each side", () => {
    const entry = listed(["[].links"], ["S"], { "[].links": "f".repeat(16) });
    const withSamples = (answer: unknown) => columnsOf({ answers: [answer], salt, samples: true, window });
    const a = withSamples({ links: [] });
    const b = withSamples({ links: { items: [{ id: "l-1" }] } });
    const [one] = digestsToRecord({ tier: "S", base: a, branch: b, entry });
    expect(one).toMatchObject({
      path: "[].links",
      pinned: entry["[].links"]!.digests?.S,
      now: subtreeDigest(b.body, "[].links"),
      base: "[].links = @array",
      branch: '[].links.items[].id = "l-1"',
    });
    expect(digestsToRecord({ tier: "W", base: a, branch: b, entry })).toEqual([]);
    expect(digestsToRecord({ tier: "S", base: a, branch: a, entry })).toEqual([]);
    expect(digestsToRecord({ tier: "S", base: {}, branch: b, entry })).toEqual([]);
  });
});

describe("body-differences.json", () => {
  it("pins every entry: one digest of 64 hexadecimal digits per tier it names, and none for another tier", () => {
    const tiers = ["W", "S", "M"];
    const entry = { tiers: ["S", "M"], issue: "#659", why: "because" };
    const digests = { S: "a".repeat(64), M: "b".repeat(64) };
    const ledger = (value: object) => ({ recall: { "[].a": { ...entry, ...value } } });
    expect(() => assertBodyLedger(ledger({ digests }), tiers)).not.toThrow();
    expect(() => assertBodyLedger(ledger({}), tiers)).toThrow("one digest per tier");
    expect(() => assertBodyLedger(ledger({ digests: { S: digests.S } }), tiers)).toThrow("one digest per tier");
    expect(() => assertBodyLedger(ledger({ digests: { ...digests, W: digests.S } }), tiers)).toThrow("one digest");
    expect(() => assertBodyLedger(ledger({ digests: { S: "a".repeat(63), M: digests.M } }), tiers)).toThrow("64");
    // What --record-digests reads: an entry that has none yet.
    expect(() => assertBodyLedger(ledger({}), tiers, { digests: false })).not.toThrow();
  });

  it("loads: every entry is of a read case, on known tiers, with a reason, and no path lies below another", () => {
    const ledger = loadBodyLedger();
    expect(Object.keys(ledger).length).toBeGreaterThan(0);
    for (const name of Object.keys(ledger)) expect(isWriteCase(name), name).toBe(false);
  });

  it("refuses an entry that says nothing, names no tier, or hides a field below a listed path", () => {
    const tiers = ["W", "S", "M"];
    const entry = { tiers: ["S"], issue: "#659", why: "because", digests: { S: "a".repeat(64) } };
    expect(() => assertBodyLedger({ recall: { "[].completeness": entry } }, tiers)).not.toThrow();
    expect(() => assertBodyLedger({ recall: { completeness: entry } }, tiers)).toThrow("starts with");
    expect(() => assertBodyLedger({ recall: { "[].a": { ...entry, tiers: [] } } }, tiers)).toThrow("tiers");
    expect(() => assertBodyLedger({ recall: { "[].a": { ...entry, tiers: ["L"] } } }, tiers)).toThrow("tiers");
    expect(() => assertBodyLedger({ recall: { "[].a": { ...entry, why: "" } } }, tiers)).toThrow("why");
    expect(() => assertBodyLedger({ recall: { "[].a": entry, "[].a.b": entry } }, tiers)).toThrow("lies below");
    expect(() =>
      assertBodyLedger(
        { recall: { "[].a": { ...entry, tiers: ["W"], digests: { W: "b".repeat(64) } }, "[].a.b": entry } },
        tiers,
      ),
    ).not.toThrow();
    // A volatile path may be listed: this build has the field and the base build does not (the review token's `t`).
    expect(() => assertBodyLedger({ "getContext (task)": { "[].clock.serverTime": entry } }, tiers)).not.toThrow();
  });
});

describe("compareRuns with a body ledger", () => {
  const name = "getSessionDetail";
  const projection = { ids: ["a"], facts: {} };
  const base = { cases: { [name]: { ...projection, ...side([detail]) } } };
  const changedSide = side([{ ...detail, session: { ...detail.session, title: "Two" } }]);
  const changed = { cases: { [name]: { ...projection, ...changedSide } } };
  const run = (branch: typeof base, bodyLedger?: Record<string, BodyEntry>) =>
    compareRuns({ base, branch, ledger: {}, tier: "S", real: false, only: [name], bodyLedger });

  it("counts a body that differs as a mismatch of the case, with the same projection on both sides", () => {
    expect(run(base, {})).toMatchObject({ mismatched: 0, forbidden: 0, problems: [] });
    expect(run(changed, {})).toMatchObject({
      mismatched: 1,
      forbidden: 0,
      problems: [{ name, problem: "body:unlisted [].session.title" }],
    });
    const pinned = listed(["[].session.title"], ["S"], changedSide.body);
    expect(run(changed, { [name]: pinned })).toMatchObject({ mismatched: 0, problems: [] });
    expect(run(changed, { [name]: listed(["[].session.title"]) })).toMatchObject({
      mismatched: 1,
      problems: [{ name, problem: "body:digest [].session.title" }],
    });
  });

  it("judges no body without a body ledger: a real copy and the endpoint mode compare projections only", () => {
    expect(run(changed)).toMatchObject({ mismatched: 0, problems: [] });
  });
});

describe("the determinism command", () => {
  it("reads --determinism with its tiers and the Node executables to read on", () => {
    expect(parseRunArguments(["--determinism", "--tier=W,S,M"])).toMatchObject({ determinism: true, nodes: [] });
    expect(parseRunArguments(["--determinism", "--node=/a/node,/b/node"])).toMatchObject({
      determinism: true,
      nodes: ["/a/node", "/b/node"],
    });
  });

  it("reads --record-digests, and refuses it where it would write for a part of the run", () => {
    expect(parseRunArguments(["--record-digests", "--tier=W,S,M"])).toMatchObject({ recordDigests: true });
    expect(parseRunArguments(["--tier=W,S,M"])).toMatchObject({ recordDigests: false });
    for (const other of [["--endpoint"], ["--determinism"], ["--cases=a"], ["--real-copy", "/some/copy.sqlite"]])
      expect(() => parseRunArguments(["--record-digests", ...other])).toThrow("--record-digests writes");
  });

  it("refuses --node without --determinism, an empty --node, and a mode it cannot be combined with", () => {
    expect(() => parseRunArguments(["--node=/a/node"])).toThrow("needs --determinism");
    expect(() => parseRunArguments(["--determinism", "--node="])).toThrow("empty");
    expect(() => parseRunArguments(["--determinism", "--endpoint"])).toThrow("synthetic tiers with themselves");
    expect(() => parseRunArguments(["--determinism", "--real-copy", "/some/copy.sqlite"])).toThrow(
      "synthetic tiers with themselves",
    );
  });
});
