/** Every history of `model.ts` walked through the product: one project per history, so that one import carries many. */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import {
  joinVersions,
  standingOf,
  type ProjectDataExport,
  type VersionedTable,
} from "../../../packages/core/src/index.js";
import { newVersionAuthor } from "../../../packages/storage/src/row-versions.js";
import { reviewAsEarlier } from "../../helpers/earlier-review.js";
import { importAsking } from "../../helpers/import-choices.js";
import { importInputThrough } from "../../helpers/import-paths.js";
import { base, DIAGRAM, openPc, type Pc } from "./world.js";
import { bringCopy, spell, union, type Answer, type Copy, type Letter } from "./model.js";

interface Subject {
  /** What the row says, as one text. */
  says: string;
  /** Where a disagreement is listed, if not on the row: the diagrams of a finalize are one question on the Session. */
  asked?: VersionedTable;
  edit: (pc: Pc, project: Project, k: number, now: string) => void;
}
interface Project {
  id: string;
  root: string;
  session: string;
  other: string;
  row: string;
}
const need = <T extends { outcome: string }>(answer: T, ...outcomes: string[]): T => {
  if (!outcomes.includes(answer.outcome)) throw new Error(JSON.stringify(answer).slice(0, 400));
  return answer;
};
const J = (...columns: string[]) => `json_array(${columns.map((c) => `t.${c}`).join(", ")})`;
const STATUSES = ["pending", "completed", "not_needed"] as const;

export const SUBJECTS: Record<string, Subject & { table: VersionedTable }> = {
  sessions: {
    table: "sessions",
    says: J("title", "voided_at IS NULL"),
    edit: (pc, p, k) =>
      void need(
        pc.store.updateSessionTitle({ sessionId: p.session, title: `T${k}` }) as { outcome: string },
        "title_updated",
      ),
  },
  evidence: {
    table: "evidence",
    says: "json_array(t.voided_at IS NULL, t.void_reason)",
    edit: (pc, p, k, now) =>
      void pc.store.setEvidenceVoid({ evidenceId: p.row, voided: JSON.parse(now)[0] === 1, reason: `R${k}` }),
  },
  knowledge: {
    table: "knowledge",
    says: J("body"),
    edit: (pc, p, k) =>
      void need(
        pc.store.updateKnowledge({ projectRoot: p.root, knowledgeId: p.row, body: `B${k}` }, "agent") as {
          outcome: string;
        },
        "knowledge_updated",
      ),
  },
  decisions: {
    table: "session_decisions",
    says: J("review_status", "reviewed_by"),
    edit: (pc, p, _k, now) =>
      void need(
        pc.store.reviewSessionDecision({
          decisionId: p.row,
          projectRoot: p.root,
          reviewStatus: JSON.parse(now)[0] === "confirmed" ? "rejected" : "confirmed",
        }),
        "session_decision_reviewed",
      ),
  },
  /** The Knowledge a decision was made into: one of two of its Session. */
  promotions: {
    table: "session_decisions",
    says: J("review_status", "knowledge_id"),
    edit: (pc, p, _k, now) => {
      const known = pc.db.prepare("SELECT id FROM knowledge WHERE session_id = ? ORDER BY id").all(p.session) as Array<{
        id: string;
      }>;
      const next = known.find(({ id }) => id !== JSON.parse(now)[1])!;
      void need(
        reviewAsEarlier(pc, {
          decisionId: p.row,
          projectRoot: p.root,
          reviewStatus: "promoted",
          knowledgeId: next.id,
        }),
        "session_decision_reviewed",
      );
    },
  },
  pages: {
    table: "knowledge_pages",
    says: J("title", "question"),
    edit: (pc, p, k) =>
      void pc.store.updateKnowledgePage({
        pageId: p.row,
        title: `P${k}`,
        sections: [{ heading: "H", content: "v", sourceSessionIds: [p.session] }],
      }),
  },
  diagrams: {
    table: "session_diagrams",
    asked: "sessions",
    says: "json_array(t.voided_at IS NULL, t.void_reason)",
    edit: (pc, p, k, now) =>
      void need(
        pc.store.setDiagramVoid({ diagramId: p.row, voided: JSON.parse(now)[0] === 1, reason: `R${k}` }),
        "diagram_void_updated",
      ),
  },
  items: {
    table: "outstanding_items",
    says: J("status"),
    edit: (pc, p, k, now) =>
      void need(
        pc.store.updateOutstandingItemStatus(
          p.row,
          STATUSES[(STATUSES.indexOf(JSON.parse(now)[0]) + 1 + (k % 2)) % 3]!,
          "web",
        ) as { outcome: string },
        "outstanding_item_updated",
        "updated",
      ),
  },
  candidates: {
    table: "knowledge_candidates",
    says: J("status", "title", "knowledge_id"),
    edit: (pc, p, k) =>
      void need(
        pc.store.decideKnowledgeCandidate(
          k % 2 ? { candidateId: p.row, decision: "accept" } : { candidateId: p.row, decision: "reject" },
        ),
        "knowledge_candidate_decided",
        "already_decided",
      ),
  },
  links: {
    table: "session_links",
    says: "json_array(t.session_id, t.relation, t.removed_at IS NULL)",
    edit: (pc, p, k, now) => {
      const [from, relation, live] = JSON.parse(now) as [string, string, number];
      const [one, other] = from === p.session ? [p.session, p.other] : [p.other, p.session];
      if (k % 3 === 0 && live)
        void pc.store.linkSessions({ sessionId: one, relatedSessionId: other, linked: false }, "web");
      else if (relation === "continues")
        void pc.store.linkSessions(
          { sessionId: other, relatedSessionId: one, relation: "continues", linked: true },
          "web",
        );
      else
        void pc.store.linkSessions(
          { sessionId: one, relatedSessionId: other, relation: "continues", linked: true },
          "web",
        );
    },
  },
};

/** `n` projects, each a finished Session, one Session beside it and a row of the subject's table. */
export function seed(subject: Subject & { table: VersionedTable }, pc: Pc, n: number): Project[] {
  const { store, db } = pc;
  return Array.from({ length: n }, (_, i) => {
    const root = join(base, "p", String(i));
    const id = store.addProject(`F${i}`, root).id;
    store.updateProject(id, { status: "tracked" });
    const finish = (key: string, extra: object) => {
      const done = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `${key}-${i}`,
        title: key,
        summary: "S.",
        changedFiles: [],
        verification: { status: "passed" },
        ...extra,
      } as never);
      if (done.outcome !== "finalized") throw new Error(JSON.stringify(done));
      return done.session.id;
    };
    const t = subject.table;
    const other = t === "session_links" ? finish("other", {}) : "";
    const session = finish("one", {
      ...(t === "session_decisions" || t === "outstanding_items"
        ? {
            workSummary: {
              outcomes: ["O"],
              scope: ["s"],
              decisions: [{ text: "D", origin: "agent_autonomous" }],
              verification: ["V"],
              nextSteps: ["N"],
            },
          }
        : {}),
      ...(t === "session_diagrams"
        ? { diagrams: [{ kind: "architecture", formatVersion: 1, title: "V", source: DIAGRAM("V") }] }
        : {}),
    });
    if (t === "evidence") store.attachEvidence({ sessionId: session, kind: "test", reference: "r", summary: "s" });
    if (t === "knowledge")
      store.recordKnowledge(
        { projectRoot: root, idempotencyKey: `k-${i}`, kind: "gotcha", title: "K", body: "B" },
        "agent",
      );
    if (t === "knowledge_pages") {
      store.requestKnowledgePageUpdate({ projectRoot: root, slug: "p", title: "P", question: "Q?" });
      store.updateKnowledgePage({
        pageId: String(db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ?").get(id)!.id),
        title: "P",
        sections: [{ heading: "H", content: "v", sourceSessionIds: [session] }],
      });
    }
    if (subject === SUBJECTS.promotions)
      for (const key of ["K1", "K2"])
        store.recordKnowledge(
          {
            projectRoot: root,
            idempotencyKey: `${key}-${i}`,
            kind: "gotcha",
            title: key,
            body: key,
            sessionId: session,
          },
          "agent",
        );
    if (t === "session_links")
      store.linkSessions({ sessionId: session, relatedSessionId: other, relation: "related", linked: true }, "web");
    if (t === "knowledge_candidates") {
      const asked = store.requestKnowledgeCandidates(root);
      if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
      store.submitKnowledgeCandidates({
        requestId: asked.request.id,
        candidates: [
          { sourceSessionId: session, kind: "gotcha", title: "C", body: "C", appliesTo: [], rationale: "r" },
        ],
      });
    }
    return { id, root, session, other, row: "" };
  });
}

const belongs = (t: VersionedTable) =>
  t === "session_links" ? "(SELECT s.project_id FROM sessions s WHERE s.id = t.session_id)" : "t.project_id";

export interface Walk {
  histories: number;
  steps: number;
  edits: number;
  wrong: string[];
}

export function walk(name: string, all: readonly Letter[][], computers: number, streamed = false): Walk {
  const subject = SUBJECTS[name]!;
  const { table, asked = table } = subject;
  const read = (pc: Pc) =>
    new Map(
      (
        pc.db
          .prepare(
            `SELECT ${belongs(table)} AS p, t.id, t.vv, ${subject.says} AS says FROM ${table} t ${table === "sessions" ? "WHERE t.idempotency_key LIKE 'one-%'" : ""}`,
          )
          .all() as Array<{ p: string; id: string; vv: string; says: string }>
      ).map((r) => [r.p, r]),
    );
  const source = join(base, `${name}-${all.length}-${Math.floor(performance.now())}`);
  copyFileSync(join(base, "template.sqlite"), source);
  const maker = openPc("A", source, "");
  maker.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
  const projects = seed(subject, maker, all.length);
  const made = read(maker);
  for (const p of projects) p.row = made.get(p.id)!.id;
  maker.store.close();
  // Every computer starts from the same rows, as after one full exchange.
  const pcs = Array.from({ length: computers }, (_, i) => {
    const path = `${source}.${i}`;
    copyFileSync(source, path);
    const pc = openPc("ABC"[i]!, path, "");
    if (i > 0) pc.db.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
    return pc;
  });
  const knows = pcs.map(() => projects.map((): Set<string> => new Set(["0"])));
  const out: Walk = { histories: all.length, steps: 0, edits: 0, wrong: [] };
  const off = new Set<number>();
  const note = (i: number, step: number, text: string) => {
    if (off.has(i)) return;
    off.add(i);
    out.wrong.push(`${spell(all[i]!.slice(0, step + 1))}: ${text}`);
  };
  let k = 0;
  for (let step = 0; step < all[0]!.length; step += 1) {
    const before = pcs.map(read);
    const groups = new Map<string, number[]>();
    all.forEach((history, i) => {
      const letter = history[step]!;
      out.steps += 1;
      if (!("edit" in letter)) {
        const key = JSON.stringify(letter);
        groups.set(key, [...(groups.get(key) ?? []), i]);
        return;
      }
      k = ((step * 7 + letter.edit * 3 + i) % 1000) + step * 1000;
      const p = projects[i]!;
      subject.edit(pcs[letter.edit]!, p, k, before[letter.edit]!.get(p.id)!.says);
    });
    // The files are written before any import of this step.
    const edited = pcs.map(read);
    all.forEach((history, i) => {
      const letter = history[step]!;
      if (!("edit" in letter)) return;
      const id = projects[i]!.id;
      const [was, now] = [before[letter.edit]!.get(id)!, edited[letter.edit]!.get(id)!];
      if (was.says !== now.says) {
        knows[letter.edit]![i] = union(knows[letter.edit]![i]!, new Set([`e${step}`])) as Set<string>;
        out.edits += 1;
      }
      if ((was.says !== now.says) !== (was.vv !== now.vv))
        note(i, step, `內容${was.says === now.says ? "沒變" : "變了"}，次數${was.vv === now.vv ? "沒變" : "變了"}`);
    });
    const files = [...groups].map(([key, members]) => {
      const letter = JSON.parse(key) as Exclude<Letter, { edit: number }>;
      return {
        letter,
        members,
        file: pcs[letter.from]!.store.exportProjectData({
          projectIds: members.map((i) => projects[i]!.id),
        }) as ProjectDataExport,
      };
    });
    for (const {
      letter: { from, to, merge },
      members,
      file,
    } of files) {
      const [pc, strategy] = [pcs[to]!, merge ? ("merge" as const) : ("newer-wins" as const)];
      const input = { bundle: file, strategy };
      const preview = pc.store.previewProjectDataImport(input);
      const result = importAsking(
        pc.store,
        streamed
          ? importInputThrough("stream", file, { strategy, expectedPlanDigest: preview.planDigest })
          : { ...input, expectedPlanDigest: preview.planDigest },
      );
      const after = read(pc);
      const expected: Record<string, number> = {};
      let taken = 0;
      for (const i of members) {
        const id = projects[i]!.id;
        const [theirs, ours, now] = [edited[from]!.get(id)!, edited[to]!.get(id)!, after.get(id)!];
        const file: Copy = { content: theirs.says, knows: knows[from]![i]! };
        const { next, answer }: { next: Copy; answer: Answer } = bringCopy(
          { content: ours.says, knows: knows[to]![i]! },
          file,
          merge,
        );
        knows[to]![i] = next.knows as Set<string>;
        if (answer === "take") taken += 1;
        if (answer === "newer_content" || answer === "both_changed") expected[answer] = (expected[answer] ?? 0) + 1;
        if (now.says !== next.content) note(i, step, `${answer}，產品留下 ${now.says}，應為 ${next.content}`);
        const counted = answer === "alike" || answer === "take" ? joinVersions(ours.vv, theirs.vv) : ours.vv;
        if (now.vv !== counted)
          note(i, step, `${answer}，次數 ${now.vv}，應為 ${counted}（${standingOf(theirs.vv, ours.vv)}）`);
      }
      const listed: Record<string, number> = {};
      for (const g of result.conflictGroups)
        if (g.table === asked) listed[g.category] = (listed[g.category] ?? 0) + g.count;
      // A merge never takes the file's newer body, so it asks nothing about the title of such a page.
      if (table === "knowledge_pages" && merge)
        for (const told of [listed, expected]) {
          const count = (told.both_changed ?? 0) + (told.newer_content ?? 0);
          delete told.both_changed;
          delete told.newer_content;
          if (count > 0) told.kept = count;
        }
      if (JSON.stringify(Object.entries(listed).sort()) !== JSON.stringify(Object.entries(expected).sort()))
        out.wrong.push(`第 ${step + 1} 步列出 ${JSON.stringify(listed)}，應為 ${JSON.stringify(expected)}`);
      if ((result.updates[table] ?? 0) < taken)
        out.wrong.push(`第 ${step + 1} 步說更新 ${result.updates[table]} 筆，實際取代 ${taken} 筆`);
      // A page that conflicts names the versions it holds back too.
      const others = result.conflictGroups
        .filter((g) => g.table !== asked && !(table === "knowledge_pages" && g.table === "knowledge_page_versions"))
        .map((g) => `${g.table}:${g.category}`);
      if (others.length > 0) out.wrong.push(`第 ${step + 1} 步另外列出 ${[...new Set(others)]}`);
      const again = importAsking(pc.store, streamed ? importInputThrough("stream", file, { strategy }) : input);
      if (again.changed)
        out.wrong.push(
          `第 ${step + 1} 步同一份檔案重送仍寫入：${JSON.stringify(Object.entries(again.updates).filter(([, n]) => n))}`,
        );
    }
  }
  for (const pc of pcs) pc.store.close();
  return out;
}
