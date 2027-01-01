// Puts the agreed file's own fictional records into the built product.
//   node --import ./tests/e2e/agreed/fake-now.mjs tests/e2e/agreed/seed.mjs <main|graph> <data.json> <url> <database>
// Everything the product can store is stored: projects, reviews, evidence and the report go through REST; Sessions,
// Knowledge, pages and candidates go through the storage package as an Agent's calls do, because only an Agent's call
// says which Agent it is.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { finalizeSessionInputSchema } from "../../../packages/schema/dist/index.js";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { nextTask } from "../../helpers/waits.ts";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.ts";

const [mode, dataFile, base, database] = process.argv.slice(2);
const input = JSON.parse(readFileSync(dataFile, "utf8"));
const TZ = "+08:00"; // The agreed times carry no zone; server and browser both run in Asia/Taipei.
const at = (local) => new Date(`${local}:00${TZ}`).toISOString();

async function call(method, path, data) {
  // The storage calls block the loop; a connection the server closed meanwhile must be seen as closed first.
  await nextTask();
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}

const parent = makeTemporaryDirectory("agreed-fictional-");
const projects = {};
async function addProjects(list) {
  for (const p of list) {
    const root = join(parent, p.path);
    mkdirSync(root);
    const { id } = await call("POST", "/api/projects", { name: p.name, rootPath: root });
    await call("PATCH", `/api/projects/${id}`, {
      status: "tracked",
      ...(p.id === "shop" ? { repositoryUrl: "https://git.example.com/bay-books" } : {}),
    });
    projects[p.id] = { id, root, name: p.name };
  }
}

const withStore = (task) => {
  const store = new WorkIntelligenceStore(database, { backup: { directory: `${database}-agent-backups` } });
  try {
    return task(store);
  } finally {
    store.close();
  }
};

/** A write in the same millisecond as the read before it would still need review (#697). */
const nextMillisecond = () => {
  for (const start = Date.now(); Date.now() === start;);
};

const CHANGES = { A: "added", M: "modified", D: "deleted", R: "renamed" };
const CLIENTS = { Claude: "claude-code", Codex: "codex" };

/** One finished piece of work, saved by the Agent that did it. `changes` is [letter, path, former path]. */
function finalize(store, { agent, changes, ...input }) {
  const known = changes.filter(([how]) => how);
  const saved = store.finalizeSession(
    finalizeSessionInputSchema.parse({
      ...input,
      changedFiles: changes.map(([, path]) => path),
      changedFileChanges: known.map(([how, path, previousPath]) => ({
        path,
        status: CHANGES[how],
        ...(previousPath ? { previousPath } : {}),
      })),
    }),
    { agentClient: CLIENTS[agent] },
  );
  if (!saved.session) throw new Error(`${input.title}: ${JSON.stringify(saved).slice(0, 400)}`);
  return saved.session;
}

/** The reviews the agreed records carry: `confirmed` and `rejected` decisions, by their text. */
async function reviewDecisions(states) {
  let cursor = "";
  do {
    const page = await call("GET", `/api/session-decisions?limit=100${cursor}`);
    for (const decision of page.items ?? []) {
      const reviewStatus = states.get(decision.text);
      if (!reviewStatus) continue;
      const root = Object.values(projects).find((p) => p.id === decision.projectId)?.root;
      await call("PATCH", `/api/session-decisions/${decision.id}/review`, {
        decisionId: decision.id,
        projectRoot: root,
        reviewStatus,
      });
    }
    cursor = page.nextCursor ? `&cursor=${encodeURIComponent(page.nextCursor)}` : "";
  } while (cursor);
}

const PAGE_LIMIT = 8000;
const SECTION_LIMIT = 3900;
const size = (sections) => sections.reduce((total, section) => total + section.content.length, 0);

const told = ({ title, summary, decisions, gaps }) =>
  [
    `${title}。${summary}`,
    ...(decisions.length ? [`決定：${decisions.map((d) => (d.why ? `${d.text}，${d.why}` : d.text)).join("；")}`] : []),
    ...(gaps.length ? [`還沒驗：${gaps.join("；")}`] : []),
  ].join("\n\n");

/** The project's earlier work told in order, up to `room` characters: what a nearly full page is full of. */
function storySections(history, room, sourceSessionIds) {
  const sections = [];
  let left = room;
  // Long stories only: a page also has a limit on sections, and it is the text that should run out first.
  const long = history.filter(({ works }) => works.length > 7).sort((a, b) => a.works.length - b.works.length);
  for (const { title, works } of long) {
    let content = "";
    let part = 0;
    const close = () => {
      if (!content) return;
      part += 1;
      sections.push({ heading: part > 1 ? `${title}（${part}）` : title, content, sourceSessionIds });
      content = "";
    };
    for (const line of works.map(told)) {
      if (line.length + 2 > left) break;
      if (content.length + line.length + 2 > SECTION_LIMIT) close();
      content += content ? `\n\n${line}` : line;
      left -= line.length + 2;
    }
    close();
  }
  return sections;
}

async function seedMain({ data, extra, history }) {
  await addProjects(data.projects);
  const origin = {
    "Agent 自主決定": "agent_autonomous",
    使用者要求: "user_requested",
    "Agent 建議": "agent_autonomous",
  };
  const kinds = { 決策: "decision", 慣例: "pattern", 事實: "pattern", 注意: "gotcha" }; // The product has no 事實.
  const sessions = {};
  const knowledge = {};

  const record = (k) =>
    withStore((store) => {
      const x = extra.know[k.id] ?? {};
      const root = projects[k.project].root;
      globalThis.setAgreedClock(at(`${k.updated}T${x.old ? "09:00" : "13:00"}`));
      const saved = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `agreed-${k.id}`,
          kind: kinds[k.kind],
          title: k.title,
          body: x.old ?? k.body,
          sessionId: sessions[k.sources[0]],
          appliesTo: k.applies,
          ...(x.tags ? { tags: x.tags } : {}),
        },
        "agent",
      );
      const id = saved.knowledge?.id ?? saved.id;
      if (x.old) {
        // The earlier wording, then the present one, so the entry has a history.
        globalThis.setAgreedClock(at(`${k.updated}T13:00`));
        store.updateKnowledge({ projectRoot: root, knowledgeId: id, body: k.body }, "agent");
      }
      if (x.convention) store.setKnowledgeConvention({ projectRoot: root, knowledgeId: id, confirmed: true });
      globalThis.setAgreedClock();
      knowledge[k.id] = id;
    });

  // A record is saved after the one it continues and after every entry it reports as useful or wrong; the entries
  // themselves are written right after the work they come from.
  const reported = (id, verdict) =>
    data.knowledge
      .filter((k) => k.sources[0] !== id && extra.know[k.id]?.used?.some(([s, v]) => s === id && v === verdict))
      .map((k) => k.id);
  const needs = (s) => [...reported(s.id, "有用"), ...reported(s.id, "不成立")].map((k) => sourceOf.get(k));
  const sourceOf = new Map(data.knowledge.map((k) => [k.id, k.sources[0]]));
  const slugs = { p1: "login-account", p2: "checkout-shipping", p3: "time-zones", p4: "sync-integrity" };
  const written = new Set();
  async function savePage(page) {
    written.add(page.id);
    const root = projects[page.project].root;
    const slug = slugs[page.id];
    const x = extra.page[page.id] ?? {};
    const sections = page.sections.map((section) => ({
      heading: section.heading,
      content: section.text,
      sourceSessionIds: section.sources.map((id) => sessions[id]),
    }));
    if (x.used)
      sections.push(
        ...storySections(
          history,
          Math.round((PAGE_LIMIT * x.used) / 100) - size(sections),
          sections[0].sourceSessionIds,
        ),
      );
    withStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: page.title, question: `${page.title}？` });
      for (let version = 1; version <= page.version; version += 1) {
        // Earlier versions held less; the last one is the agreed page, saved after the work it is written from.
        const days = page.version - version;
        const last = page.updated === data.now.slice(0, 10) ? data.now : `${page.updated}T23:50`;
        globalThis.setAgreedClock(new Date(Date.parse(at(last)) - days * 86_400_000).toISOString());
        if (!days && last === data.now) globalThis.setAgreedClock();
        nextMillisecond();
        const context = store.getKnowledgePageContext({ projectRoot: root, slug });
        if (context.outcome !== "knowledge_page_context") throw new Error(`${page.title}: ${context.outcome}`);
        const saved = store.saveKnowledgePage({
          projectRoot: root,
          slug,
          idempotencyKey: `agreed-${page.id}-${version}`,
          reviewToken: context.reviewToken,
          sections: days ? [{ ...sections[0], content: `第 ${version} 次整理：${sections[0].content}` }] : sections,
        });
        if (saved.outcome !== "knowledge_page_saved") throw new Error(`${page.title}: ${JSON.stringify(saved)}`);
      }
      globalThis.setAgreedClock();
    });
    // A cited record whose summary changed after the save leaves the page to be checked.
    if (x.doubt) {
      const id = sessions[page.sections[0].sources[0]];
      const s = data.sessions.find((item) => item.id === page.sections[0].sources[0]);
      await call("PATCH", `/api/sessions/${id}/summary`, {
        sessionId: id,
        idempotencyKey: `${page.id}-a`,
        summary: `${s.summary}（已補充）`,
        mode: "replace",
      });
      await call("PATCH", `/api/sessions/${id}/summary`, {
        sessionId: id,
        idempotencyKey: `${page.id}-b`,
        summary: s.summary,
        mode: "replace",
      });
    }
  }

  const linked = new Set();
  /** Links the related records that are both stored, so a page written later does not see them change. */
  function linkSaved() {
    for (const s of data.sessions)
      for (const other of s.related) {
        const pair = [s.id, other].sort().join(" ");
        if (linked.has(pair) || !sessions[s.id] || !sessions[other]) continue;
        linked.add(pair);
        const later = [s, data.sessions.find((item) => item.id === other)].map((item) => item.at).sort()[1];
        globalThis.setAgreedClock(at(later));
        withStore((store) =>
          store.linkSessions(
            {
              sessionId: sessions[s.id],
              relatedSessionId: sessions[other],
              relation: "related",
              linked: true,
            },
            "agent",
          ),
        );
        globalThis.setAgreedClock();
      }
  }
  const waiting = [...data.sessions].reverse();
  while (waiting.length > 0) {
    const s = waiting.splice(
      waiting.findIndex((candidate) => needs(candidate).every((id) => sessions[id])),
      1,
    )[0];
    // A page with new material was last written before the day's work on its project.
    for (const page of data.pages)
      if (extra.page[page.id]?.fresh && page.project === s.project && s.at > `${page.updated}T23:59`)
        if (!written.has(page.id)) await savePage(page);
    const end = new Date(at(s.at));
    const work = extra.work[s.id] ?? {};
    const partial = s.verify === "partial" || s.verify === "failed";
    const verification = {
      status: s.verify === "partial" ? "passed" : s.verify,
      ...(partial && s.gaps.length && !work.verifyLog ? { gaps: s.gaps } : {}),
    };
    const changes = [
      ...s.files.map((path) => [extra.change[s.id]?.[path], path]),
      ...(extra.moreFiles[s.id] ?? []).map(([path, how, before]) => [how, path, before]),
    ];
    // Written when it was done, so what is saved later that day is newer than it.
    globalThis.setAgreedClock(end.toISOString());
    const saved = withStore((store) =>
      finalize(store, {
        agent: s.agent,
        changes,
        projectRoot: projects[s.project].root,
        idempotencyKey: `agreed-${s.id}`,
        title: s.title,
        summary: s.summary,
        startedAt: new Date(end.getTime() - s.minutes * 60_000).toISOString(),
        completedAt: end.toISOString(),
        verification,
        workSummary: {
          outcomes: s.done,
          scope: [],
          // A decision has no field for its reason.
          decisions: s.decisions.map((d, i) => ({
            text: s.id === "s1" && i === 0 ? data.attention[0].title : d.text,
            origin: origin[d.origin] ?? "agent_autonomous",
          })),
          verification: s.checks,
          nextSteps: s.next,
        },
        ...(work.branch ? { git: { branch: work.branch } } : {}),
        externalSessionId: `agreed-${s.id}`,
        events: [
          { type: "planning", summary: "開始工作" },
          {
            type: "execution",
            summary: `改了 ${changes.length} 個檔案`,
            // The value is masked before it is stored, which is what the record then says of itself.
            ...(work.redacted ? { details: { mail: "MAIL_API_KEY=example-not-a-real-key-0000" } } : {}),
          },
        ],
        appliedKnowledgeIds: reported(s.id, "有用").map((k) => knowledge[k]),
        contradictedKnowledgeIds: reported(s.id, "不成立").map((k) => knowledge[k]),
        ...(work.diagram ? { diagrams: [diagram(extra.diagram)] } : {}),
      }),
    );
    sessions[s.id] = saved.id;
    withStore((store) => {
      for (const [kind, summary, reference] of work.evidence ?? [])
        store.attachEvidence({
          sessionId: saved.id,
          kind: { 測試: "test", 畫面: "screenshot", 指令: "command" }[kind] ?? kind,
          reference,
          summary,
        });
      // The gap found after the work was saved, as the agreed record tells it.
      if (!work.verifyLog) return;
      globalThis.setAgreedClock(at(`${s.at.slice(0, 10)}T12:50`));
      store.updateSessionVerification(saved.id, { status: "passed", gaps: s.gaps }, "web");
    });
    globalThis.setAgreedClock();
    for (const k of data.knowledge) if (k.sources[0] === s.id) record(k);
    linkSaved();
  }
  await reviewDecisions(
    new Map(
      data.sessions.flatMap((s) => s.decisions.filter((d) => d.status === "已確認").map((d) => [d.text, "confirmed"])),
    ),
  );

  for (const page of data.pages) if (!written.has(page.id)) await savePage(page);

  const candidate = data.attention.find((a) => a.kind === "candidate");
  withStore((store) => {
    store.requestKnowledgeCandidates(projects[candidate.project].root);
    const context = store.getKnowledgeCandidateContext({ projectRoot: projects[candidate.project].root });
    if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
    store.submitKnowledgeCandidates({
      requestId: context.request.id,
      candidates: [
        {
          sourceSessionId: sessions[candidate.session],
          kind: "decision",
          title: candidate.title,
          body: "先用事件所在地的時間展開每一次，再換算。",
          rationale: candidate.why,
        },
      ],
    });
  });

  const report = (time) => {
    const when = `${data.now.slice(0, 10)}T${time}`;
    const done = (ids) =>
      ids.filter((id) => data.sessions.find((s) => s.id === id).at < when).map((id) => sessions[id]);
    globalThis.setAgreedClock(at(when));
    withStore((store) => {
      const { request } = store.createReportSynthesisRequest({ period: "week", date: data.now.slice(0, 10) });
      store.getReportSynthesisContext({ requestId: request.id });
      nextMillisecond();
      const [highlights, risks, decisions, nextSteps] = extra.synth.blocks.map((b) => [
        { title: b.title, detail: b.text, sourceSessionIds: done(b.from) },
      ]);
      store.saveReportSummary({
        requestId: request.id,
        title: extra.synth.title,
        executiveSummary: extra.synth.summary,
        themes: [],
        highlights,
        verification: [],
        risks,
        decisions,
        nextSteps,
        sourceSessionIds: done(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]),
        generatedByAgent: "claude",
        promptVersion: "agreed-v1",
      });
    });
    globalThis.setAgreedClock();
  };
  // The present report and the one before it.
  report("10:30");
  report("13:05");
}

/** The diagram in the product's architecture format. */
function diagram(source) {
  return {
    title: "登入流程",
    kind: "architecture",
    formatVersion: 1,
    source: JSON.stringify({
      version: 1,
      groups: source.groups.map((label, i) => ({ id: `g${i}`, label })),
      nodes: source.nodes.map(([id, label, group]) => ({ id, label, groupId: `g${group}` })),
      edges: source.edges.map(([from, to], i) => ({ id: `e${i}`, from, to })),
    }),
  };
}

async function seedGraph({ threads, projects: list, singles }) {
  await addProjects(list);
  const reviews = new Map();
  const recorded = new Set();
  for (const thread of threads) {
    const root = projects[thread.project].root;
    const ids = {};
    for (const work of [...thread.works].sort((a, b) => a.no - b.no)) {
      const end = new Date(at(work.at.replace(" ", "T")));
      const saved = withStore((store) =>
        finalize(store, {
          agent: thread.agent,
          changes: work.files,
          projectRoot: root,
          idempotencyKey: `agreed-${thread.id}-${work.no}`,
          title: work.title,
          summary: work.summary,
          startedAt: new Date(end.getTime() - work.minutes * 60_000).toISOString(),
          completedAt: end.toISOString(),
          verification: {
            status: work.verify === "partial" ? "passed" : work.verify,
            ...(work.gaps.length ? { gaps: work.gaps } : {}),
          },
          workSummary: {
            outcomes: [],
            scope: [],
            decisions: work.decisions.map((d) => ({
              text: d.text,
              origin: d.by === "u" ? "user_requested" : "agent_autonomous",
            })),
            verification: [],
            nextSteps: work.open,
          },
          ...(work.up ? { parentSessionId: ids[work.up] } : {}),
        }),
      );
      ids[work.no] = saved.id;
      for (const d of work.decisions)
        if (d.state !== "p") reviews.set(d.text, d.state === "c" ? "confirmed" : "rejected");
      for (const title of work.knows) {
        if (recorded.has(title)) continue;
        recorded.add(title);
        withStore((store) =>
          store.recordKnowledge(
            {
              projectRoot: root,
              idempotencyKey: `agreed-graph-${recorded.size}`,
              kind: "pattern",
              title,
              body: title,
              sessionId: ids[work.no],
            },
            "agent",
          ),
        );
      }
    }
  }
  // Work that continues nothing, which the list only counts.
  for (let i = 1; i <= singles; i += 1)
    await call("POST", "/api/work/finalize", {
      projectRoot: Object.values(projects)[0].root,
      idempotencyKey: `agreed-single-${i}`,
      title: `單獨的工作 ${i}`,
      summary: "單獨的工作。",
      completedAt: at("2026-08-01T10:00"),
      changedFiles: [],
      verification: { status: "not_run" },
    });
  await reviewDecisions(reviews);
}

await (mode === "graph" ? seedGraph : seedMain)(input);
process.stdout.write(JSON.stringify({ projects }));
