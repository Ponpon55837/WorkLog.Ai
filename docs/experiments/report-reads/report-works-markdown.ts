import { projectReportSummary, reportMarkdownText, type ReportPresentation, type ReportSummary, type SessionVerificationFilter } from "../../../packages/core/src/index.js";
import { REPORT_PRESENTATION_TEXT } from "../../../packages/storage/src/report-summary-text.js";
import { isUnfinished, type LaterRecord, type ReportWork, type ReportWorks, type WorkState } from "./report-works.js";

export const WORK_REPORT_SECTION_LIMIT = 12;
type Status = SessionVerificationFilter;
const TEXT = {
  "zh-TW": {
    did: "做了什麼", stands: "停在哪", more: (n: number) => `另有 ${n} 件，見下面。`, decisions: "這期間的決定", otherDecisions: "跨工作的決定", after: "報告之後才發生的", others: "其他",
    left: "當時留下、之後沒看到有人處理的", leftRule: "只看工作記錄判斷；沒記錄的不會出現在這裡。", risks: "不確定的事", notChecked: "沒驗到的：", stillOpen: "還沒做的：", also: (n: number) => `同一件工作較早的記錄上還有 ${n} 項待辦沒關。`,
    status: { passed: "通過", partial: "通過，有沒驗到的", failed: "驗證失敗", in_progress: "還在進行", not_run: "沒有驗證", not_supplied: "沒有驗證" } satisfies Record<Status, string>,
    done: { passed: "完成", partial: "完成，有沒驗到的", failed: "", in_progress: "", not_run: "完成，沒有驗證", not_supplied: "完成，沒有驗證" } satisfies Record<Status, string>,
    state: { in_progress: "還在進行", failed: "卡在驗證失敗", open: "還沒接完", failure_left: "", unknown: "無法確認現況", done: "" } satisfies Record<WorkState, string>,
    failureLeft: (last: string, n: number) => `最後一筆${last}；有 ${n} 筆沒通過的，沒看到後續`,
    openToo: { passed: "", partial: "還沒接完，有沒驗到的", failed: "", in_progress: "", not_run: "還沒接完，沒有驗證", not_supplied: "還沒接完，沒有驗證" } as Record<Status, string>, unread: "後續連結太多，沒有讀完", quote: (t: string) => `「${t}」`,
    pair: { new: ["當時", "之後"], changed: ["當時", "之後"], before: ["期間內", "後來"], unknown: ["期間內", "後來"] } satisfies Record<LaterRecord["when"], [string, string]>,
    afterChanged: "報告後改過", unknownAfter: "無法確認哪些是報告之後才發生的。", voided: (n: number) => `另有 ${n} 筆已作廢，不列。`, gone: (n: number) => `另有 ${n} 筆不在這台電腦或專案目前不在追蹤中。`,
    openItems: (n: number) => `${n} 項待辦沒關`, last: "最後停在", files: (n: number) => `等 ${n} 個檔案`, foot: (n: number) => `根據 ${n} 筆工作記錄`, asOf: "現況讀取於", into: (x: string) => `；接到「${x}」`, changedSources: "來源的變動", rest: (p: string, n: number, u: number) => `${p}：另有 ${n} 筆${u ? `，其中 ${u} 筆還沒完成` : ""}`, sep: "、", colon: "：", semi: "；", open: "（", close: "）",
  },
  "en-US": {
    did: "What was done", stands: "Where it stands", more: (n: number) => `${n} more below.`, decisions: "Decisions", otherDecisions: "Decisions across works", after: "Happened after this report", others: "Other work",
    left: "Left open, with no later record of it", leftRule: "Judged from work records only; anything not recorded is not here.", risks: "Uncertain", notChecked: "Not checked: ", stillOpen: "Still to do: ", also: (n: number) => `Earlier records of this work still have ${n} open item(s).`,
    status: { passed: "passed", partial: "passed with gaps", failed: "failed verification", in_progress: "in progress", not_run: "was not verified", not_supplied: "was not verified" } satisfies Record<Status, string>,
    done: { passed: "Done", partial: "Done, with gaps", failed: "", in_progress: "", not_run: "Done, not verified", not_supplied: "Done, not verified" } satisfies Record<Status, string>,
    state: { in_progress: "In progress", failed: "Stuck on a failed verification", open: "Not finished", failure_left: "", unknown: "Current state unknown", done: "" } satisfies Record<WorkState, string>,
    failureLeft: (last: string, n: number) => `The last record ${last}; ${n} failed or unfinished record(s) have no recorded follow-up`,
    openToo: { passed: "", partial: "Not finished, with gaps", failed: "", in_progress: "", not_run: "Not finished, not verified", not_supplied: "Not finished, not verified" } as Record<Status, string>, unread: "too many later links to read them all", quote: (t: string) => `“${t}”`,
    pair: { new: ["Then", "since "], changed: ["Then", "since "], before: ["In the period", "later "], unknown: ["In the period", "later "] } satisfies Record<LaterRecord["when"], [string, string]>,
    afterChanged: "changed after the report", unknownAfter: "Cannot tell what happened after this report.", voided: (n: number) => `${n} voided record(s) not listed.`, gone: (n: number) => `${n} record(s) not on this computer or in a project not tracked now.`,
    openItems: (n: number) => `${n} open item(s)`, last: "Last touched", files: (n: number) => `of ${n} files`, foot: (n: number) => `Based on ${n} work records`, asOf: "state read", into: (x: string) => `; continues in “${x}”`, changedSources: "Source changes", rest: (p: string, n: number, u: number) => `${p}: ${n} more${u ? `, ${u} unfinished` : ""}`, sep: ", ", colon: ": ", semi: "; ", open: " (", close: ")",
  },
} as const;
/** How many rows the first page has, by the days of the period; undefined: no first page. */
export function firstPage(days: number, works: number): { done: number; unfinished: number; decisions: number } | undefined {
  if (days <= 1) return works <= 3 ? undefined : { done: 2, unfinished: 5, decisions: 2 };
  return days <= 7 ? { done: 3, unfinished: 5, decisions: 3 } : { done: 5, unfinished: 5, decisions: 5 };
}
const daysOf = ({ from, to }: { from: string; to: string }) => Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000) + 1;

export function workReportMarkdown(summary: ReportSummary, presentation: ReportPresentation, facts: ReportWorks, locale: "zh-TW" | "en-US", sources: "count" | "list", asOf: string): string {
  const t = TEXT[locale], l = REPORT_PRESENTATION_TEXT[locale];
  const text = (value: string) => reportMarkdownText(value), cell = (value: string) => text(value.replace(/\s+/g, " ").trim());
  const shown = new Map(projectReportSummary(summary, presentation.state).map((s) => [s.key, s.blocks]));
  const works = (shown.get("highlights") ?? []).map((block) => ({ block, fact: facts.works[block.ordinal]! }));
  const at = (w: ReportWork) => (isUnfinished(w.state) ? (w.last?.completedAt ?? "") : "");
  // Unfinished works: newest first. The rest keep the order the Agent wrote, the most important first.
  works.sort((a, b) => Number(isUnfinished(b.fact.state)) - Number(isUnfinished(a.fact.state)) || (at(a.fact) < at(b.fact) ? 1 : at(a.fact) > at(b.fact) ? -1 : 0));
  const current = (w: ReportWork): string => {
    if (w.state === "failure_left") return t.failureLeft(t.status[w.verification!], w.left.length);
    if (w.state === "open") return w.verification === "passed" ? t.state.open : t.openToo[w.verification!];
    if (w.state === "done") return t.done[w.verification!];
    return t.state[w.state];
  };
  const label = (w: ReportWork) => current(w) + (w.laterRead ? "" : `${t.semi}${t.unread}`) + (isUnfinished(w.state) && w.continuedIn !== undefined ? t.into(cell(summary.highlights[w.continuedIn]!.title)) : "");
  const stands = (w: ReportWork): string => {
    if (!w.reported || !w.last) return label(w);
    const [then, since] = t.pair[w.later.find((x) => x.id === w.last!.id)!.when], now = `${since}${t.quote(cell(w.last.title))}${t.colon}${label(w)}`;
    return w.reported.status ? `${then}${t.colon}${t.status[w.reported.status]} → ${now}` : now;
  };
  const decisions = shown.get("decisions") ?? [];
  const workOf = (ids: readonly string[]) => works.find(({ block }) => ids.length > 0 && ids.every((id) => block.sourceSessionIds.includes(id)));
  const ids = (list: readonly string[]) => (sources === "list" && list.length ? ["", `${l.sources}: ${list.map(text).join(", ")}`] : []);
  const out = [`# ${text(summary.title)}`, "", `${summary.range.from.slice(0, 10)} — ${summary.range.to.slice(0, 10)} · ${summary.timeZone === undefined ? l.zoneNotRecorded : `${l.calendar} ${text(summary.timeZone)}`}`, "", text(summary.executiveSummary)];
  if (presentation.state.hidden.length) out.push("", `${l.hidden}: ${presentation.state.hidden.map((key) => l.sections[key]).join(", ")}`);
  const page = firstPage(daysOf(summary.range), works.length);
  if (page) {
    const open = works.filter((w) => isUnfinished(w.fact.state)), rest = works.filter((w) => !isUnfinished(w.fact.state));
    const top = [...open.slice(0, page.unfinished), ...rest.slice(0, page.done)];
    if (top.length) out.push("", `| ${t.did} | ${t.stands} |`, "| --- | --- |", ...top.map(({ block, fact }) => `| ${cell(block.title)} | ${stands(fact)} |`));
    if (works.length > top.length) out.push("", t.more(works.length - top.length));
    if (decisions.length) out.push("", `**${t.decisions}**`, "", ...decisions.slice(0, page.decisions).map((d) => `- ${cell(d.title)}`), ...(decisions.length > page.decisions ? [`- ${t.more(decisions.length - page.decisions)}`] : []));
  }
  const news = works.flatMap(({ fact }) => fact.later.filter((x) => x.when === "new" || x.when === "changed"));
  if (!facts.afterKnown) out.push("", t.unknownAfter);
  else if (news.length) out.push("", `**${t.after}**`, "", ...news.slice(0, 3).map((x) => `- ${cell(x.title)}${t.open}${t.status[x.status]}${x.when === "changed" ? `${t.sep}${t.afterChanged}` : ""}${t.close}`), ...(news.length > 3 ? [`- ${t.more(news.length - 3).replace(/[，,].*/, "")}`] : []));
  out.push("", "---");
  const long = works.slice(0, WORK_REPORT_SECTION_LIMIT), byProject = daysOf(summary.range) > 31;
  const names = byProject ? [...new Set(long.map((w) => w.fact.last?.projectName ?? ""))] : [undefined];
  for (const name of names) {
    if (name !== undefined) out.push("", `## ${cell(name || t.state.unknown)}`);
    for (const { block, fact } of long.filter((w) => name === undefined || (w.fact.last?.projectName ?? "") === name)) {
      out.push("", `${name === undefined ? "##" : "###"} ${cell(block.title)} · ${label(fact)}${block.edited ? ` (${l.edited})` : ""}`, "", text(block.detail));
      for (const d of decisions) if (workOf(d.sourceSessionIds)?.block === block) out.push("", `- ${cell(d.title)}${t.colon}${cell(d.detail)}`);
      if (fact.last?.gapCount) out.push("", `${t.notChecked}${fact.last.gaps.map(cell).join(t.sep)}${fact.last.gapCount > 3 ? ` (+${fact.last.gapCount - 3})` : ""}`);
      if (fact.openItems.length) out.push("", `${t.stillOpen}${fact.openItems.map(cell).join(t.semi)}`);
      if (fact.otherOpenItems) out.push("", t.also(fact.otherOpenItems));
      if (isUnfinished(fact.state) && fact.last) out.push("", `${t.last}${t.colon}${[fact.last.branch && `\`${fact.last.branch.replaceAll("`", "")}\``, ...fact.last.files.map((f) => `\`${f.replaceAll("`", "")}\``)].filter(Boolean).join(t.sep)}${fact.last.fileCount > 3 ? ` ${t.files(fact.last.fileCount)}` : ""}`);
      out.push(...ids(block.sourceSessionIds));
    }
  }
  const across = decisions.filter((d) => !long.includes(workOf(d.sourceSessionIds)!));
  if (across.length) out.push("", `## ${t.otherDecisions}`, "", ...across.flatMap((d) => [`- ${cell(d.title)}${t.colon}${cell(d.detail)}`, ...ids(d.sourceSessionIds)]));
  const risks = shown.get("risks") ?? [];
  if (risks.length) out.push("", `## ${t.risks}`, "", ...risks.flatMap((d) => [`- ${cell(d.title)}${t.colon}${cell(d.detail)}`, ...ids(d.sourceSessionIds)]));
  const { items, more, voided, unavailable } = facts.others, over = works.slice(WORK_REPORT_SECTION_LIMIT);
  if (items.length || voided || unavailable || over.length)
    out.push("", `## ${t.others}`, "", ...over.map(({ block, fact }) => `- ${cell(block.title)} · ${label(fact)}`),
      ...items.map((o) => `- ${cell(o.title)}${t.open}${cell(o.projectName)}${t.sep}${t.status[o.status]}${o.next ? ` → ${t.quote(cell(o.next.title))}${t.colon}${t.status[o.next.status]}` : ""}${o.openItems ? `${t.sep}${t.openItems(o.openItems)}` : ""}${t.close}`), ...more.map((m) => `- ${t.rest(cell(m.projectName), m.count, m.unfinished)}`), ...(voided ? [`- ${t.voided(voided)}`] : []), ...(unavailable ? [`- ${t.gone(unavailable)}`] : []));
  if (facts.leftItems.length) out.push("", `## ${t.left}`, "", t.leftRule, "", ...facts.leftItems.map((i) => `- ${cell(i.text)}${t.open}${cell(i.title)}${t.close}`), ...(facts.leftItemCount > facts.leftItems.length ? [`- ${t.more(facts.leftItemCount - facts.leftItems.length).replace(/[，,].*/, "")}`] : []));
  const reasons = new Map<string, number>();
  for (const { reason } of presentation.sources) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  out.push("", "---", "", `${t.foot(facts.requested)} · ${l.version}: ${text(summary.id)} · ${l.revision}: ${presentation.revision} · ${t.asOf} ${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: summary.timeZone ?? "UTC" }).format(new Date(asOf))}${summary.timeZone ? "" : " UTC"}`);
  if (reasons.size) out.push("", `${t.changedSources}${t.colon}${[...reasons].map(([r, n]) => `${l.reasons[r as keyof typeof l.reasons]} ${n}`).join(t.sep)}`);
  if (sources === "list") out.push("", `## ${l.allSources}`, "", ...summary.sourceSessionIds.map((id) => `- ${text(id)}`));
  return `${out.join("\n")}\n`;
}
