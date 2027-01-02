import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

interface AnsweredResult {
  readonly outcome?: unknown;
  readonly reason?: unknown;
  readonly cause?: unknown;
  readonly request?: { readonly failureReason?: string };
}

/**
 * The fixed `reason` of an answer. A service answers with this text, which MCP sends as it is. Each language is a constant
 * of its own, so the bundled MCP server leaves the English out (standalone-mcp-bundle.test.ts).
 */
export const REASON_ZH = {
  agentReviewNotNeeded:
    "這個專案目前沒有待 Agent 審查的決策、Knowledge 候選或需要複查的 Knowledge。" +
    "你推翻過的項目不再送審，請到「需要處理」自己決定。",
  backupNotDeleted: "備份檔案無法刪除。",
  candidatesNotNeeded: "這個專案沒有尚未整理的 Session。",
  candidateSourceVoided: "來源 Session 已作廢或不在這個專案；這次沒有寫入，候選仍待審。",
  candidateKeyTaken: "已有內容不同的 Knowledge 使用了這個候選的內部識別鍵；這次沒有寫入，候選仍待審。",
  knowledgeKeyTaken:
    "這個 idempotencyKey 已經記錄過內容不同的 Knowledge；這次沒有寫入。要另外記錄請換一個 idempotencyKey。",
  knowledgeKeyOfAnotherWrite:
    "這個 operationId 已經用在另一次 Knowledge 寫入；這次沒有寫入。另一次操作請換一個 operationId。",
  knowledgeKeyUnreadable:
    "這個 operationId 或 idempotencyKey 已經用過，但當時存下的內容讀不懂，無法確認這次是不是同一次操作；這次沒有寫入。請先看這則 Knowledge 目前的內容，還需要寫入就換一個。",
  knowledgeChangedSinceRead:
    "這則 Knowledge 在讀取之後已被更新；這次沒有寫入。請先看過 knowledge 裡目前的內容，再決定要不要寫入。",
  knowledgeSourceVoided:
    "來源 Session 已作廢；這次沒有寫入。作廢有誤時先還原它；內容仍成立但與它無關時，不帶 sessionId 再記錄。",
  backfillKeyTaken: "這個 idempotencyKey 已被其他範圍的請求使用，這次沒有建立請求；請改用新的 idempotencyKey。",
  backfillNotNeeded: "目前沒有缺資料的工作需要補上。",
  backfillNotCancellable: "只有等待 Agent 處理或 Agent 處理中的補資料請求可以取消。",
  backfillCancelledBeforeRead: "這筆補資料請求已取消；請由使用者重新建立請求後再處理。",
  backfillCancelledBeforeWrite: "這筆補資料請求已取消；不允許再寫入 Session。",
  summaryVersionGone: "這次報告提煉已經發布過，但發布的版本已不存在（已被移除）；請建立新的提煉請求。",
  synthesisKeyTaken:
    "這個 idempotencyKey 已被其他範圍、期間或日曆的請求使用，這次沒有建立請求；請改用新的 idempotencyKey。",
  synthesisRetryRejected: "這次報告提煉在重試前已被其他流程更新，請重新整理狀態。",
  synthesisNotCancellable: "只有等待 Agent 處理或 Agent 處理中的報告提煉可以取消。",
  synthesisCancelled: "這次報告提煉已取消；請建立新的提煉請求後再取得報告 Context。",
  synthesisWithoutCalendar:
    "這次報告提煉在記錄日曆之前建立，無法得知它的日子；請重試（retry）建立新的提煉請求後再取得報告 Context。",
  synthesisCalendarUnreadable:
    "這次報告提煉存下的日曆讀不懂，無法得知它的日子；請先取消（cancel）再重試（retry），建立新的提煉請求後再取得報告 Context。",
  keyNamesSeveralRecords:
    "這個 idempotencyKey 在這個專案已有別的電腦記的紀錄，或不只一筆紀錄用過，無法確認這次是哪一件工作，這次沒有寫入任何內容。candidates 裡有這次的同一件工作時，用那一筆的 idempotencyKey（record:…）重送；都不是同一件時，改用新的 idempotencyKey 另記一筆。",
  keyNamesRecordElsewhere:
    "這個 idempotencyKey 指定的紀錄不在這台電腦的這個專案，這次沒有寫入任何內容；請先匯入那台電腦的專案資料檔，再重送。record: 開頭的 idempotencyKey 只用來指既有的紀錄，新的工作要自己取另一個。",
  keyNamesDeletedRecord:
    "這個 idempotencyKey 的紀錄已被使用者永久刪除，這次沒有寫入任何內容。同一件工作不要再記一次；另一件工作請改用新的 idempotencyKey。",
  keyHeldByOtherRecord:
    "這個 idempotencyKey 已被其他紀錄使用，這次沒有寫入任何內容；請改用新的 idempotencyKey 再結案。",
  finalizeUnconfirmed:
    "同一 idempotencyKey 的紀錄是升級前完成或匯入而來，沒有留下當時的請求，無法確認這次送來的內容和當時相同，這次沒有寫入任何內容；紀錄還在，請先讀取這筆 Session，缺少的內容用對應的更新工具補上。同一件工作不要改用新的 idempotencyKey。",
  finalizeUnreadable:
    "同一 idempotencyKey 的紀錄，驗證狀態讀不懂，無法確認那件工作是否已經完成；這次沒有寫入任何內容。紀錄還在，請先讀取這筆 Session，再用對應的更新工具送完整的驗證與缺少的內容。同一件工作不要改用新的 idempotencyKey。",
  finalizeDiffers:
    "同一 idempotencyKey 已經完成過，這次送來的內容和當時不同，這次沒有寫入任何內容；要修改這筆 Session 請用對應的更新工具，要另記一筆請改用新的 idempotencyKey。",
  evidenceVoided:
    "這個 reference 的證據已作廢，這次沒有寫入。要恢復原內容請取消作廢；要更正請帶 correctsVoidedAt 與正確摘要；新的觀察請用不同的 reference。",
  evidenceDiffers: "這筆紀錄已有相同 reference 的證據，內容不同；若是新的觀察請用不同的 reference。",
  evidenceNotHere:
    "這台電腦沒有這筆證據，這次沒有寫入。要更正請先匯入另一台電腦的資料；若是新的觀察，請拿掉 correctsVoidedAt。",
  decisionPromotedByAgent:
    "這筆決策已由 Agent 升級為 Knowledge，且那筆 Knowledge 仍有效，這次沒有寫入任何內容；要改判請先推翻 Agent 的判定（POST /api/session-decisions/:id/overturn）。",
  decisionPromotedByUser:
    "這筆決策已升級為 Knowledge，且那筆 Knowledge 仍有效，這次沒有寫入任何內容；要改判請先封存那筆 Knowledge。",
  voidedTakesNoEvidence: "已作廢的 Session 不可附加證據；請先還原。",
  voidedTakesNoDiagram: "已作廢的 Session 不可附加圖表；請先還原。",
  workSummaryUnreadable:
    "這筆工作原有的工作摘要讀不懂，只改其中幾段會弄丟其餘的內容，這次沒有寫入任何內容。請一次送完整五段（mode=replace）；讀不懂的原文會留在歷史。",
  changedFilesUnreadable:
    "這筆工作原有的檔案清單、來源或狀態讀不懂，併入會弄丟其餘的內容，這次沒有寫入任何內容。請用 changedFilesMode=replace 送完整的 changedFiles、changedFilesProvenance 與 changedFileChanges；讀不懂的原文會留在歷史。",
  pageSectionsUnreadable:
    "這份知識頁目前的章節讀不懂，只改其中幾節會弄丟其餘的內容，這次沒有寫入任何內容。請用 sections 送完整的頁面。",
  requestSourcesUnreadable:
    "這個請求存著的來源清單讀不懂，無法確認引用的工作是不是它的來源，所以這次沒有寫入，請求維持原狀。請使用者取消這個請求，再建立新的。",
  copiedListUnreadable:
    "這筆內容有一份清單讀不懂（field 說是哪一份：tags 是標籤、references 是參考、appliesTo 是適用範圍），照抄會把它變成空的，這次沒有寫入任何內容。請在這次的內容裡自己填這一份。",
  updateKeyUnconfirmed:
    "這個 idempotencyKey 是舊版留下的紀錄，無法確認這次請求與當時是同一筆，這次沒有寫入任何內容；請改用新的 idempotencyKey。",
  summaryKeyTaken: "這個摘要更新 idempotencyKey 已經用於不同的 Session、模式或內容；請使用新的 idempotencyKey。",
  workSummaryKeyTaken:
    "這個 workSummary 更新 idempotencyKey 已經用於不同的 Session、模式或內容；請使用新的 idempotencyKey。",
  editsKeyTaken:
    "這個儲存的 idempotencyKey 已經用於不同的 Session 或內容，這次沒有寫入任何內容；請使用新的 idempotencyKey。",
} as const;

type ReasonName = keyof typeof REASON_ZH;

/** @internal test-only outside this file */
export const REASON_EN: Readonly<Record<ReasonName, string>> = {
  agentReviewNotNeeded:
    "This project has no decision, Knowledge candidate or Knowledge due for a recheck waiting for Agent review. " +
    "Items you overturned are not sent for review again; decide on them yourself under Needs attention.",
  backupNotDeleted: "The backup file could not be deleted.",
  candidatesNotNeeded: "This project has no Session left to review for Knowledge candidates.",
  candidateSourceVoided:
    "The source Session is voided or not in this project. Nothing was written, and the candidate still awaits review.",
  candidateKeyTaken:
    "Knowledge with different content already uses this candidate's internal key. Nothing was written, and the candidate still awaits review.",
  knowledgeKeyTaken:
    "This idempotencyKey already recorded Knowledge with different content. Nothing was written. Use another idempotencyKey to record it separately.",
  knowledgeKeyOfAnotherWrite:
    "This operationId was already used for another Knowledge write. Nothing was written. Use a new operationId for another operation.",
  knowledgeKeyUnreadable:
    "This operationId or idempotencyKey was used before, but what it stored cannot be read, so it cannot be confirmed that this is the same operation. Nothing was written. Look at the Knowledge as it is now, and use another one if it still has to be written.",
  knowledgeChangedSinceRead:
    "This Knowledge was updated after it was read. Nothing was written. Read its current content in knowledge, then decide again.",
  knowledgeSourceVoided:
    "The source Session is voided. Nothing was written. Restore it first if the void was a mistake, or record the Knowledge again without sessionId if it still holds on its own.",
  backfillKeyTaken:
    "A request for another scope already uses this idempotencyKey, so no request was created. Use a new idempotencyKey.",
  backfillNotNeeded: "No metadata needs to be backfilled now.",
  backfillNotCancellable:
    "Only a metadata backfill that is waiting for an Agent or being handled by one can be cancelled.",
  backfillCancelledBeforeRead:
    "This metadata backfill request was cancelled. The user has to create a new request first.",
  backfillCancelledBeforeWrite: "This metadata backfill request was cancelled and can no longer write to Sessions.",
  summaryVersionGone:
    "This report synthesis was already published, but the published version no longer exists (it was removed). Create a new synthesis request.",
  synthesisKeyTaken:
    "A request for another scope, period or calendar already uses this idempotencyKey, so no request was created. Use a new idempotencyKey.",
  synthesisRetryRejected: "Something else updated this report synthesis before the retry. Refresh its status.",
  synthesisNotCancellable:
    "Only a report synthesis that is waiting for an Agent or being handled by one can be cancelled.",
  synthesisCancelled:
    "This report synthesis was cancelled. Create a new synthesis request before reading the report context.",
  synthesisWithoutCalendar:
    "This report synthesis was created before calendars were recorded, so its days are unknown. Retry it to create a new synthesis request before reading the report context.",
  synthesisCalendarUnreadable:
    "The calendar stored for this report synthesis cannot be read, so its days are unknown. Cancel it, then retry it to create a new synthesis request before reading the report context.",
  keyNamesSeveralRecords:
    "In this project a record made on another computer, or more than one record, already used this idempotencyKey, so it is unclear which work this is. Nothing was written. If candidates lists this same work, send it again with that record's idempotencyKey (record:…); if none is the same work, record it with a new idempotencyKey.",
  keyNamesRecordElsewhere:
    "The record this idempotencyKey names is not in this project on this computer. Nothing was written. Import the project data file from that computer first, then send it again. An idempotencyKey that starts with record: only names an existing record; new work needs one of its own.",
  keyNamesDeletedRecord:
    "The user permanently deleted the record of this idempotencyKey. Nothing was written. Do not record the same work again; use a new idempotencyKey for other work.",
  keyHeldByOtherRecord:
    "Another record already uses this idempotencyKey. Nothing was written. Finalize with a new idempotencyKey.",
  finalizeUnconfirmed:
    "The record of this idempotencyKey was finished before an upgrade or was imported, and its original request was not kept, so it cannot be confirmed that this content is the same. Nothing was written. The record is still there: read that Session first, and add what is missing with the matching update tool. Do not use a new idempotencyKey for the same work.",
  finalizeUnreadable:
    "The verification of the record of this idempotencyKey cannot be read, so it cannot be told whether that work was finished. Nothing was written. The record is still there: read that Session first, then send a whole verification and what is missing with the matching update tools. Do not use a new idempotencyKey for the same work.",
  finalizeDiffers:
    "This idempotencyKey was already finalized with different content. Nothing was written. Change that Session with the matching update tool, or use a new idempotencyKey to record another one.",
  evidenceVoided:
    "The evidence of this reference is voided. Nothing was written. Undo the void to restore it, send correctsVoidedAt with the right summary to correct it, or use another reference for a new observation.",
  evidenceDiffers:
    "This record already has evidence of the same reference with different content. Use another reference for a new observation.",
  evidenceNotHere:
    "This evidence is not on this computer. Nothing was written. Import the other computer's data before correcting it, or leave out correctsVoidedAt for a new observation.",
  decisionPromotedByAgent:
    "An Agent turned this decision into Knowledge that is still active. Nothing was written. To judge it again, overturn the Agent's verdict first (POST /api/session-decisions/:id/overturn).",
  decisionPromotedByUser:
    "This decision became Knowledge that is still active. Nothing was written. To judge it again, archive that Knowledge first.",
  voidedTakesNoEvidence: "Evidence cannot be attached to a voided Session. Restore it first.",
  voidedTakesNoDiagram: "A diagram cannot be attached to a voided Session. Restore it first.",
  workSummaryUnreadable:
    "The stored work summary of this Session cannot be read, so changing some of its sections would lose the others. Nothing was written. Send all five sections at once (mode=replace); the history keeps the text that could not be read.",
  changedFilesUnreadable:
    "The stored file list of this Session, its sources or its statuses cannot be read, so merging into it would lose the rest. Nothing was written. Send the whole changedFiles, changedFilesProvenance and changedFileChanges with changedFilesMode=replace; the history keeps the text that could not be read.",
  pageSectionsUnreadable:
    "The stored sections of this Knowledge page cannot be read, so changing some of them would lose the others. Nothing was written. Send the whole page in sections.",
  requestSourcesUnreadable:
    "The saved list of this request's source Sessions cannot be read, so the cited Sessions cannot be checked against it. Nothing was written and the request is as it was. The user can cancel this request and make a new one.",
  copiedListUnreadable:
    "One of the lists of this record cannot be read (field says which: tags, references or appliesTo), and copying it would leave it empty. Nothing was written. Give that list yourself.",
  updateKeyUnconfirmed:
    "An earlier version left the record of this idempotencyKey, so it cannot be confirmed that this is the same request. Nothing was written. Use a new idempotencyKey.",
  summaryKeyTaken:
    "This summary update idempotencyKey was already used for another Session, mode or content. Use a new idempotencyKey.",
  workSummaryKeyTaken:
    "This workSummary update idempotencyKey was already used for another Session, mode or content. Use a new idempotencyKey.",
  editsKeyTaken:
    "The idempotencyKey of this save was already used for another Session or content. Nothing was written. Use a new idempotencyKey.",
};

/**
 * The outcomes whose `reason` a service words. The reason of any other is a code, or text of a user or an Agent.
 * @internal test-only outside this file
 */
export const REASONS_OF_OUTCOME: Readonly<Record<string, readonly ReasonName[]>> = {
  agent_review_not_needed: ["agentReviewNotNeeded"],
  backup_unavailable: ["backupNotDeleted"],
  evidence_voided: ["evidenceVoided"],
  idempotency_conflict: [
    "candidateKeyTaken",
    "knowledgeKeyTaken",
    "knowledgeKeyOfAnotherWrite",
    "knowledgeKeyUnreadable",
    "backfillKeyTaken",
    "synthesisKeyTaken",
    "keyNamesSeveralRecords",
    "keyNamesRecordElsewhere",
    "keyNamesDeletedRecord",
    "keyHeldByOtherRecord",
    "finalizeUnconfirmed",
    "finalizeUnreadable",
    "finalizeDiffers",
    "evidenceDiffers",
    "evidenceNotHere",
  ],
  knowledge_candidates_not_needed: ["candidatesNotNeeded"],
  metadata_backfill_cancel_rejected: ["backfillNotCancellable"],
  metadata_backfill_not_needed: ["backfillNotNeeded"],
  metadata_backfill_request_not_ready: ["backfillCancelledBeforeRead", "backfillCancelledBeforeWrite"],
  report_summary_request_not_ready: ["summaryVersionGone"],
  report_synthesis_cancel_rejected: ["synthesisNotCancellable"],
  report_synthesis_request_not_ready: ["synthesisCancelled", "synthesisWithoutCalendar", "synthesisCalendarUnreadable"],
  report_synthesis_retry_rejected: ["synthesisRetryRejected"],
  session_edits_idempotency_conflict: ["editsKeyTaken", "updateKeyUnconfirmed"],
  // The other reasons of `skipped` are the policy's, in English.
  skipped: ["knowledgeSourceVoided", "voidedTakesNoEvidence", "voidedTakesNoDiagram"],
  skipped_source_voided: ["candidateSourceVoided"],
  stored_value_unreadable: [
    "workSummaryUnreadable",
    "changedFilesUnreadable",
    "pageSectionsUnreadable",
    "copiedListUnreadable",
    "requestSourcesUnreadable",
  ],
  summary_update_idempotency_conflict: ["summaryKeyTaken", "updateKeyUnconfirmed"],
  decision_promoted: ["decisionPromotedByAgent", "decisionPromotedByUser"],
  version_conflict: ["knowledgeChangedSinceRead"],
  work_summary_update_idempotency_conflict: ["workSummaryKeyTaken", "updateKeyUnconfirmed"],
};

/** An answer as a person reads it. The recorded reason of a request that failed is left as it was written. */
export function reasonInLanguage<Result>(result: Result, language: DisplayLanguage): Result {
  if (language === "zh-TW" || typeof result !== "object" || result === null) return result;
  const { outcome, reason, request }: AnsweredResult = result;
  if (typeof outcome !== "string" || reason === undefined || reason === request?.failureReason) return result;
  const name = REASONS_OF_OUTCOME[outcome]?.find((entry) => REASON_ZH[entry] === reason);
  return name ? { ...result, reason: REASON_EN[name] } : result;
}
