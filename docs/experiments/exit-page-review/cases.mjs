// The orders the acceptance names, as steps for sequences.mjs. After its steps every case reads and marks both machines
// until fresh, and every property is watched throughout. `about` are the properties a case is there for; `also` holds
// what a property cannot say, over the finished run.
const agent = "one";
const HARBOR = ["src/harbor.ts"];
const ELSE = ["src/else.ts"];
const labels = (label, count) => Array.from({ length: count }, (_, i) => `${label}.${i}`);
const section = (heading, text, ...cites) => ({ heading, text, cites });

const session = (label, files = HARBOR, more = {}) => ({ op: "session", on: "a", label, files, ago: 0, ...more });
const burst = (label, count, files = HARBOR, ago = 0) => ({ op: "burst", on: "a", label, count, files, ago });
const read = (more = {}) => ({ op: "read", on: "a", agent, ...more });
const mark = (more = {}) => ({ op: "mark", on: "a", agent, how: "token", ...more });
const save = (sections, more = {}) => ({ op: "save", on: "a", agent, how: "full", sections, ...more });
const web = (sections, on = "a") => ({ op: "web", on, sections });
const copy = (from, to, entry = "bundle") => ({ op: "import", from, to, strategy: "newer-wins", entry });

const cited = [section("Harbor", 1, "s0")];
/** Version 1 cites s0, and its reader was shown everything there was. */
const firstVersion = [session("s0"), { op: "request", on: "a" }, read(), save(cited)];

const K1 = "K1 fresh hides nothing";
const ENDS = "K3 reading and marking ends";
const CLAIMS = "K2 a claim names only listed Sessions";
const UNREAD = "K2 unread history is not new data";
const COUNTED = "K2 irrelevant is only counted";
const COUNTS = "K2 the counts are right";
const REPEATS = "K3 nothing marked is given again";
const STALE = "K4 a stale credential moves nothing";
const WARNED = "K4 a stale credential is warned about";

const timesOffered = ({ reads }, on) => {
  const times = new Map();
  for (const label of reads.filter((entry) => entry.on === on).flatMap(({ asNew }) => asNew)) {
    times.set(label, (times.get(label) ?? 0) + 1);
  }
  return times;
};
/** Each of these was offered to machine a's reader exactly once. */
const eachOnce = (expected) => (run) => {
  const times = timesOffered(run, "a");
  const wrong = expected.filter((label) => times.get(label) !== 1);
  return wrong.length === 0 || { notOfferedOnce: wrong.length, of: expected.length, first: wrong[0] };
};

/** A read named each of these to machine a's reader, as new or as a source that changed. */
const eachNamed = (expected) => (run) => {
  const named = new Set(run.reads.filter(({ on, full }) => on === "a" && !full).flatMap(({ listed }) => listed));
  const never = expected.filter((label) => !named.has(label));
  return never.length === 0 || { neverNamed: never.length, of: expected.length, first: never[0] };
};

/** What machine a's read number `index` said it did not list. */
const saidAt = (index, name, expected) => (run) => {
  const said = run.reads.filter(({ on }) => on === "a")[index]?.counts[name] ?? 0;
  return said === expected || { said, expected };
};

const dropped = labels("d", 80);
const quarters = ["Harbor", "Lantern", "Orchard", "Quay"].map((heading, i) =>
  section(heading, 2, ...dropped.slice(i * 20, i * 20 + 20)),
);
const OLD = 70;

export const CASES = [
  {
    name: "80 citations nobody was shown are dropped by a Web edit",
    steps: [...firstVersion, burst("d", 80), web(quarters), web(cited)],
    about: [K1, CLAIMS, ENDS, REPEATS],
    also: {
      "none of the 80 is offered": (run) => {
        const offered = dropped.filter((label) => timesOffered(run, "a").has(label));
        return offered.length === 0 || { offered: offered.length };
      },
      "the page does not say they were read": (run) =>
        run.statusOf("a").claimed === undefined || { claimed: run.statusOf("a").claimed },
    },
  },
  {
    name: "80 Sessions already read are cited and dropped by Web edits",
    steps: [...firstVersion, burst("d", 80), read(), mark(), read(), mark(), web(quarters), web(cited)],
    about: [K1, CLAIMS, ENDS, REPEATS],
    also: { "each of the 80 is offered once": eachOnce(dropped) },
  },
  {
    name: "Web edits drop a source and put it back while a late Session waits",
    steps: [
      ...firstVersion,
      session("s1", ["src/lantern.ts"]),
      read(),
      mark(),
      session("late", HARBOR, { ago: 60 }),
      web([section("Harbor", 2, "s1")]),
      web(cited),
    ],
    about: [K1, ENDS, REPEATS],
    also: { "the late one is offered once": eachOnce(["late"]) },
  },
  {
    name: "a Web edit cites a source that makes a passed Session matter",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      session("late", ELSE, { ago: 60 }),
      session("s2", ELSE),
      web([section("Harbor", 2, "s0", "s2")]),
    ],
    about: [K1, ENDS, REPEATS],
    also: { "the passed one is offered once": eachOnce(["late"]) },
  },
  {
    name: "a citation's files change before a Web edit drops it",
    steps: [
      ...firstVersion,
      session("s1"),
      web([section("Harbor", 2, "s0", "s1")]),
      { op: "files", on: "a", label: "s1", files: ["src/harbor.ts", "src/lantern.ts"] },
      web(cited),
    ],
    about: [K1, ENDS, REPEATS],
    also: { "it is offered once": eachOnce(["s1"]) },
  },
  {
    name: "a citation's files change, and a Web edit keeps it before another drops it",
    steps: [
      ...firstVersion,
      session("s1"),
      web([section("Harbor", 2, "s0", "s1")]),
      { op: "files", on: "a", label: "s1", files: ["src/harbor.ts", "src/lantern.ts"] },
      web([section("Harbor", 3, "s0", "s1")]),
      web(cited),
    ],
    about: [K1, ENDS, REPEATS],
    also: { "it is offered once": eachOnce(["s1"]) },
  },
  {
    name: "a citation's files change before new Sessions come, and only Web edits follow",
    steps: [
      ...firstVersion,
      { op: "files", on: "a", label: "s0", files: ["src/harbor.ts", "src/lantern.ts"] },
      burst("n", 3),
      web([section("Harbor", 2, "s0")]),
    ],
    about: [K1, ENDS],
    also: {
      "the author judged the new ones": (run) => {
        const offered = labels("n", 3).filter((label) => timesOffered(run, "a").has(label));
        return offered.length === 0 || { offered: offered.length };
      },
    },
  },
  {
    name: "a Web edit while a late Session waits",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      session("late", null, { ago: 60 }),
      web([section("Harbor", 2, "s0")]),
    ],
    about: [K1, ENDS],
    also: { "the late one is offered once": eachOnce(["late"]) },
  },
  {
    name: "80 citations nobody was shown are dropped by a save without a credential",
    steps: [...firstVersion, burst("d", 80), save(quarters, { how: "blind" }), save(cited, { how: "blind" })],
    about: [K1, ENDS, REPEATS],
    also: { "each of the 80 is offered once": eachOnce(dropped) },
  },
  {
    name: "the only valid source is deleted",
    steps: [
      ...firstVersion,
      session("s1", ["src/alone.ts"]),
      read(),
      mark(),
      { op: "delete", on: "a", label: "s0" },
      session("s2", ["src/other.ts"]),
    ],
    about: [K1, ENDS, "K6 an export holds nothing deleted"],
  },
  {
    name: "another Agent advances between a read and its mark",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      session("s2"),
      read({ agent: "two" }),
      mark({ agent: "two" }),
      session("s3"),
      mark(),
    ],
    about: [K1, STALE, WARNED],
  },
  {
    name: "another Agent advances between a read and a section save",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      session("s2"),
      read({ agent: "two" }),
      mark({ agent: "two" }),
      save([section("Harbor", 2, "s0")], { how: "part" }),
    ],
    about: [K1, STALE, WARNED],
    also: { "the content is saved": (run) => run.statusOf("a").version === 2 || run.statusOf("a").version },
  },
  {
    name: "another Agent changes a cited Session's files between a read and a section save",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      { op: "files", on: "a", label: "s0", files: ["src/lantern.ts"] },
      save([section("Harbor", 2, "s0")], { how: "part" }),
    ],
    about: [K1, STALE, WARNED],
  },
  {
    name: "the first version read only the recent stretch",
    steps: [
      burst("old", OLD, HARBOR, 60),
      { op: "request", on: "a" },
      read(),
      save([section("Harbor", 1, `old.${OLD - 1}`)]),
      { op: "files", on: "a", label: "old.0", files: ["src/harbor.ts", "src/lantern.ts"] },
      session("s1"),
    ],
    about: [K1, CLAIMS, UNREAD, COUNTS, ENDS],
    also: {
      "the read says how many are unread": (run) => saidAt(0, "unreadHistory", OLD - run.reads[0].listed.length)(run),
      // old.0 has other files since, so it is a new arrival; the rest stay unread.
      "of the unread history only the changed one is offered": (run) => {
        const offered = [...timesOffered(run, "a").keys()].filter((label) => label.startsWith("old."));
        return (offered.length === 1 && offered[0] === "old.0") || { offered };
      },
    },
  },
  {
    name: "unread history stays unread when a source gains its file",
    steps: [
      burst("old", OLD - 1, ["src/old.ts"], 60),
      session("s0"),
      { op: "request", on: "a" },
      read(),
      save(cited),
      { op: "files", on: "a", label: "s0", files: ["src/harbor.ts", "src/old.ts"] },
    ],
    about: [K1, UNREAD, ENDS],
  },
  ...["bundle", "stream"].map((entry) => ({
    name: `two machines with the same content on different versions import each other (${entry})`,
    steps: [
      ...firstVersion,
      copy("a", "b", entry),
      web([section("Harbor", 2, "s0")], "b"),
      web(cited, "b"),
      session("s1"),
      session("unlisted", null),
      session("s2", HARBOR, { on: "b" }),
      read({ on: "b" }),
      mark({ on: "b" }),
      copy("b", "a", entry),
      copy("a", "b", entry),
      copy("b", "a", entry),
    ],
    about: [K1, ENDS, "K5 a repeated import writes nothing"],
  })),
  {
    name: "the other machine's content is adopted over content its reader had reviewed further",
    steps: [
      ...firstVersion,
      copy("a", "b"),
      session("s1", HARBOR, { on: "b" }),
      read({ on: "b" }),
      mark({ on: "b" }),
      web([section("Harbor", 2, "s0")]),
      copy("a", "b"),
    ],
    about: [K1, "K5 a reading counts only for its content", "K5 a repeated import writes nothing"],
  },
  {
    name: "an older Session of the other machine meets an imported page",
    steps: [...firstVersion, session("s1", HARBOR, { on: "b", ago: 30 }), copy("a", "b")],
    about: [K1, "K5 a repeated import writes nothing"],
  },
  {
    name: "230 Sessions wait at once",
    steps: [...firstVersion, burst("w", 230)],
    about: [K1, ENDS, REPEATS],
    also: { "each of the 230 is offered once": eachOnce(labels("w", 230)) },
  },
  {
    name: "a Session passed over as irrelevant becomes relevant by a later file list, link or citation",
    steps: [
      ...firstVersion,
      session("s1", ["src/one.ts"]),
      session("s2", ["src/two.ts"]),
      session("s3", ["src/three.ts"]),
      read(),
      mark(),
      { op: "files", on: "a", label: "s1", files: HARBOR },
      { op: "link", on: "a", left: "s2", right: "s0", linked: true },
      { op: "files", on: "a", label: "s0", files: ["src/harbor.ts", "src/three.ts"] },
    ],
    about: [K1, COUNTED, ENDS],
  },
  {
    name: "an unrelated late arrival is counted, not listed",
    steps: [...firstVersion, session("s1"), read(), mark(), session("late", ELSE, { ago: 60 }), read()],
    about: [K1, COUNTED, COUNTS],
    also: { "one is counted": saidAt(2, "confirmedUnrelated", 1) },
  },
  {
    name: "a late arrival passed on partial evidence returns when a source gains its file",
    steps: [
      ...firstVersion,
      session("bare", null),
      read(),
      save([section("Harbor", 1, "s0", "bare")]),
      session("late", ELSE, { ago: 60 }),
      read(),
      mark(),
      { op: "files", on: "a", label: "s0", files: [...HARBOR, ...ELSE] },
    ],
    about: [K1, COUNTED, COUNTS, ENDS],
    also: {
      "it is counted as partial": saidAt(2, "partialEvidence", 1),
      "the late one is offered once": eachOnce(["late"]),
    },
  },
  {
    name: "a voided source is no evidence that a late arrival is unrelated",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      save([section("Harbor", 1, "s0", "s1")]),
      { op: "void", on: "a", label: "s1", voided: true },
      session("late", ELSE, { ago: 60 }),
      read(),
    ],
    about: [K1, COUNTED, COUNTS, ENDS],
    also: { "it is counted as partial": saidAt(2, "partialEvidence", 1) },
  },
  {
    name: "a late arrival counted as unrelated returns when the only source is voided",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      session("late", ELSE, { ago: 60 }),
      read(),
      mark(),
      { op: "void", on: "a", label: "s0", voided: true },
    ],
    about: [K1, ENDS, REPEATS],
    also: { "the late one is offered once": eachOnce(["late"]) },
  },
  {
    name: "a cited source is voided between a read and its mark",
    steps: [...firstVersion, session("s1"), read(), { op: "void", on: "a", label: "s0", voided: true }, mark()],
    about: [K1, STALE, WARNED],
    also: { "the unmarked one is offered again": (run) => timesOffered(run, "a").get("s1") === 2 },
  },
  {
    name: "a save without a credential cites a source that makes a passed Session matter",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      session("late", ELSE, { ago: 60 }),
      read(),
      mark(),
      session("s2", ELSE),
      save([section("Harbor", 2, "s0", "s2")], { how: "blind" }),
    ],
    about: [K1, ENDS, REPEATS],
    also: { "the passed one is offered once": eachOnce(["late"]) },
  },
  {
    // The decided limit: nothing offers it again. The model may still offer it.
    name: "a save with a credential cites a source that makes a passed Session matter",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      session("late", ELSE, { ago: 60 }),
      read(),
      mark(),
      session("s2", ELSE),
      read(),
      save([section("Harbor", 2, "s0", "s2")]),
    ],
    about: [K1, ENDS, REPEATS],
  },
  {
    name: "a late Session arrives between a read and a save that cites a source sharing its file",
    steps: [
      ...firstVersion,
      session("s1", ELSE),
      read(),
      session("late", ELSE, { ago: 60 }),
      save([section("Harbor", 2, "s0", "s1")]),
    ],
    about: [K1, ENDS, REPEATS],
    also: { "the late one is offered once": eachOnce(["late"]) },
  },
  {
    name: "more Sessions return than one read lists, with a new one waiting",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      burst("r", 70, ELSE, 60),
      read(),
      mark(),
      session("s2"),
      { op: "files", on: "a", label: "s0", files: [...HARBOR, ...ELSE] },
    ],
    about: [K1, ENDS, REPEATS],
    also: { "each of the 70 is offered once": eachOnce(labels("r", 70)) },
  },
  {
    name: "the maintaining Session does not hide one before it",
    steps: [...firstVersion, session("s1"), session("m", HARBOR, { maintains: true })],
    about: [K1, CLAIMS, ENDS],
    also: { "the one before it is offered once": eachOnce(["s1"]) },
  },
  {
    name: "Sessions that finished in the same millisecond arrive after the mark",
    steps: [
      ...firstVersion,
      session("s1"),
      read(),
      mark(),
      // One minute a step: each of these finished when s1 did.
      ...[3, 4, 5, 6, 7, 8].map((ago, i) => session(`t${i}`, i % 2 ? HARBOR : null, { ago })),
    ],
    about: [K1, ENDS],
  },
  {
    name: "a backdated Session without a file list arrives after the mark",
    steps: [...firstVersion, session("s1"), read(), mark(), session("late", null, { ago: 60 })],
    about: [K1, ENDS],
  },
  {
    name: "a Web edit while a Session waits",
    steps: [...firstVersion, session("s1"), web([section("Harbor", 2, "s0")])],
    about: [K1],
  },
  ...["save", "mark and save"].map((how) => ({
    name: `an Agent drops a changed source that a Web edit kept: ${how}`,
    steps: [
      session("s0"),
      session("s1", ELSE),
      { op: "request", on: "a" },
      read(),
      save([section("Harbor", 1, "s0", "s1")]),
      { op: "files", on: "a", label: "s1", files: HARBOR },
      web([section("Harbor", 2, "s0", "s1")]),
      read(),
      ...(how === "save" ? [] : [mark(), read()]),
      save([section("Harbor", 3, "s0")]),
    ],
    about: [K1, ENDS, "K5 a reading counts only for its content"],
    also: { "the dropped one is named": eachNamed(["s1"]) },
  })),
  {
    name: "a mark names a Session that was never listed",
    steps: [...firstVersion, session("s1"), mark({ how: "beyond" })],
    about: [K1, CLAIMS],
  },
];
