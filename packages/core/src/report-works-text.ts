import type { StoredVerificationState } from "./index.js";
import type { ReportWorkState } from "./report-works.js";

export type ReportLocale = "zh-TW" | "en-US";

export interface ReportWorksWording {
  did: string;
  stands: string;
  more: (count: number) => string;
  decisions: string;
  decisionsAcross: string;
  since: string;
  otherWork: string;
  left: string;
  leftRule: string;
  uncertain: string;
  notChecked: string;
  stillOpen: string;
  earlierGaps: string;
  openItems: (count: number) => string;
  status: Record<StoredVerificationState, string>;
  filesUnreadable: string;
  done: Record<StoredVerificationState, string>;
  unfinished: Record<StoredVerificationState, string>;
  state: Record<Extract<ReportWorkState, "in_progress" | "failed" | "unknown">, string>;
  failureLeft: (last: StoredVerificationState, count: number) => string;
  unread: string;
  continuedIn: (title: string) => string;
  then: (status: string, now: string) => string;
  before: (status: string, now: string) => string;
  after: (title: string, state: string) => string;
  later: (title: string, state: string) => string;
  changedSince: string;
  unknownSince: string;
  voided: (count: number) => string;
  unreadable: (count: number) => string;
  projectMore: (project: string, count: number, unfinished: number) => string;
  running: (count: number) => string;
  runningUnreadable: string;
  moreWorks: (count: number) => string;
  lastTouched: string;
  files: (total: number) => string;
  moreItems: (count: number) => string;
  workRecords: (count: number) => string;
  statusAsOf: (time: string) => string;
  adjusted: (count: number) => string;
  sourceChanges: string;
  noProject: string;
  colon: string;
  list: string;
  clauses: string;
  aside: (text: string) => string;
}

const ZH_LAST: Record<StoredVerificationState, string> = {
  passed: "通過",
  partial: "通過（有沒驗到的）",
  failed: "驗證失敗",
  in_progress: "還在進行",
  not_run: "沒有驗證",
  not_supplied: "沒有驗證",
  unreadable: "",
};
const EN_LAST: Record<StoredVerificationState, string> = {
  passed: "passed",
  partial: "passed with gaps",
  failed: "failed",
  in_progress: "is still in progress",
  not_run: "was not verified",
  not_supplied: "was not verified",
  unreadable: "",
};

export function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Apart from the table below, because the Markdown report an Agent asks for says this and none of the rest. */
export const WORK_RECORDS_TEXT: Record<ReportLocale, ReportWorksWording["workRecords"]> = {
  "zh-TW": (count) => `根據 ${count} 筆工作記錄`,
  "en-US": (count) => `Based on ${counted(count, "work record", "work records")}`,
};

/** Every fixed word of a report written by work, with the punctuation that puts a line together. */
export const REPORT_WORKS_TEXT: Record<ReportLocale, ReportWorksWording> = {
  "zh-TW": {
    did: "做了什麼",
    stands: "停在哪",
    more: (count) => `另有 ${count} 件，見下面。`,
    decisions: "這期間的決定",
    decisionsAcross: "跨工作的決定",
    since: "報告之後才發生的",
    otherWork: "其他",
    left: "當時留下、之後沒看到有人處理的",
    leftRule: "只看工作記錄判斷；沒記錄的不會出現在這裡。",
    uncertain: "不確定的事",
    notChecked: "沒驗到的：",
    stillOpen: "還沒做的：",
    earlierGaps: "較早的紀錄寫過沒驗到、之後沒再提：",
    openItems: (count) => `${count} 項待辦沒關`,
    status: {
      passed: "通過",
      partial: "通過，有沒驗到的",
      failed: "驗證失敗",
      in_progress: "還在進行",
      not_run: "沒有驗證",
      not_supplied: "沒有驗證",
      unreadable: "驗證紀錄已經損壞，讀不出來",
    },
    filesUnreadable: "檔案清單已經損壞，讀不出來",
    done: {
      passed: "完成",
      partial: "完成，有沒驗到的",
      failed: "",
      in_progress: "",
      not_run: "完成，沒有驗證",
      not_supplied: "完成，沒有驗證",
      unreadable: "",
    },
    unfinished: {
      passed: "還沒接完",
      partial: "還沒接完，有沒驗到的",
      failed: "",
      in_progress: "",
      not_run: "還沒接完，沒有驗證",
      not_supplied: "還沒接完，沒有驗證",
      unreadable: "",
    },
    state: { in_progress: "還在進行", failed: "最後一次驗證沒通過", unknown: "無法確認現況" },
    failureLeft: (last, count) => `最後一次${ZH_LAST[last]}，但之前有 ${count} 筆沒通過，沒看到後來怎麼處理`,
    unread: "後續連結太多，沒有讀完",
    continuedIn: (title) => `之後接到「${title}」`,
    then: (status, now) => `當時：${status} → ${now}`,
    before: (status, now) => `引用的紀錄：${status}；${now}`,
    after: (title, state) => `之後「${title}」：${state}`,
    later: (title, state) => `另一筆「${title}」：${state}`,
    changedSince: "報告後改過",
    unknownSince: "無法確認哪些是報告之後才發生的。",
    voided: (count) => `另有 ${count} 筆已作廢，不列。`,
    unreadable: (count) => `另有 ${count} 筆不在這台電腦，或專案目前不在追蹤中。`,
    projectMore: (project, count, unfinished) =>
      `${project}：另有 ${count} 筆${unfinished ? `，其中 ${unfinished} 筆還沒完成` : ""}`,
    running: (count) => `現在還在進行的 ${count} 件：`,
    runningUnreadable: "這份報告存下的日期範圍讀不出來，所以沒有列出現在還在進行的工作。",
    moreWorks: (count) => `另有 ${count} 件`,
    lastTouched: "最後停在",
    files: (total) => `等 ${total} 個檔案`,
    moreItems: (count) => `另有 ${count} 項`,
    workRecords: (count) => WORK_RECORDS_TEXT["zh-TW"](count),
    statusAsOf: (time) => `狀態以 ${time} 的記錄為準`,
    adjusted: (count) => `版面調整第 ${count} 次`,
    sourceChanges: "來源的變動",
    noProject: "無法確認專案",
    colon: "：",
    list: "、",
    clauses: "；",
    aside: (text) => `（${text}）`,
  },
  "en-US": {
    did: "What was done",
    stands: "Where it stands",
    more: (count) => `${count} more below.`,
    decisions: "Decisions",
    decisionsAcross: "Decisions that cross works",
    since: "Since this report",
    otherWork: "Other work",
    left: "Left open, and not picked up since",
    leftRule: "This goes by the work records only; what was not recorded is not here.",
    uncertain: "Still uncertain",
    notChecked: "Not checked: ",
    stillOpen: "Still to do: ",
    earlierGaps: "An earlier record left this unchecked and nothing later mentions it: ",
    openItems: (count) => counted(count, "open item", "open items"),
    status: {
      passed: "passed",
      partial: "passed with gaps",
      failed: "failed verification",
      in_progress: "in progress",
      not_run: "not verified",
      not_supplied: "not verified",
      unreadable: "its verification is damaged and cannot be read",
    },
    filesUnreadable: "the list of files is damaged and cannot be read",
    done: {
      passed: "Done",
      partial: "Done, with gaps",
      failed: "",
      in_progress: "",
      not_run: "Done, but not verified",
      not_supplied: "Done, but not verified",
      unreadable: "",
    },
    unfinished: {
      passed: "Not finished",
      partial: "Not finished, with gaps",
      failed: "",
      in_progress: "",
      not_run: "Not finished, and not verified",
      not_supplied: "Not finished, and not verified",
      unreadable: "",
    },
    state: {
      in_progress: "In progress",
      failed: "The last check did not pass",
      unknown: "Can't tell where it stands",
    },
    failureLeft: (last, count) =>
      `The last run ${EN_LAST[last]}, but ${count === 1 ? "1 earlier record did not pass and nothing later picks it up" : `${count} earlier records did not pass and nothing later picks them up`}`,
    unread: "there are too many later links to read them all",
    continuedIn: (title) => `carried on in “${title}”`,
    then: (status, now) => `Then: ${status} → ${now}`,
    before: (status, now) => `Cited record: ${status}; ${now}`,
    after: (title, state) => `since “${title}”: ${state}`,
    later: (title, state) => `another record “${title}”: ${state}`,
    changedSince: "changed since the report",
    unknownSince: "Can't tell what happened after this report.",
    voided: (count) => `${counted(count, "voided record", "voided records")} not listed.`,
    unreadable: (count) =>
      `${counted(count, "record is", "records are")} not on this computer or in a project that is not tracked now.`,
    projectMore: (project, count, unfinished) =>
      `${project}: ${count} more${unfinished ? `, ${unfinished} unfinished` : ""}`,
    running: (count) => `Still in progress now (${count}): `,
    runningUnreadable: "What is in progress now is not listed: the dates stored for this report cannot be read.",
    moreWorks: (count) => `${count} more`,
    lastTouched: "Last touched",
    files: (total) => `and more (${total} files in all)`,
    moreItems: (count) => `${count} more`,
    workRecords: (count) => WORK_RECORDS_TEXT["en-US"](count),
    statusAsOf: (time) => `status as of ${time}`,
    adjusted: (count) => `layout adjusted ${count === 1 ? "once" : `${count} times`}`,
    sourceChanges: "Source changes",
    noProject: "Project unknown",
    colon: ": ",
    list: ", ",
    clauses: "; ",
    aside: (text) => ` (${text})`,
  },
};
