// The product's own answers, written as the values the agreed file draws from. Values only: text, time, count and
// order. Anything about how it looks belongs to neither this file nor the page function below, and `assertPlain`
// refuses it.

const KIND = { decision: "決策", pattern: "慣例", gotcha: "注意", workflow: "操作流程", skill: "技能" };
const ORIGIN = { agent_autonomous: "Agent 自主決定", user_requested: "使用者要求" };
const REVIEW = { pending: "待確認", confirmed: "已確認", rejected: "已推翻" };
const REVIEW_LETTER = { pending: "p", confirmed: "c", rejected: "r" };
const CHANGE = { added: "A", modified: "M", deleted: "D", renamed: "R" };
const EVIDENCE = { test: "測試", screenshot: "畫面", command: "指令", file: "檔案", log: "紀錄" };
const AGENT = { "claude-code": "Claude Code", codex: "Codex" };
const STATE = { tracked: "on", paused: "paused" };
const VERIFICATION = { passed: "驗證通過", partial: "部分驗證", failed: "驗證失敗", not_run: "沒有驗證" };
const DAY = 86_400_000;

/** `2026-12-25T11:52` in Taipei, which is how the agreed file writes a time. */
const local = (iso) => new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 16);
const NOW = "2026-12-25T14:30";
const midnight = (at) => Date.parse(`${at.slice(0, 10)}T00:00Z`);
const ago = (at) => Math.round((midnight(NOW) - midnight(at)) / DAY);
const day = (at) => ["今天", "昨天"][ago(at)] ?? `${+at.slice(5, 7)} 月 ${+at.slice(8, 10)} 日`;
const when = (at) => `${day(at)} ${at.slice(11, 16)}`;

async function read(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.json();
}

/** A session saved as passed that still names what was not checked is shown as partly checked. */
const verifyOf = ({ status, gaps = [] }) => (status === "passed" && gaps.length ? "partial" : status);

function sessionValues(detail, idOf) {
  const { session, decisions, evidence, knowledge, links, diagrams, verificationHistory = [] } = detail;
  const changes = session.changedFileChanges ?? [];
  const old = new Set(changes.map((c) => c.previousPath).filter(Boolean));
  const renamed = changes.filter((c) => c.previousPath);
  const files = session.changedFiles.filter((f) => !old.has(f) && !renamed.some((c) => c.path === f));
  const at = local(session.completedAt);
  const last = verificationHistory[0];
  return {
    session: {
      id: idOf.session(session),
      project: idOf.project(session.projectId),
      title: session.title,
      at,
      minutes: Math.round((Date.parse(session.completedAt) - Date.parse(session.startedAt)) / 60_000),
      agent: AGENT[session.agentClient] ?? session.agentClient,
      verify: verifyOf(session.verification),
      summary: session.summary,
      done: session.workSummary.outcomes,
      decisions: decisions.map((d) => ({
        text: d.text,
        why: "",
        origin: ORIGIN[d.origin] ?? "",
        status: REVIEW[d.reviewStatus],
      })),
      checks: session.workSummary.verification,
      gaps: session.verification.gaps ?? [],
      files,
      filesTotal: files.length + renamed.length,
      next: session.workSummary.nextSteps,
      knowledge: knowledge.map(idOf.knowledge),
      related: links.items.map((l) => idOf.session({ title: l.title })),
    },
    work: {
      branch: session.gitBranch ?? "",
      commits: [],
      redacted: session.redactionCount ?? 0,
      diagram: diagrams.length > 0,
      evidence: evidence.map((e) => [EVIDENCE[e.kind] ?? e.kind, e.summary, e.reference]),
      gone: [],
      ...(last && {
        verifyLog: [
          [
            when(local(last.createdAt)),
            `${VERIFICATION[verifyOf(last.previous)]} → ${VERIFICATION[verifyOf(last.resulting)]}`,
            "",
          ],
        ],
      }),
    },
    change: Object.fromEntries(changes.filter((c) => !c.previousPath).map((c) => [c.path, CHANGE[c.status]])),
    more: renamed.map((c) => [c.path, CHANGE[c.status], c.previousPath]),
  };
}

/** What happened to an item, by day: written down, and reported wrong. The report counts both for its period. */
const knowledgeEvents = ({ createdAt, review }, id) => [
  [local(createdAt).slice(0, 10), id, "new"],
  ...(review ? [[local(review.at).slice(0, 10), id, "refuted"]] : []),
];

function knowledgeValues(item, idOf, titles, history) {
  const { confirmed = 0, contradicted = 0 } = item.evidence ?? {};
  const reports = [];
  if (item.lastConfirmedSessionId) reports.push([titles.get(item.lastConfirmedSessionId), "有用"]);
  if (item.review?.sessionId) reports.push([titles.get(item.review.sessionId), "不成立"]);
  const stale = item.possiblyStale;
  return {
    entry: {
      id: idOf.knowledge(item),
      project: idOf.project(item.projectId),
      kind: KIND[item.kind],
      title: item.title,
      body: item.body,
      applies: item.appliesTo,
      status: stale || item.review ? "stale" : "active",
      confirms: confirmed,
      refutes: contradicted,
      sources: [titles.get(item.sessionId)].filter(Boolean),
      updated: local(item.updatedAt).slice(0, 10),
      ...(stale && { staleWhy: `${day(local(stale.completedAt))}的工作改了 ${stale.paths.join("、")}` }),
    },
    extra: {
      tags: item.tags.length ? item.tags : undefined,
      convention: Boolean(item.conventionConfirmedAt),
      used: reports.length ? reports : undefined,
      old: history.find((entry) => entry.action === "updated")?.before.body,
    },
  };
}

/** `pageLimit` is the most a page holds; the product counts the same text. */
function pageValues(page, idOf, titles, pageLimit) {
  const used = Math.floor((page.sections.reduce((n, s) => n + s.content.length, 0) / pageLimit) * 100);
  return {
    page: {
      id: idOf.page(page),
      project: idOf.project(page.projectId),
      title: page.title,
      version: page.version,
      updated: local(page.sourcedThrough ?? page.updatedAt).slice(0, 10),
      unread: 0,
      sections: page.sections.map((s) => ({
        heading: s.heading,
        text: s.content,
        sources: s.sourceSessionIds.map((id) => titles.get(id)).filter(Boolean),
      })),
    },
    extra: {
      used,
      ...(page.status === "has_new_data" && { fresh: `這一頁寫好之後又有 ${page.newSessionCount} 次工作` }),
      ...(page.needsReview && { doubt: "有來源工作的結論後來改過" }),
    },
    upkeep: {
      question: page.question,
      checked: when(local(page.checkedThrough?.completedAt ?? page.sourcedThrough)),
    },
  };
}

function attentionValues({ item, index, idOf, sessions, titles, knowledge, open }) {
  const at = local(item.updatedAt);
  const base = { id: `a${index + 1}`, project: idOf.project(item.projectId), title: item.title, at };
  if (item.kind === "decision") {
    return { ...base, kind: "decision", why: "Agent 自己決定的，還沒有人確認", session: titles.get(item.sessionId) };
  }
  if (item.kind === "knowledge") {
    const entry = knowledge.find((k) => k.title === item.title);
    // The answer says it was reported wrong, not which files changed; that is read with the record.
    const reported = item.reason === "review" ? "有一次工作回報它不成立" : "相關的檔案後來改過，可能不成立了";
    const { possiblyStale: stale, review } = entry.record;
    return {
      ...base,
      kind: "stale",
      why: reported,
      knowledge: entry.id,
      session: titles.get(stale?.sessionId ?? review?.sessionId),
    };
  }
  if (item.kind === "knowledge_page") {
    return { ...base, kind: "page", why: "有來源工作的結論後來改過", session: sessions[0].id };
  }
  const project = open.filter((o) => o.projectId === item.projectId && o.status === "pending");
  const [only] = project;
  const words =
    item.count === 1
      ? { title: only.text, why: `結案時留下，已經 ${ago(at)} 天`, session: titles.get(only.sourceSessionId) }
      : { title: `還有 ${item.count} 件沒做完`, why: `最近留下：${day(at)}`, session: sessions[0].id };
  return { ...base, kind: "open", ...words };
}

async function mainValues(url) {
  const [list, projects, open, entries, pages, candidates, attention, days, reports] = await Promise.all([
    read(`${url}/api/sessions?limit=50`),
    read(`${url}/api/projects`),
    read(`${url}/api/outstanding-items`),
    read(`${url}/api/knowledge?limit=50`),
    read(`${url}/api/knowledge-pages`),
    read(`${url}/api/knowledge/candidates`),
    read(`${url}/api/attention`),
    read(`${url}/api/insights/activity?from=2026-09-27&to=2026-12-25`),
    read(`${url}/api/reports/summaries?period=week&date=2026-12-25&currentOnly=false`),
  ]);
  const details = await Promise.all(list.items.map((s) => read(`${url}/api/sessions/${s.id}`)));
  const roots = new Map(projects.map((p) => [p.id, p.rootPath]));
  const histories = await Promise.all(
    entries.items.map((k) =>
      read(`${url}/api/knowledge/${k.id}/history?projectRoot=${encodeURIComponent(roots.get(k.projectId))}`),
    ),
  );
  // How many of a project's works miss their files or their verification.
  const gaps = await Promise.all(
    projects.map((p) => read(`${url}/api/backfill/metadata/preview?projectRoot=${encodeURIComponent(p.rootPath)}`)),
  );
  return { list, projects, gaps, open, entries, histories, pages, candidates, attention, days, reports, details };
}

/** `known` is the agreed file's own list of names, so its identifiers stay the ones its links use. */
function mainLayer(answers, known, pageLimit) {
  const byTitle = (rows, what) => (item) => {
    const row = rows.find((r) => (r.title ?? r.name) === (item.title ?? item.name));
    if (!row) throw new Error(`the agreed file has no ${what} called ${item.title ?? item.name}`);
    return row.id;
  };
  const projectIds = new Map(answers.projects.map((p) => [p.id, byTitle(known.projects, "project")(p)]));
  const idOf = {
    project: (id) => projectIds.get(id),
    session: byTitle(known.sessions, "session"),
    knowledge: byTitle(known.knowledge, "knowledge"),
    page: byTitle(known.pages, "page"),
  };
  const titles = new Map(answers.list.items.map((s) => [s.id, idOf.session(s)]));
  const sessions = answers.details.map((d) => sessionValues(d, idOf));
  const entries = answers.entries.items.map((k, i) => ({
    ...knowledgeValues(k, idOf, titles, answers.histories[i].history.items),
    record: k,
  }));
  // The API groups pages by a random project id; the agreed file lists its projects in one order everywhere.
  const place = (page) => known.projects.findIndex((project) => project.id === idOf.project(page.projectId));
  const pages = [...answers.pages.items]
    .sort((a, b) => place(a) - place(b))
    .map((p) => pageValues(p, idOf, titles, pageLimit));
  const knowledge = entries.map(({ entry, record }) => ({ ...entry, record }));
  const shared = { idOf, sessions: sessions.map((s) => s.session), titles, knowledge, open: answers.open.items };
  const attention = answers.attention.items.map((item, index) => attentionValues({ item, index, ...shared }));
  // The two lists read different answers: this one is given the paths that changed.
  const why = (a) => {
    const changed = knowledge.find((k) => k.id === a.knowledge)?.staleWhy;
    return changed ? `${changed}，這條知識可能不成立了` : a.why;
  };
  const waiting = attention
    .filter((a) => a.kind === "decision" || a.kind === "stale")
    .map((a) => ({ ...a, why: why(a) }));
  waiting.sort((a, b) => (a.kind > b.kind ? 1 : -1));
  for (const c of answers.candidates.items) {
    waiting.push({
      id: "a9",
      kind: "candidate",
      project: idOf.project(c.projectId),
      title: c.title,
      why: c.rationale,
      session: titles.get(c.sessionId),
      at: local(c.createdAt),
    });
  }
  const counts = new Map(answers.days.days.map((d) => [d.date, d.sessions]));
  const daily = Array.from({ length: 90 }, (_, i) => {
    const date = new Date(midnight(NOW) - (89 - i) * DAY).toISOString().slice(0, 10);
    return counts.get(date) ?? 0;
  });
  const [report] = answers.reports.summaries;
  const byId = (rows) => Object.fromEntries(rows);
  return {
    home: attention,
    upkeep: byId(pages.map((p) => [p.page.id, p.upkeep])),
    DATA: {
      attention: waiting,
      sessions: shared.sessions,
      daily,
      knowledge: entries.map((e) => e.entry),
      pages: pages.map((p) => p.page),
    },
    X: {
      work: byId(sessions.map((s) => [s.session.id, s.work])),
      change: byId(sessions.map((s) => [s.session.id, s.change])),
      moreFiles: byId(sessions.map((s) => [s.session.id, s.more])),
      know: byId(entries.map((e) => [e.entry.id, e.extra])),
      page: byId(pages.map((p) => [p.page.id, p.extra])),
      events: answers.entries.items.flatMap((k) => knowledgeEvents(k, idOf.knowledge(k))),
      reads: [],
      open: answers.open.items.map((o, i) => ({
        id: `o${i + 1}`,
        project: idOf.project(o.projectId),
        title: o.text,
        session: titles.get(o.sourceSessionId),
        date: local(o.createdAt).slice(0, 10),
        status: o.status,
        reason: "",
        by: "",
      })),
      projects: byId(
        answers.projects.map((p, i) => [
          idOf.project(p.id),
          {
            root: p.rootPath,
            state: STATE[p.status] ?? "off",
            note: "",
            last: when(local(p.lastIngestedAt)),
            repo: p.repositoryUrl ?? "",
            git: p.gitSource.rootPath ?? "",
            sessions: shared.sessions.filter((s) => s.project === idOf.project(p.id)).length,
            gaps: answers.gaps[i].totals.needsBackfill,
            missing: p.folderStatus === "missing",
          },
        ]),
      ),
      synth: {
        title: report.title,
        at: when(local(report.createdAt)),
        summary: report.executiveSummary,
        blocks: ["highlights", "risks", "decisions", "nextSteps"].flatMap((part) =>
          report[part].map((block) => ({
            id: `x-${part}`,
            title: block.title,
            text: block.detail,
            from: block.sourceSessionIds.map((id) => titles.get(id)),
          })),
        ),
      },
    },
  };
}

async function graphLayer(url, projectNames) {
  const { items } = await read(`${url}/api/threads?limit=20`);
  const first = await read(`${url}/api/threads/${items[0].startSessionId}`);
  const rows = first.thread.rows.filter((r) => r.kind === "session");
  const details = await Promise.all(rows.map((r) => read(`${url}/api/sessions/${r.sessionId}`)));
  const at = (iso) => local(iso).replace("T", " ");
  const number = new Map(rows.map((r, i) => [r.sessionId, i + 1]));
  const works = details.map((detail, i) => {
    const { session, decisions, knowledge, links } = detail;
    const before = links.items.find((l) => l.relation === "continues" && number.get(l.sessionId) < i + 1);
    const changes = session.changedFileChanges ?? [];
    const gaps = session.verification.gaps ?? [];
    return {
      no: i + 1,
      at: at(session.completedAt),
      minutes: Math.round((Date.parse(session.completedAt) - Date.parse(session.startedAt)) / 60_000),
      verify: verifyOf(session.verification),
      title: session.title,
      summary: session.summary,
      up: before ? number.get(before.sessionId) : i,
      gaps,
      open: session.workSummary.nextSteps,
      decisions: decisions.map((d) => ({
        text: d.text,
        by: d.origin === "user_requested" ? "u" : "a",
        state: REVIEW_LETTER[d.reviewStatus],
        why: "",
      })),
      files: changes.map((c) => [CHANGE[c.status], c.path]),
      knows: knowledge.map((k) => k.title),
      below: rows[i].continuedByCount,
    };
  });
  return {
    works,
    threads: items.map((t) => ({
      title: t.startTitle,
      project: projectNames.get(t.projectName),
      count: t.sessionCount,
      owed: t.owedCount,
      last: {
        title: t.latestTitle,
        at: at(t.latestAt),
        verify: t.latestVerificationStatus,
      },
    })),
    owed: first.owed.items.map((o) => ({
      kind: o.kind,
      title: o.title,
      text: o.text,
      when: when(local(o.completedAt)),
    })),
  };
}

/** What waits under 歷程 and 知識, counted for the navigation. */
async function badgeValues(url) {
  const [open, decisions, candidates, stale] = await Promise.all([
    read(`${url}/api/outstanding-items?status=pending`),
    read(`${url}/api/session-decisions?status=pending&limit=1`),
    read(`${url}/api/knowledge/candidates?limit=1`),
    read(`${url}/api/knowledge?status=active&possiblyStale=true&page=1&pageSize=1`),
  ]);
  return {
    log: open.pageInfo.total,
    know: decisions.pendingCount + (candidates.total ?? 0) + stale.pageInfo.total,
  };
}

/** Everything the agreed file has to be told, read back from the two running servers. */
export async function productValues(urls, known) {
  const [answers, graph, mainBadges, graphBadges] = await Promise.all([
    mainValues(urls("home")),
    graphLayer(urls("graph"), new Map(known.projects.map((p) => [p.name, p.id]))),
    badgeValues(urls("home")),
    badgeValues(urls("graph")),
  ]);
  const values = { ...mainLayer(answers, known, 8_000), graph, badges: { main: mainBadges, graph: graphBadges } };
  assertPlain(values);
  return values;
}

/** Refuses markup, styles and any field the agreed file's own data does not have a value for. */
export function assertPlain(values, path = "values") {
  if (typeof values === "string") {
    if (/<\/?[a-z]|\bvar\(--|(?:color|padding|margin|font|class|style)\s*[:=]/i.test(values)) {
      throw new Error(`${path} carries how it looks: ${values.slice(0, 80)}`);
    }
    return;
  }
  if (!values || typeof values !== "object") return;
  for (const [key, value] of Object.entries(values)) {
    if (/^(style|class|className|css|html|icon|tone|color|size|width|height)$/i.test(key)) {
      throw new Error(`${path}.${key} is an appearance field`);
    }
    assertPlain(value, `${path}.${key}`);
  }
}

/** Runs inside the agreed file: puts the values where its own were. Draws nothing. */
export function applyValues({ values, screen }) {
  /* global DATA, X, PLACES, unitCache */
  if (screen === "graph") {
    const slots = PLACES.filter((place) => place.works);
    if (slots.length !== values.graph.threads.length) throw new Error("the agreed file holds other threads");
    const own = new Map(slots.map((slot) => [slot.title, { ...slot }]));
    values.graph.threads.forEach((thread, i) => {
      const slot = slots[i];
      const from = own.get(thread.title);
      if (!from || from.works.length !== thread.count) throw new Error(`thread ${thread.title} differs in length`);
      const works = i === 0 ? values.graph.works : from.works;
      Object.assign(slot, { ...from, id: slot.id, title: thread.title, project: thread.project, works });
      slot.root = works[0];
      slot.last = works.at(-1);
      if (i) Object.assign(slot.last, thread.last);
    });
    return;
  }
  Object.assign(DATA, values.DATA);
  if (screen === "home") DATA.attention = values.home;
  const { synth, projects, ...rest } = values.X;
  Object.assign(X, rest);
  Object.assign(X.synth, synth);
  Object.assign(X.projects, projects);
  // Its days are counted once and kept.
  for (const day of Object.keys(unitCache)) delete unitCache[day];
}
