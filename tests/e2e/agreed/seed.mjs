// Puts the agreed file's own fictional records into the built product.
//   node --import ./tests/e2e/agreed/fake-now.mjs tests/e2e/agreed/seed.mjs <main|graph> <data.json> <url> <database>
// Sessions, projects, decision reviews and the report go through REST; Knowledge, pages and candidates have no
// REST write, so they go through the storage package as an Agent's would.
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

const [mode, dataFile, base, database] = process.argv.slice(2);
const input = JSON.parse(readFileSync(dataFile, "utf8"));
const TZ = "+08:00"; // The agreed times carry no zone; server and browser both run in Asia/Taipei.
const at = (local) => new Date(`${local}:00${TZ}`).toISOString();

async function call(method, path, data) {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${text.slice(0, 600)}`);
  return text ? JSON.parse(text) : null;
}

const parent = mkdtempSync(join(tmpdir(), "agreed-fictional-"));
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

async function seedMain({ data, extra }) {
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
      globalThis.setAgreedClock(at(`${k.updated}T13:00`));
      const x = extra.know[k.id] ?? {};
      const saved = store.recordKnowledge({
        projectRoot: projects[k.project].root,
        idempotencyKey: `agreed-${k.id}`,
        kind: kinds[k.kind],
        title: k.title,
        body: k.body,
        sessionId: sessions[k.sources[0]],
        appliesTo: k.applies,
        ...(x.tags ? { tags: x.tags } : {}),
      });
      globalThis.setAgreedClock();
      knowledge[k.id] = saved.knowledge?.id ?? saved.id;
    });

  // Oldest first, so the record a later one continues is there to be named.
  for (const s of [...data.sessions].reverse()) {
    const p = projects[s.project];
    const end = new Date(at(s.at));
    const work = extra.work[s.id] ?? {};
    const saved = await call("POST", "/api/work/finalize", {
      projectRoot: p.root,
      idempotencyKey: `agreed-${s.id}`,
      title: s.title,
      summary: s.summary,
      startedAt: new Date(end.getTime() - s.minutes * 60_000).toISOString(),
      completedAt: end.toISOString(),
      changedFiles: s.files,
      verification: {
        status: s.verify === "partial" ? "passed" : s.verify,
        ...(s.checks.length ? { summary: s.checks.join("；") } : {}),
        ...(s.gaps.length && s.verify !== "not_run" ? { gaps: s.gaps } : {}),
      },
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
      ...(sessions[s.related?.[0]] ? { parentSessionId: sessions[s.related[0]] } : {}),
      ...(work.verifyLog
        ? { events: work.verifyLog.map(([, title, summary]) => ({ type: "note", summary: `${title}：${summary}` })) }
        : {}),
      ...(work.diagram ? { diagrams: [diagram(extra.diagram)] } : {}),
    });
    sessions[s.id] = saved.session.id;
    for (const [kind, summary, reference] of work.evidence ?? [])
      await call("POST", `/api/sessions/${saved.session.id}/evidence`, {
        sessionId: saved.session.id,
        kind,
        reference,
        summary,
      });
    // Knowledge is written after its first source, dated as the agreed file dates it.
    for (const k of data.knowledge) if (k.sources[0] === s.id) record(k);
  }

  await reviewDecisions(
    new Map(
      data.sessions.flatMap((s) => s.decisions.filter((d) => d.status === "已確認").map((d) => [d.text, "confirmed"])),
    ),
  );

  // How often later work reported each entry useful or wrong. A finalize can only report entries that exist
  // when it is written, so the reports are set down as the rows a finalize writes.
  const db = new DatabaseSync(database);
  const report = db.prepare(
    "INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (const k of data.knowledge) {
    for (const [s, verdict] of extra.know[k.id]?.used ?? []) {
      const kind = verdict === "有用" ? "applied" : "contradicted";
      report.run(
        `agreed-${k.id}-${s}`,
        knowledge[k.id],
        projects[k.project].id,
        sessions[s],
        kind,
        at(data.sessions.find((x) => x.id === s).at),
      );
    }
  }
  db.close();

  const slugs = { p1: "login-account", p2: "checkout-shipping", p3: "time-zones", p4: "sync-integrity" };
  for (const page of data.pages) {
    const root = projects[page.project].root;
    const slug = slugs[page.id];
    const x = extra.page[page.id] ?? {};
    withStore((store) => {
      // A page saved before the later work has that work still to take in.
      if (x.fresh) globalThis.setAgreedClock(at("2026-12-24T09:00"));
      store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: page.title, question: `${page.title}？` });
      nextMillisecond();
      const context = store.getKnowledgePageContext({ projectRoot: root, slug });
      if (context.outcome !== "knowledge_page_context") throw new Error(`${page.title}: ${context.outcome}`);
      const sections = page.sections.map((section) => ({
        heading: section.heading,
        content: section.text,
        sourceSessionIds: section.sources.map((id) => sessions[id]),
      }));
      if (x.used) {
        // Filled out to the agreed share of the page's size; the comparison leaves these sections out.
        let room = Math.round((8000 * x.used) / 100) - sections.reduce((n, s) => n + s.content.length, 0);
        for (let i = 1; room > 0; i += 1, room -= 3900)
          sections.push({
            heading: `（填字）${i}`,
            content: `（填字）${"內".repeat(Math.min(room, 3900) - 4)}`,
            sourceSessionIds: sections[0].sourceSessionIds,
          });
      }
      store.saveKnowledgePage({
        projectRoot: root,
        slug,
        idempotencyKey: `agreed-${page.id}`,
        reviewToken: context.reviewToken,
        sections,
      });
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

  const requested = await call("POST", "/api/reports/synthesis-requests", {
    period: "week",
    date: data.now.slice(0, 10),
  });
  await call("GET", `/api/reports/synthesis-requests/${requested.request.id}/context`);
  const block = (b) => ({ title: b.title, detail: b.text, sourceSessionIds: b.from.map((id) => sessions[id]) });
  const [highlights, risks, decisions, nextSteps] = extra.synth.blocks.map((b) => [block(b)]);
  await call("POST", "/api/reports/summaries", {
    requestId: requested.request.id,
    title: extra.synth.title,
    executiveSummary: extra.synth.summary,
    themes: [],
    highlights,
    verification: [],
    risks,
    decisions,
    nextSteps,
    sourceSessionIds: ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"].map((id) => sessions[id]),
    generatedByAgent: "claude",
    promptVersion: "agreed-v1",
  });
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
      const saved = await call("POST", "/api/work/finalize", {
        projectRoot: root,
        idempotencyKey: `agreed-${thread.id}-${work.no}`,
        title: work.title,
        summary: work.summary,
        startedAt: new Date(end.getTime() - work.minutes * 60_000).toISOString(),
        completedAt: end.toISOString(),
        changedFiles: work.files.map(([, path]) => path),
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
      });
      ids[work.no] = saved.session.id;
      for (const d of work.decisions)
        if (d.state !== "p") reviews.set(d.text, d.state === "c" ? "confirmed" : "rejected");
      for (const title of work.knows) {
        if (recorded.has(title)) continue;
        recorded.add(title);
        withStore((store) =>
          store.recordKnowledge({
            projectRoot: root,
            idempotencyKey: `agreed-graph-${recorded.size}`,
            kind: "pattern",
            title,
            body: title,
            sessionId: ids[work.no],
          }),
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
