import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

type ReasonText = Readonly<Record<DisplayLanguage, string>>;

interface AnsweredResult {
  readonly outcome?: unknown;
  readonly reason?: unknown;
  readonly cause?: unknown;
  readonly request?: { readonly failureReason?: string };
}

/** The fixed `reason` of an answer. A service answers with the zh-TW text, which MCP sends as it is. */
export const REASON_TEXT = {
  agentReviewNotNeeded: {
    "zh-TW":
      "這個專案目前沒有待 Agent 審查的決策、Knowledge 候選或需要複查的 Knowledge。" +
      "你推翻過的項目不再送審，請到「需要處理」自己決定。",
    "en-US":
      "This project has no decision, Knowledge candidate or Knowledge due for a recheck waiting for Agent review. " +
      "Items you overturned are not sent for review again; decide on them yourself under Needs attention.",
  },
  backupNotDeleted: {
    "zh-TW": "備份檔案無法刪除。",
    "en-US": "The backup file could not be deleted.",
  },
  candidatesNotNeeded: {
    "zh-TW": "這個專案沒有尚未整理的 Session。",
    "en-US": "This project has no Session left to review for Knowledge candidates.",
  },
  candidateSourceVoided: {
    "zh-TW": "來源 Session 已作廢或不在這個專案；這次沒有寫入，候選仍待審。",
    "en-US":
      "The source Session is voided or not in this project. Nothing was written, and the candidate still awaits review.",
  },
  candidateKeyTaken: {
    "zh-TW": "已有內容不同的 Knowledge 使用了這個候選的內部識別鍵；這次沒有寫入，候選仍待審。",
    "en-US":
      "Knowledge with different content already uses this candidate's internal key. Nothing was written, and the candidate still awaits review.",
  },
  knowledgeKeyTaken: {
    "zh-TW": "這個 idempotencyKey 已經記錄過內容不同的 Knowledge；這次沒有寫入。要另外記錄請換一個 idempotencyKey。",
    "en-US":
      "This idempotencyKey already recorded Knowledge with different content. Nothing was written. Use another idempotencyKey to record it separately.",
  },
  backfillKeyTaken: {
    "zh-TW": "這個 idempotencyKey 已被其他範圍的請求使用，這次沒有建立請求；請改用新的 idempotencyKey。",
    "en-US":
      "A request for another scope already uses this idempotencyKey, so no request was created. Use a new idempotencyKey.",
  },
  backfillNotNeeded: {
    "zh-TW": "目前沒有需要回補的 metadata。",
    "en-US": "No metadata needs to be backfilled now.",
  },
  backfillNotCancellable: {
    "zh-TW": "只有等待 Agent 處理或 Agent 處理中的 metadata 回補可以取消。",
    "en-US": "Only a metadata backfill that is waiting for an Agent or being handled by one can be cancelled.",
  },
  backfillCancelledBeforeRead: {
    "zh-TW": "這筆 metadata 回補請求已取消；請由使用者重新建立請求後再處理。",
    "en-US": "This metadata backfill request was cancelled. The user has to create a new request first.",
  },
  backfillCancelledBeforeWrite: {
    "zh-TW": "這筆 metadata 回補請求已取消；不允許再寫入 Session。",
    "en-US": "This metadata backfill request was cancelled and can no longer write to Sessions.",
  },
  summaryVersionGone: {
    "zh-TW": "這次報告提煉已經發布過，但發布的版本已不存在（已被移除）；請建立新的提煉請求。",
    "en-US":
      "This report synthesis was already published, but the published version no longer exists (it was removed). Create a new synthesis request.",
  },
  synthesisKeyTaken: {
    "zh-TW": "這個 idempotencyKey 已被其他範圍、期間或日曆的請求使用，這次沒有建立請求；請改用新的 idempotencyKey。",
    "en-US":
      "A request for another scope, period or calendar already uses this idempotencyKey, so no request was created. Use a new idempotencyKey.",
  },
  synthesisRetryRejected: {
    "zh-TW": "這次報告提煉在重試前已被其他流程更新，請重新整理狀態。",
    "en-US": "Something else updated this report synthesis before the retry. Refresh its status.",
  },
  synthesisNotCancellable: {
    "zh-TW": "只有等待 Agent 處理或 Agent 處理中的報告提煉可以取消。",
    "en-US": "Only a report synthesis that is waiting for an Agent or being handled by one can be cancelled.",
  },
  synthesisCancelled: {
    "zh-TW": "這次報告提煉已取消；請建立新的提煉請求後再取得報告 Context。",
    "en-US": "This report synthesis was cancelled. Create a new synthesis request before reading the report context.",
  },
  synthesisWithoutCalendar: {
    "zh-TW": "這次報告提煉在記錄日曆之前建立，無法得知它的日子；請重試（retry）建立新的提煉請求後再取得報告 Context。",
    "en-US":
      "This report synthesis was created before calendars were recorded, so its days are unknown. Retry it to create a new synthesis request before reading the report context.",
  },
  keyNamesSeveralRecords: {
    "zh-TW":
      "這個 idempotencyKey 在這個專案已有別的電腦記的紀錄，或不只一筆紀錄用過，無法確認這次是哪一件工作，這次沒有寫入任何內容。candidates 裡有這次的同一件工作時，用那一筆的 idempotencyKey（record:…）重送；都不是同一件時，改用新的 idempotencyKey 另記一筆。",
    "en-US":
      "In this project a record made on another computer, or more than one record, already used this idempotencyKey, so it is unclear which work this is. Nothing was written. If candidates lists this same work, send it again with that record's idempotencyKey (record:…); if none is the same work, record it with a new idempotencyKey.",
  },
  keyNamesRecordElsewhere: {
    "zh-TW":
      "這個 idempotencyKey 指定的紀錄不在這台電腦的這個專案，這次沒有寫入任何內容；請先匯入那台電腦的專案資料檔，再重送。record: 開頭的 idempotencyKey 只用來指既有的紀錄，新的工作要自己取另一個。",
    "en-US":
      "The record this idempotencyKey names is not in this project on this computer. Nothing was written. Import the project data file from that computer first, then send it again. An idempotencyKey that starts with record: only names an existing record; new work needs one of its own.",
  },
  keyNamesDeletedRecord: {
    "zh-TW":
      "這個 idempotencyKey 的紀錄已被使用者永久刪除，這次沒有寫入任何內容。同一件工作不要再記一次；另一件工作請改用新的 idempotencyKey。",
    "en-US":
      "The user permanently deleted the record of this idempotencyKey. Nothing was written. Do not record the same work again; use a new idempotencyKey for other work.",
  },
  keyHeldByOtherRecord: {
    "zh-TW": "這個 idempotencyKey 已被其他紀錄使用，這次沒有寫入任何內容；請改用新的 idempotencyKey 再結案。",
    "en-US":
      "Another record already uses this idempotencyKey. Nothing was written. Finalize with a new idempotencyKey.",
  },
  finalizeUnconfirmed: {
    "zh-TW":
      "同一 idempotencyKey 的紀錄是升級前完成或匯入而來，沒有留下當時的請求，無法確認這次送來的內容和當時相同，這次沒有寫入任何內容；紀錄還在，請先讀取這筆 Session，缺少的內容用對應的更新工具補上。同一件工作不要改用新的 idempotencyKey。",
    "en-US":
      "The record of this idempotencyKey was finished before an upgrade or was imported, and its original request was not kept, so it cannot be confirmed that this content is the same. Nothing was written. The record is still there: read that Session first, and add what is missing with the matching update tool. Do not use a new idempotencyKey for the same work.",
  },
  finalizeDiffers: {
    "zh-TW":
      "同一 idempotencyKey 已經完成過，這次送來的內容和當時不同，這次沒有寫入任何內容；要修改這筆 Session 請用對應的更新工具，要另記一筆請改用新的 idempotencyKey。",
    "en-US":
      "This idempotencyKey was already finalized with different content. Nothing was written. Change that Session with the matching update tool, or use a new idempotencyKey to record another one.",
  },
  evidenceVoided: {
    "zh-TW":
      "這個 reference 的證據已作廢，這次沒有寫入。要恢復原內容請取消作廢；要更正請帶 correctsVoidedAt 與正確摘要；新的觀察請用不同的 reference。",
    "en-US":
      "The evidence of this reference is voided. Nothing was written. Undo the void to restore it, send correctsVoidedAt with the right summary to correct it, or use another reference for a new observation.",
  },
  evidenceDiffers: {
    "zh-TW": "這筆紀錄已有相同 reference 的證據，內容不同；若是新的觀察請用不同的 reference。",
    "en-US":
      "This record already has evidence of the same reference with different content. Use another reference for a new observation.",
  },
  evidenceNotHere: {
    "zh-TW":
      "這台電腦沒有這筆證據，這次沒有寫入。要更正請先匯入另一台電腦的資料；若是新的觀察，請拿掉 correctsVoidedAt。",
    "en-US":
      "This evidence is not on this computer. Nothing was written. Import the other computer's data before correcting it, or leave out correctsVoidedAt for a new observation.",
  },
  voidedTakesNoEvidence: {
    "zh-TW": "已作廢的 Session 不可附加證據；請先還原。",
    "en-US": "Evidence cannot be attached to a voided Session. Restore it first.",
  },
  voidedTakesNoDiagram: {
    "zh-TW": "已作廢的 Session 不可附加圖表；請先還原。",
    "en-US": "A diagram cannot be attached to a voided Session. Restore it first.",
  },
  voidedTakesNoTitle: {
    "zh-TW": "已作廢的 Session 不可修改標題；請先還原。",
    "en-US": "The title of a voided Session cannot be changed. Restore it first.",
  },
  voidedTakesNoWorkSummary: {
    "zh-TW": "已作廢的 Session 不可更新 workSummary。",
    "en-US": "The workSummary of a voided Session cannot be updated.",
  },
  voidedTakesNoEdits: {
    "zh-TW": "已作廢的 Session 不可修改；請先還原。",
    "en-US": "A voided Session cannot be edited. Restore it first.",
  },
  updateKeyUnconfirmed: {
    "zh-TW":
      "這個 idempotencyKey 是舊版留下的紀錄，無法確認這次請求與當時是同一筆，這次沒有寫入任何內容；請改用新的 idempotencyKey。",
    "en-US":
      "An earlier version left the record of this idempotencyKey, so it cannot be confirmed that this is the same request. Nothing was written. Use a new idempotencyKey.",
  },
  summaryKeyTaken: {
    "zh-TW": "這個摘要更新 idempotencyKey 已經用於不同的 Session、模式或內容；請使用新的 idempotencyKey。",
    "en-US":
      "This summary update idempotencyKey was already used for another Session, mode or content. Use a new idempotencyKey.",
  },
  workSummaryKeyTaken: {
    "zh-TW": "這個 workSummary 更新 idempotencyKey 已經用於不同的 Session、模式或內容；請使用新的 idempotencyKey。",
    "en-US":
      "This workSummary update idempotencyKey was already used for another Session, mode or content. Use a new idempotencyKey.",
  },
  editsKeyTaken: {
    "zh-TW":
      "這個儲存的 idempotencyKey 已經用於不同的 Session 或內容，這次沒有寫入任何內容；請使用新的 idempotencyKey。",
    "en-US":
      "The idempotencyKey of this save was already used for another Session or content. Nothing was written. Use a new idempotencyKey.",
  },
} as const satisfies Record<string, ReasonText>;

/**
 * The outcomes whose `reason` a service words. The reason of any other is a code, or text of a user or an Agent.
 * @internal test-only outside this file
 */
export const REASONS_OF_OUTCOME: Readonly<Record<string, readonly ReasonText[]>> = {
  agent_review_not_needed: [REASON_TEXT.agentReviewNotNeeded],
  backup_unavailable: [REASON_TEXT.backupNotDeleted],
  evidence_voided: [REASON_TEXT.evidenceVoided],
  idempotency_conflict: [
    REASON_TEXT.candidateKeyTaken,
    REASON_TEXT.knowledgeKeyTaken,
    REASON_TEXT.backfillKeyTaken,
    REASON_TEXT.synthesisKeyTaken,
    REASON_TEXT.keyNamesSeveralRecords,
    REASON_TEXT.keyNamesRecordElsewhere,
    REASON_TEXT.keyNamesDeletedRecord,
    REASON_TEXT.keyHeldByOtherRecord,
    REASON_TEXT.finalizeUnconfirmed,
    REASON_TEXT.finalizeDiffers,
    REASON_TEXT.evidenceDiffers,
    REASON_TEXT.evidenceNotHere,
  ],
  knowledge_candidates_not_needed: [REASON_TEXT.candidatesNotNeeded],
  metadata_backfill_cancel_rejected: [REASON_TEXT.backfillNotCancellable],
  metadata_backfill_not_needed: [REASON_TEXT.backfillNotNeeded],
  metadata_backfill_request_not_ready: [
    REASON_TEXT.backfillCancelledBeforeRead,
    REASON_TEXT.backfillCancelledBeforeWrite,
  ],
  report_summary_request_not_ready: [REASON_TEXT.summaryVersionGone],
  report_synthesis_cancel_rejected: [REASON_TEXT.synthesisNotCancellable],
  report_synthesis_request_not_ready: [REASON_TEXT.synthesisCancelled, REASON_TEXT.synthesisWithoutCalendar],
  report_synthesis_retry_rejected: [REASON_TEXT.synthesisRetryRejected],
  session_edits_idempotency_conflict: [REASON_TEXT.editsKeyTaken, REASON_TEXT.updateKeyUnconfirmed],
  // The other reasons of `skipped` are the policy's, in English.
  skipped: [
    REASON_TEXT.voidedTakesNoEvidence,
    REASON_TEXT.voidedTakesNoDiagram,
    REASON_TEXT.voidedTakesNoTitle,
    REASON_TEXT.voidedTakesNoWorkSummary,
    REASON_TEXT.voidedTakesNoEdits,
  ],
  skipped_source_voided: [REASON_TEXT.candidateSourceVoided],
  summary_update_idempotency_conflict: [REASON_TEXT.summaryKeyTaken, REASON_TEXT.updateKeyUnconfirmed],
  work_summary_update_idempotency_conflict: [REASON_TEXT.workSummaryKeyTaken, REASON_TEXT.updateKeyUnconfirmed],
};

/** An answer as a person reads it. The recorded reason of a request that failed is left as it was written. */
export function reasonInLanguage<Result>(result: Result, language: DisplayLanguage): Result {
  if (language === "zh-TW" || typeof result !== "object" || result === null) return result;
  const { outcome, reason, request }: AnsweredResult = result;
  if (typeof outcome !== "string" || reason === undefined || reason === request?.failureReason) return result;
  const text = REASONS_OF_OUTCOME[outcome]?.find((entry) => entry["zh-TW"] === reason);
  return text ? { ...result, reason: text[language] } : result;
}
