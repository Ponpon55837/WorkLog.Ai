// Named fact changes with the edges they must leave, written by hand: they check the truth as well as the driver.
// `origin` says who can make the state: "product", or "sql" for a state only an import, an older version or damage has.
const S = (name, project = "alpha", nextSteps = [], extra = {}) => ({
  op: "session",
  name,
  project,
  nextSteps,
  ...extra,
});
const P = (project) => ({ op: "project", project });
const page = (sections, name = "notes") => ({ op: "page", page: name, project: "alpha", sections });
const raw = (name, set) => ({ op: "raw", name, set });
const on = (computer, ...steps) => steps.map((step) => ({ op: "on", computer, step }));
const start = [P("alpha"), S("a"), S("b"), S("c")];
const link = (from, to, more = {}) => ({ op: "link", from, to, ...more });
/** The two edges a live link row owns, one for each end. */
const L = (from, to, relation = "related") => [
  `session_link:${from}>${to} link_from_${relation}[] > session:${from} @none`,
  `session_link:${from}>${to} link_to_${relation}[] > session:${to} @none`,
];
const items = (session, ...texts) =>
  texts.flatMap((text) => [
    `outstanding_item:${text} source[] > session:${session} @alpha`,
    ...[...text.matchAll(/#\d+/g)].map(([issue]) => `outstanding_item:${text} issue[] > issue:${issue} @alpha`),
  ]);

export const CASES = [
  {
    name: "each role once",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Close #571", "Read #567"]),
      S("b", "alpha", [], { day: 11 }),
      S("c", "alpha", [], { day: 11 }),
      { op: "resolve", session: "b", resolved: ["Close #571"] },
      { op: "cleanup", project: "alpha", text: "Read #567", evidence: ["c"] },
      link("b", "a"),
      link("a", "c", { relation: "continues" }),
      { op: "knowledge", name: "old", project: "alpha", session: "a" },
      { op: "knowledge", name: "new", project: "alpha", session: "b", supersedes: "old" },
      { op: "feedback", session: "b", knowledge: "new" },
      page([["Rules", ["a"]]]),
      { op: "report", name: "week", project: "alpha", sources: ["a", "b"], blocks: [["risks", ["b"]]] },
      { op: "candidate", name: "tip", session: "c" },
    ],
    edges: [
      "candidate:tip candidate_source[] > session:c @alpha",
      "cleanup_evidence:Read #567 cleanup_evidence[] > session:c @alpha",
      "feedback:applied new feedback_evidence[] > session:b @alpha",
      "item_event:Close #571 completed item_closer[] > session:b @alpha",
      "knowledge:new knowledge_confirmer[] > session:b @alpha",
      "knowledge:new source[] > session:b @alpha",
      "knowledge:new supersedes[] > knowledge:old @alpha",
      "knowledge:old source[] > session:a @alpha",
      "knowledge_page:notes section_source[0] > session:a @alpha",
      ...items("a", "Close #571", "Read #567"),
      "report:week section_source[risks:0] > session:b @alpha",
      "report:week summary_source[] > session:a @alpha",
      "report:week summary_source[] > session:b @alpha",
      ...L("a", "c", "continues"),
      ...L("b", "a"),
    ],
  },
  {
    name: "a report block cites a Session its top-level list lacks",
    origin: "sql",
    steps: [
      ...start,
      { op: "report", name: "week", project: "alpha", sources: ["a", "b"], blocks: [["decisions", ["b"]]] },
      raw("report:week", { source_session_ids_json: '["{session:a}"]' }),
    ],
    edges: [
      "report:week section_source[decisions:0] > session:b @alpha",
      "report:week summary_source[] > session:a @alpha",
    ],
  },
  {
    name: "two sections cite one Session, under headings that differ only in case",
    origin: "product",
    steps: [
      ...start,
      page([
        ["Rules", ["a"]],
        ["rules", ["a", "b"]],
      ]),
    ],
    edges: [
      "knowledge_page:notes section_source[0] > session:a @alpha",
      "knowledge_page:notes section_source[1] > session:a @alpha",
      "knowledge_page:notes section_source[1] > session:b @alpha",
    ],
  },
  {
    name: "one section lists a Session twice",
    origin: "sql",
    steps: [
      ...start,
      page([["Rules", ["a"]]]),
      raw("knowledge_page:notes", { sections_json: '[{"sourceSessionIds":["{session:a}","{session:a}"]}]' }),
    ],
    edges: ["knowledge_page:notes section_source[0] > session:a @alpha"],
  },
  {
    name: "a section goes in front: the slots move, the references stay",
    origin: "product",
    steps: [
      ...start,
      page([["Rules", ["a"]]]),
      page([
        ["Scope", ["b"]],
        ["Rules", ["a"]],
      ]),
    ],
    edges: [
      "knowledge_page:notes section_source[0] > session:b @alpha",
      "knowledge_page:notes section_source[1] > session:a @alpha",
    ],
  },
  {
    name: "a corrected page cites less; its first version still holds the old reference",
    origin: "product",
    steps: [...start, page([["Rules", ["a", "b"]]]), page([["Rules", ["b"]]])],
    edges: ["knowledge_page:notes section_source[0] > session:b @alpha"],
  },
  {
    name: "a next step is taken out: its item stays (not_needed), and so do its references",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Close #571", "Read #567"]),
      { op: "nextSteps", session: "a", texts: ["Read #567"] },
    ],
    edges: [
      "outstanding_item:Close #571 issue[] > issue:#571 @alpha",
      "outstanding_item:Close #571 source[] > session:a @alpha",
      "outstanding_item:Read #567 issue[] > issue:#567 @alpha",
      "outstanding_item:Read #567 source[] > session:a @alpha",
    ],
  },
  {
    name: "a removed link is no reference; linked again it is one",
    origin: "product",
    steps: [
      ...start,
      { op: "link", from: "a", to: "b" },
      { op: "link", from: "a", to: "c" },
      { op: "link", from: "a", to: "b", linked: false },
      { op: "link", from: "a", to: "c", linked: false },
      { op: "link", from: "a", to: "c" },
    ],
    edges: L("a", "c"),
  },
  {
    name: "a reversed feedback is no evidence",
    origin: "sql",
    steps: [
      ...start,
      { op: "knowledge", name: "rule", project: "alpha" },
      { op: "feedback", session: "a", knowledge: "rule" },
      { op: "feedback", session: "b", knowledge: "rule", kind: "contradicted" },
      { op: "reverseFeedback", session: "a", knowledge: "rule" },
    ],
    edges: [
      "feedback:contradicted rule feedback_evidence[] > session:b @alpha",
      // The reversal is SQL on the feedback row alone, so the knowledge row still names its confirmer.
      "knowledge:rule knowledge_confirmer[] > session:a @alpha",
    ],
  },
  {
    name: "a link is turned around: the product keeps one live direction",
    origin: "product",
    steps: [...start, { op: "link", from: "a", to: "b" }, { op: "link", from: "b", to: "a", relation: "continues" }],
    edges: L("b", "a", "continues"),
  },
  {
    name: "a cited Session is voided, then restored",
    origin: "product",
    steps: [
      ...start,
      { op: "link", from: "b", to: "a" },
      page([["Rules", ["a"]]]),
      { op: "void", session: "a" },
      { op: "void", session: "a", voided: false },
    ],
    edges: ["knowledge_page:notes section_source[0] > session:a @alpha", ...L("b", "a")],
  },
  {
    name: "a cited Session is deleted: JSON keeps its id, foreign keys drop theirs",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Close #571"]),
      S("b"),
      { op: "link", from: "b", to: "a" },
      { op: "knowledge", name: "rule", project: "alpha", session: "a" },
      { op: "feedback", session: "a", knowledge: "rule" },
      page([["Rules", ["a"]]]),
      { op: "report", name: "week", project: "alpha", sources: ["a"], blocks: [["highlights", ["a"]]] },
      { op: "candidate", name: "tip", session: "a" },
      { op: "deleteSession", session: "a" },
    ],
    edges: [
      "knowledge_page:notes section_source[0] > session:a @alpha",
      "report:week section_source[highlights:0] > session:a @alpha",
      "report:week summary_source[] > session:a @alpha",
    ],
  },
  {
    name: "the source is voided, archived or superseded: its references stay",
    origin: "product",
    steps: [
      ...start,
      { op: "link", from: "b", to: "a" },
      { op: "void", session: "b" },
      { op: "knowledge", name: "old", project: "alpha", session: "a" },
      { op: "knowledge", name: "mid", project: "alpha", session: "a", supersedes: "old" },
      { op: "knowledge", name: "new", project: "alpha", supersedes: "mid" },
      { op: "knowledgeStatus", knowledge: "new", status: "archived" },
    ],
    edges: [
      "knowledge:mid source[] > session:a @alpha",
      "knowledge:mid supersedes[] > knowledge:old @alpha",
      "knowledge:new supersedes[] > knowledge:mid @alpha",
      "knowledge:old source[] > session:a @alpha",
      ...L("b", "a"),
    ],
  },
  {
    name: "a candidate is accepted, another rejected",
    origin: "product",
    steps: [
      ...start,
      { op: "candidate", name: "yes", session: "a" },
      { op: "decide", candidate: "yes", decision: "accept" },
      S("d"),
      { op: "candidate", name: "no", session: "d" },
      { op: "decide", candidate: "no", decision: "reject" },
    ],
    edges: [
      "candidate:no candidate_source[] > session:d @alpha",
      "candidate:yes candidate_source[] > session:a @alpha",
      "knowledge:yes-accepted source[] > session:a @alpha",
    ],
  },
  {
    name: "sources are deleted: page, report, project",
    origin: "product",
    steps: [
      ...start,
      P("beta"),
      S("d", "beta"),
      { op: "link", from: "d", to: "a" },
      { op: "link", from: "b", to: "a" },
      page([["Rules", ["a"]]]),
      { op: "report", name: "week", sources: ["a"] },
      { op: "deletePage", page: "notes" },
      { op: "deleteReport", report: "week" },
      { op: "deleteProject", project: "beta" },
    ],
    edges: L("b", "a"),
  },
  {
    name: "references across projects: a report of all projects and a link have no project",
    origin: "product",
    steps: [
      ...start,
      P("beta"),
      S("d", "beta"),
      { op: "link", from: "d", to: "a" },
      { op: "report", name: "all", sources: ["a", "d"], blocks: [["nextSteps", ["d"]]] },
    ],
    edges: [
      "report:all section_source[next_steps:0] > session:d @none",
      "report:all summary_source[] > session:a @none",
      "report:all summary_source[] > session:d @none",
      ...L("d", "a"),
    ],
  },
  {
    name: "either end of a link moves to another project: no edge is rewritten",
    origin: "sql",
    steps: [
      ...start,
      P("beta"),
      link("a", "b"),
      link("c", "a", { relation: "continues" }),
      { op: "moveSession", session: "a", project: "beta", frozen: true },
      { op: "moveSession", session: "b", project: "beta", frozen: true },
    ],
    edges: [...L("a", "b"), ...L("c", "a", "continues")],
  },
  {
    name: "an import maps the project of the same root, whose id is another one",
    origin: "product",
    steps: [
      ...on("laptop", ...start, { op: "link", from: "a", to: "b" }, { op: "export", project: "alpha", file: "laptop" }),
      P("alpha"),
      { op: "import", file: "laptop" },
    ],
    edges: L("a", "b"),
  },
  {
    name: "the source is imported first, its target later",
    origin: "product",
    steps: [
      ...on(
        "laptop",
        ...start,
        page([["Rules", ["a", "b"]]]),
        { op: "export", project: "alpha", file: "with a" },
        { op: "deleteSession", session: "a" },
        { op: "export", project: "alpha", file: "without a" },
      ),
      P("alpha"),
      { op: "import", file: "without a" },
      { op: "import", file: "with a" },
    ],
    edges: [
      "knowledge_page:notes section_source[0] > session:a @alpha",
      "knowledge_page:notes section_source[0] > session:b @alpha",
    ],
  },
  {
    name: "damaged and empty JSON: only what can be read is a reference",
    origin: "sql",
    steps: [
      ...start,
      page([["Rules", ["a"]]], "broken"),
      page([["Rules", ["a"]]], "object"),
      page([["Rules", ["a"]]], "mixed"),
      raw("knowledge_page:broken", { sections_json: '[{"sourceSessionIds":["{session:a}"' }),
      raw("knowledge_page:object", { sections_json: '{"0":{"sourceSessionIds":["{session:a}"]}}' }),
      raw("knowledge_page:mixed", {
        sections_json:
          '["{session:a}",null,{"sourceSessionIds":"{session:a}"},{"sourceSessionIds":[7,"","{session:b}"]}]',
      }),
      { op: "report", name: "week", project: "alpha", sources: ["a"], blocks: [["risks", ["a"]]] },
      raw("report:week", { source_session_ids_json: "", risks_json: '[{"sourceSessionIds":["{session:c}"]}]' }),
    ],
    edges: [
      "knowledge_page:mixed section_source[3] > session:b @alpha",
      "report:week section_source[risks:0] > session:c @alpha",
    ],
  },
  {
    name: "spellings of an issue number",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", [
        "Zero #0571 and #571",
        "Range #10-#12",
        "Path /pull/9 and /issues/8",
        "None: v#5 &#39; #1.2 #12345678 GH-26",
      ]),
    ],
    edges: [
      "outstanding_item:None: v#5 &#39; #1.2 #12345678 GH-26 source[] > session:a @alpha",
      "outstanding_item:Path /pull/9 and /issues/8 issue[] > issue:#8 @alpha",
      "outstanding_item:Path /pull/9 and /issues/8 issue[] > issue:#9 @alpha",
      "outstanding_item:Path /pull/9 and /issues/8 source[] > session:a @alpha",
      "outstanding_item:Range #10-#12 issue[] > issue:#10 @alpha",
      "outstanding_item:Range #10-#12 issue[] > issue:#11 @alpha",
      "outstanding_item:Range #10-#12 issue[] > issue:#12 @alpha",
      "outstanding_item:Range #10-#12 source[] > session:a @alpha",
      "outstanding_item:Zero #0571 and #571 issue[] > issue:#571 @alpha",
      "outstanding_item:Zero #0571 and #571 source[] > session:a @alpha",
    ],
  },
  {
    name: "a link changes kind, then turns the other way round",
    origin: "product",
    steps: [...start, link("a", "b"), link("a", "b", { relation: "continues" }), link("b", "a")],
    edges: L("b", "a"),
  },
  {
    name: "a link changes kind in place",
    origin: "product",
    steps: [...start, link("a", "b"), link("a", "b", { relation: "continues" })],
    edges: L("a", "b", "continues"),
  },
  {
    name: "a link row gets another end, at either side (only SQL keeps the row)",
    origin: "sql",
    steps: [
      ...start,
      S("d"),
      link("a", "b"),
      { op: "rewireLink", from: "a", to: "b", newTo: "c" },
      { op: "rewireLink", from: "a", to: "c", newFrom: "d" },
    ],
    edges: L("d", "c"),
  },
  {
    name: "a link is removed, then restored",
    origin: "product",
    steps: [...start, link("a", "b"), link("a", "b", { linked: false }), link("a", "b")],
    edges: L("a", "b"),
  },
  {
    name: "the from end of a link is deleted",
    origin: "product",
    steps: [...start, link("a", "b"), link("c", "b"), { op: "deleteSession", session: "a" }],
    edges: L("c", "b"),
  },
  {
    name: "the to end of a link is deleted",
    origin: "product",
    steps: [...start, link("a", "b"), link("a", "c"), { op: "deleteSession", session: "b" }],
    edges: L("a", "c"),
  },
  {
    name: "the confirmer is the last Session that applied the knowledge",
    origin: "product",
    steps: [
      ...start,
      S("d", "alpha", [], { day: 11 }),
      { op: "knowledge", name: "rule", project: "alpha" },
      { op: "feedback", session: "a", knowledge: "rule" },
      { op: "feedback", session: "d", knowledge: "rule" },
      { op: "feedback", session: "b", knowledge: "rule", kind: "contradicted" },
      { op: "void", session: "d" },
    ],
    edges: [
      "feedback:applied rule feedback_evidence[] > session:a @alpha",
      "feedback:applied rule feedback_evidence[] > session:d @alpha",
      "feedback:contradicted rule feedback_evidence[] > session:b @alpha",
      "knowledge:rule knowledge_confirmer[] > session:d @alpha",
    ],
  },
  {
    name: "the confirming Session is deleted: the knowledge no longer names it",
    origin: "product",
    steps: [
      ...start,
      { op: "knowledge", name: "rule", project: "alpha", session: "b" },
      { op: "feedback", session: "a", knowledge: "rule" },
      { op: "deleteSession", session: "a" },
    ],
    edges: ["knowledge:rule source[] > session:b @alpha"],
  },
  {
    name: "a reopened item keeps who closed it each time",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Close #571"]),
      S("b", "alpha", [], { day: 11 }),
      S("c", "alpha", [], { day: 12 }),
      { op: "resolve", session: "b", resolved: ["Close #571"] },
      { op: "reopen", text: "Close #571" },
      { op: "resolve", session: "c", resolved: ["Close #571"] },
    ],
    edges: [
      "item_event:Close #571 completed item_closer[] > session:b @alpha",
      "item_event:Close #571 completed item_closer[] > session:c @alpha",
      ...items("a", "Close #571"),
    ],
  },
  {
    name: "the closer is voided and deleted: the event still names it",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Close #571"]),
      S("b", "alpha", [], { day: 11, resolves: ["Close #571"] }),
      { op: "deleteSession", session: "b" },
    ],
    edges: ["item_event:Close #571 completed item_closer[] > session:b @alpha", ...items("a", "Close #571")],
  },
  {
    name: "the item's source is deleted: its events go, and the closer with them",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Close #571"]),
      S("b", "alpha", [], { day: 11 }),
      { op: "resolve", session: "b", resolved: ["Close #571"] },
      { op: "deleteSession", session: "a" },
    ],
    edges: [],
  },
  {
    name: "a cleanup verdict cites its evidence; reopening the item leaves it",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Read #567"]),
      S("b", "alpha", [], { day: 11 }),
      S("c", "alpha", [], { day: 12 }),
      { op: "cleanup", project: "alpha", text: "Read #567", evidence: ["b", "c"] },
      { op: "reopen", text: "Read #567" },
      { op: "void", session: "b" },
    ],
    edges: [
      "cleanup_evidence:Read #567 cleanup_evidence[] > session:b @alpha",
      "cleanup_evidence:Read #567 cleanup_evidence[] > session:c @alpha",
      ...items("a", "Read #567"),
    ],
  },
  {
    name: "an evidence Session is deleted: its evidence row goes, the other stays",
    origin: "product",
    steps: [
      P("alpha"),
      S("a", "alpha", ["Read #567"]),
      S("b", "alpha", [], { day: 11 }),
      S("c", "alpha", [], { day: 12 }),
      { op: "cleanup", project: "alpha", text: "Read #567", evidence: ["b", "c"] },
      { op: "deleteSession", session: "b" },
    ],
    edges: ["cleanup_evidence:Read #567 cleanup_evidence[] > session:c @alpha", ...items("a", "Read #567")],
  },
  {
    name: "two projects each have #571",
    origin: "product",
    steps: [P("alpha"), P("beta"), S("a", "alpha", ["Close #571"]), S("b", "beta", ["Read #571"])],
    edges: [
      ...items("a", "Close #571"),
      "outstanding_item:Read #571 issue[] > issue:#571 @beta",
      "outstanding_item:Read #571 source[] > session:b @beta",
    ],
  },
  {
    name: "a page and a report share one id: two sources, not one",
    origin: "sql",
    steps: [
      ...start,
      page([["Rules", ["a"]]]),
      { op: "report", name: "week", project: "alpha", sources: ["a"], blocks: [["risks", ["a"]]] },
      raw("report:week", { id: "{knowledge_page:notes}" }),
    ],
    edges: [
      "knowledge_page:notes section_source[0] > session:a @alpha",
      "report:notes section_source[risks:0] > session:a @alpha",
      "report:notes summary_source[] > session:a @alpha",
    ],
  },
];
