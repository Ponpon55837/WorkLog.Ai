// Random reports of the shape the product answers, with user words that look like the program's own.
import { mark } from "./truth.mjs";

export function random(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const below = (limit) => Math.floor(next() * limit);
  return { below, chance: (share) => next() < share, pick: (items) => items[below(items.length)] };
}

// The last ones are the program's own texts, word for word: a wording found by its text would change them.
const WORDS = [
  "Prune the north row",
  "修剪北側果樹",
  "a_b *bold* | pipe <i> #1",
  "Fixed 3 of 12 on 2030-01-02",
  "週報",
  "期間摘要",
  "Verification 失敗",
  "Agent 提供了 verification 狀態。",
  "來源 Session：無",
];
export const words = (r) => mark(`${r.pick(WORDS)} ${r.below(1000)}`);

const day = (offset) => new Date(Date.UTC(2030, 0, 7 + offset)).toISOString().slice(0, 10);
const at = (r, offset) =>
  `${day(offset)}T${String(r.below(24)).padStart(2, "0")}:${String(r.below(60)).padStart(2, "0")}:00.000Z`;

export function randomReport(seed) {
  const r = random(seed);
  const id = () => `${r.below(2 ** 30).toString(16).padStart(8, "0")}-0000-4000-8000-${r.below(2 ** 30)}`;
  const names = [words(r), words(r)];
  const period = r.pick(["day", "week", "month", "quarter", "year", "custom"]);
  const sessions = Array.from({ length: r.pick([0, 1, 1, 2, 5]) }, () => {
    const status = r.pick([undefined, "passed", "failed", "not_run"]);
    return {
      id: id(),
      title: words(r),
      summary: words(r),
      completedAt: at(r, r.below(7)),
      ...(r.chance(0.9) ? { projectName: r.pick(names) } : {}),
      changedFiles: Array.from({ length: r.pick([0, 1, 4]) }, (_, index) => `src/file_${index}.ts`),
      ...(status
        ? {
            verification: {
              status,
              ...(r.chance(0.5) ? { summary: words(r) } : {}),
              ...(r.chance(0.5) ? { gaps: Array.from({ length: 1 + r.below(3) }, () => words(r)) } : {}),
            },
          }
        : {}),
    };
  });
  const snapshots = new Set(sessions.filter(() => r.chance(0.5)).map((session) => session.id));
  const evidence = sessions.flatMap((s) => {
    const base = { sessionId: s.id, sessionTitle: s.title };
    const v = s.verification;
    const gaps = v?.gaps?.length ? ` 未驗證範圍 ${v.gaps.length} 項。` : "";
    const zh = { passed: "Passed", failed: "Failed", not_run: "未執行" };
    return [
      ...(snapshots.has(s.id)
        ? [
            {
              ...base,
              kind: "handoff",
              label: "Handoff snapshot",
              detail: "Closing handoff 已保存為 raw snapshot。",
              reference: "captured handoff",
            },
          ]
        : []),
      ...(v
        ? [
            {
              ...base,
              kind: "verification",
              label: `Verification ${zh[v.status]}`,
              detail: (v.summary ?? "Agent 提供了 verification 狀態。") + gaps,
            },
          ]
        : []),
      ...(s.changedFiles.length
        ? [
            {
              ...base,
              kind: "changed-files",
              label: "Changed files metadata",
              detail: `記錄 ${s.changedFiles.length} 個檔案變更；不等同 Git commit。`,
              reference: s.changedFiles.slice(0, 3).join(", "),
            },
          ]
        : []),
      ...(r.chance(0.5) ? [{ ...base, kind: "event", label: "note event", detail: words(r), reference: id() }] : []),
      ...(r.chance(0.2)
        ? [{ ...base, kind: "attached", label: "Evidence · screenshot", detail: words(r), reference: words(r) }]
        : []),
    ];
  });
  const span = () => ({
    id: id(),
    title: words(r),
    ...(r.chance(0.7) ? { startedAt: at(r, -9) } : {}),
    completedAt: at(r, r.below(20)),
    updatedAt: at(r, 20 + r.below(9)),
  });
  const list = (limit) => Array.from({ length: r.pick([0, 0, 1, limit]) }, span);
  const metric = () => {
    const [current, previous] = [r.below(300), r.below(300)];
    return { current, previous, delta: current - previous };
  };
  const inProgress = list(3);
  const cut = r.chance(0.2);
  const project = r.chance(0.3) ? { name: names[0] } : undefined;
  const report = {
    outcome: "report",
    period,
    range: { from: day(0), to: day(6) },
    previousRange: { from: day(-7), to: day(-1) },
    timezone: "UTC",
    ...(project ? { project } : {}),
    periodSummary: words(r),
    sourceSessionIds: sessions.map((session) => session.id),
    sessions,
    sessionTruncation: { currentPeriod: cut, previousPeriod: r.chance(0.2) },
    projects: names
      .map((name) => sessions.filter((session) => session.projectName === name))
      .filter((own) => own.length)
      .map((own) => ({
        projectName: own[0].projectName,
        sessionCount: own.length,
        eventCount: r.below(50),
        sourceSessionIds: own.map((session) => session.id),
      })),
    totals: {
      sessions: sessions.length + (cut ? 201 : 0),
      verification: { passed: r.below(90), failed: r.below(90), not_run: r.below(90), not_supplied: r.below(90) },
      passedWithGaps: r.pick([0, r.below(9)]),
    },
    comparison: { sessions: metric(), events: metric(), changedFiles: metric() },
    decisions: sessions
      .filter(() => r.chance(0.4))
      .map((s) => ({ summary: words(r), sessionTitle: s.title, occurredAt: s.completedAt })),
    trends: Array.from({ length: 3 }, (_, index) => ({ date: day(index), sessions: r.below(9), events: r.below(99) })),
    timeSlots:
      period === "day"
        ? [0, 4, 8, 12, 16, 20].map((startHour) => ({ startHour, sessions: r.below(9), events: r.below(99) }))
        : [],
    spanning: { startedEarlier: list(2), continuedLater: list(2), updatedInPeriod: list(2) },
    inProgress: { total: inProgress.length ? inProgress.length + r.pick([0, 17]) : 0, sessions: inProgress },
    evidence,
  };
  const query = r.pick([undefined, undefined, "verification", "snapshot", "未執行", "recorded", "src/", "週報"]);
  return { report, snapshots, query };
}
