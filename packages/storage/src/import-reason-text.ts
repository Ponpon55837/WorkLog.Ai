import type { ProjectDataImportPreview } from "@work-intelligence/core";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";

/** A page whose text shown on `where` its own history has gone past. */
const PAGE_ORDER_ZH = (where: string): string =>
  `${where}顯示的正文不是該台版本歷史中時間最晚的一版，無法判斷哪一份正文較新，正文與歷史都沒有改。請核對兩台的正文，在${where}把要保留的內容存一次，再匯入。`;
const PAGE_ORDER_EN = (where: string): string =>
  `The text shown on ${where} is not the latest version in the history there, so it cannot be told which text is newer; neither the text nor the history was changed. Compare the texts of both computers, save the one to keep on ${where}, and import again.`;

/**
 * Why an import leaves a row out: one of these sentences, or several one after another. The plan holds this text; the
 * other language is chosen where the answer leaves (`conflictsInLanguage`). Each language is a constant of its own, as
 * in result-reason-text.ts, and calls nothing the bundler has to keep: the MCP server leaves the English out.
 */
export const IMPORT_REASON_ZH = {
  contentDiffers: "相同 ID 的既有資料內容不同。",
  partRefused: "這筆工作紀錄有一張圖、一個決策或一個未結項無法匯入，整筆不匯入：",
  otherOwner: "相同 ID 的既有資料屬於另一個專案或上層資料，不會被覆寫。",
  newerContent: "匯入資料較新；選擇「較新者優先」即可更新本機資料。",
  masked: "匯入檔的內容較新，但含有這台電腦會遮蔽的文字，保留本機內容。",
  fork: "匯入後會有多條規則取代這一筆，它們都保留有效，請到待處理清單決定。",
  opposed: "兩台電腦對這組規則的決定相反，這一組這次不匯入。請在其中一台封存或恢復後再匯入。",
  projectNotInFile: "所屬專案不在匯入檔中。",
  sessionNotInFile: "所屬 Session 不在匯入檔中。",
  correctionNotTaken: "歷程說已更正，這台的證據仍是作廢。",
  uniqueTaken: "唯一識別值已被另一筆資料使用。",
  duplicateInFile: "匯入檔內有重複的唯一識別值。",
  onlyPathsDiffer: "只有路徑不同；請確認路徑前綴轉換。",
  sessionNotImported: "所屬的工作紀錄沒有匯入。",
  leftUnreadable: "這台讀不懂這個決策還剩哪些工作，這一筆這次不匯入，本機的保持原樣。",
  tornCopy: "匯入檔的內容較新，但這些地方已經損壞，讀不出來，這一筆這次不匯入，本機的保持原樣：",
  fillable: "這台有內容已經損壞，匯入檔的同一版讀得出來；選擇「較新者優先」即可用檔案的補上。",
  cellWorkSummary: "五段摘要。",
  cellChangedFiles: "改動檔案清單。",
  cellFileSources: "改動檔案的來源。",
  cellFileStatuses: "改動檔案的狀態。",
  cellVerification: "驗證。",
  cellLeft: "決策剩下的工作。",
  cellTags: "標籤。",
  cellReferences: "參考資料。",
  cellAppliesTo: "適用範圍。",
  cellOverlaps: "重複比對的結果。",
  cellDiagram: "圖表的內容。",
  cellSections: "知識頁的正文。",
  cellOther: "其他內容。",
  duplicateProject: "匯入檔中有重複的專案 ID。",
  projectUnavailable: "所屬專案發生衝突或不存在。",
  unnamed: "資料衝突。",
  pageOrderHere: PAGE_ORDER_ZH("這台"),
  pageOrderThere: PAGE_ORDER_ZH("另一台"),
  pageOrderBoth: PAGE_ORDER_ZH("這台與另一台"),
  otherProject: "上層資料屬於另一個專案。",
  linkToItself: "Session 不可與自己建立關聯。",
  cleanupEventHalf: "清理稽核事件必須同時引用請求與提案。",
  cleanupEventStatus: "清理稽核事件必須對應已接受且狀態一致的提案。",
  cleanupEventUnavailable: "清理稽核事件引用的請求或提案發生衝突或不存在。",
  cleanupEventScope: "清理稽核事件的請求、提案、項目必須屬於同一專案與請求。",
  sessionUnavailable: "關聯的 Session 發生衝突或不存在。",
  linkedSessionUnavailable: "關聯的其中一端 Session 發生衝突或不存在。",
  knowledgeUnavailable: "關聯的 Knowledge 發生衝突或不存在。",
  requestUnavailable: "關聯的請求發生衝突或不存在。",
  voidTargetUnavailable: "作廢紀錄的目標發生衝突或不存在。",
  voidSessionMismatch: "作廢紀錄的 Session 與它的目標所屬的 Session 不一致。",
  reviewRequestUnavailable: "Agent 審查資料對應的請求發生衝突或不存在。",
  reviewDecisionSession: "Agent 審查項目的來源 Session 與它引用的決策所屬的 Session 不一致。",
  reviewKnowledgeUnavailable: "Agent 審查項目引用的 Knowledge 發生衝突或不存在。",
  itemSession: "待結項必須關聯同一專案中可用的來源 Session。",
  itemEventActor: "待結項稽核事件的 actor Session 必須位於同一專案。",
  itemEventUnavailable: "待結項稽核事件對應的項目發生衝突或不存在。",
  itemEventProject: "待結項稽核事件必須屬於對應項目的專案。",
  cleanupItemTarget: "清理快照項目必須引用同一專案中可用的待結項。",
  cleanupItemSession: "清理快照項目的來源 Session 必須位於同一專案。",
  cleanupItemSource: "清理快照項目的來源 Session 必須與待結項來源一致。",
  cleanupItemSubmission: "清理快照項目的提交紀錄必須屬於同一專案與請求。",
  cleanupItemSubmissionUnavailable: "清理快照項目的提交紀錄發生衝突或不存在。",
  cleanupItemRequestUnavailable: "清理快照項目對應的請求發生衝突或不存在。",
  cleanupItemProject: "清理快照項目與請求必須屬於同一專案。",
  submissionRequestUnavailable: "清理提案提交對應的請求發生衝突或不存在。",
  submissionProject: "清理提案提交與請求必須屬於同一專案。",
  proposalUnavailable: "清理提案關聯的請求、快照項目或提交紀錄發生衝突或不存在。",
  proposalScope: "清理提案及其關聯資料必須屬於同一專案與請求。",
  proposalItemUnexamined: "清理提案對應的快照項目必須已被檢視。",
  proposalEvidenceSession: "清理提案證據 Session 必須位於提案所屬專案。",
  proposalEvidenceUnavailable: "清理提案證據對應的提案發生衝突或不存在。",
  pageCursor: "知識頁的已檢查游標必須指向同一專案中可用的 Session。",
  pageVersionNotImported: "知識頁版本對應的頁面不在匯入範圍內。",
  pageVersionUnavailable: "知識頁版本對應的頁面發生衝突或不存在。",
  pageRequestNotImported: "更新請求對應的知識頁不在匯入範圍內。",
  pageRequestUnavailable: "更新請求對應的知識頁發生衝突或不存在。",
  confirmingSessionUnavailable: "Knowledge 的最後確認 Session 發生衝突或不存在。",
  supersededUnavailable: "Knowledge 的 supersedes 目標發生衝突或不存在。",
  decisionKnowledgeUnavailable: "決策引用的 Knowledge 發生衝突或不存在。",
  feedbackNotImported: "Knowledge 回饋對應的 Knowledge 不在匯入範圍內。",
  feedbackUnavailable: "Knowledge 回饋對應的 Knowledge 發生衝突或不存在。",
};

export type ImportReasonName = keyof typeof IMPORT_REASON_ZH;

/** @internal test-only outside this file */
export const IMPORT_REASON_EN: Readonly<Record<ImportReasonName, string>> = {
  contentDiffers: "Existing data with the same ID has different content.",
  partRefused:
    "This work record has a diagram, a decision or an outstanding item that cannot be imported, so none of the record is imported:",
  otherOwner: "Existing data with the same ID belongs to another project or parent record and will not be overwritten.",
  newerContent: 'The imported data is newer; choose "Newer wins" to update the local data.',
  masked: "The copy in the import file is newer but has text this computer masks, so the local content is kept.",
  fork: 'After the import several rules replace this one. All of them stay active; decide under "Needs attention".',
  opposed:
    "The two computers decided opposite things about this group of rules, so it was not imported. Archive or restore one of them on either computer, then import again.",
  projectNotInFile: "Its project is not in the import file.",
  sessionNotInFile: "Its Session is not in the import file.",
  correctionNotTaken: "The history says it was corrected, but the evidence on this computer is still voided.",
  uniqueTaken: "The unique identifier is already used by another record.",
  duplicateInFile: "The import file contains a duplicate unique identifier.",
  onlyPathsDiffer: "Only the path differs; check the path prefix replacement.",
  sessionNotImported: "Its work record was not imported.",
  leftUnreadable:
    "What is left of this decision cannot be read on this computer, so this one was not imported and stays as it is here.",
  tornCopy:
    "The copy in the import file is newer, but these parts of it are damaged and cannot be read, so it was not imported and the one here stays as it is:",
  fillable:
    'Part of the copy here is damaged and cannot be read, and the same version in the import file can; choose "Newer wins" to fill it in from the file.',
  cellWorkSummary: "The five-part summary.",
  cellChangedFiles: "The list of changed files.",
  cellFileSources: "The sources of the changed files.",
  cellFileStatuses: "The statuses of the changed files.",
  cellVerification: "The verification.",
  cellLeft: "What is left of a decision.",
  cellTags: "The tags.",
  cellReferences: "The references.",
  cellAppliesTo: "What it applies to.",
  cellOverlaps: "The result of the duplicate check.",
  cellDiagram: "The content of a diagram.",
  cellSections: "The text of a page.",
  cellOther: "Other content.",
  duplicateProject: "The import file contains a duplicate project ID.",
  projectUnavailable: "Its project is in conflict or missing.",
  unnamed: "Data conflict.",
  pageOrderHere: /* @__PURE__ */ PAGE_ORDER_EN("this computer"),
  pageOrderThere: /* @__PURE__ */ PAGE_ORDER_EN("the other computer"),
  pageOrderBoth: /* @__PURE__ */ PAGE_ORDER_EN("this computer and the other one"),
  otherProject: "The parent record belongs to another project.",
  linkToItself: "A Session cannot be related to itself.",
  cleanupEventHalf: "A cleanup audit event must reference both a request and a proposal.",
  cleanupEventStatus: "A cleanup audit event must match an accepted proposal in the same state.",
  cleanupEventUnavailable: "The request or proposal the cleanup audit event references is in conflict or missing.",
  cleanupEventScope:
    "The request, proposal and item of a cleanup audit event must belong to the same project and request.",
  sessionUnavailable: "The related Session is in conflict or missing.",
  linkedSessionUnavailable: "The Session at one end of the relation is in conflict or missing.",
  knowledgeUnavailable: "The related Knowledge is in conflict or missing.",
  requestUnavailable: "The related request is in conflict or missing.",
  voidTargetUnavailable: "The target of the void record is in conflict or missing.",
  voidSessionMismatch: "The void record's Session is not the Session its target belongs to.",
  reviewRequestUnavailable: "The request of this Agent review data is in conflict or missing.",
  reviewDecisionSession: "The Agent review item's source Session is not the Session its decision belongs to.",
  reviewKnowledgeUnavailable: "The Knowledge the Agent review item references is in conflict or missing.",
  itemSession: "An outstanding item must reference an available source Session in the same project.",
  itemEventActor: "The actor Session of an outstanding item's audit event must be in the same project.",
  itemEventUnavailable: "The item of the outstanding item audit event is in conflict or missing.",
  itemEventProject: "An outstanding item's audit event must belong to the item's project.",
  cleanupItemTarget: "A cleanup snapshot item must reference an available outstanding item in the same project.",
  cleanupItemSession: "The source Session of a cleanup snapshot item must be in the same project.",
  cleanupItemSource: "A cleanup snapshot item must have the same source Session as its outstanding item.",
  cleanupItemSubmission: "The submission of a cleanup snapshot item must belong to the same project and request.",
  cleanupItemSubmissionUnavailable: "The submission of the cleanup snapshot item is in conflict or missing.",
  cleanupItemRequestUnavailable: "The request of the cleanup snapshot item is in conflict or missing.",
  cleanupItemProject: "A cleanup snapshot item and its request must belong to the same project.",
  submissionRequestUnavailable: "The request of the cleanup proposal submission is in conflict or missing.",
  submissionProject: "A cleanup proposal submission and its request must belong to the same project.",
  proposalUnavailable: "The request, snapshot item or submission of the cleanup proposal is in conflict or missing.",
  proposalScope: "A cleanup proposal and its related data must belong to the same project and request.",
  proposalItemUnexamined: "The snapshot item of a cleanup proposal must have been reviewed.",
  proposalEvidenceSession: "An evidence Session of a cleanup proposal must be in the proposal's project.",
  proposalEvidenceUnavailable: "The proposal of the cleanup proposal evidence is in conflict or missing.",
  pageCursor: "A Knowledge page's reviewed-up-to cursor must point to an available Session in the same project.",
  pageVersionNotImported: "The page of this Knowledge page version is not part of the import.",
  pageVersionUnavailable: "The page of this Knowledge page version is in conflict or missing.",
  pageRequestNotImported: "The Knowledge page of this update request is not part of the import.",
  pageRequestUnavailable: "The Knowledge page of this update request is in conflict or missing.",
  confirmingSessionUnavailable: "The Session that last confirmed the Knowledge is in conflict or missing.",
  supersededUnavailable: "The Knowledge this one supersedes is in conflict or missing.",
  decisionKnowledgeUnavailable: "The Knowledge the decision references is in conflict or missing.",
  feedbackNotImported: "The Knowledge this feedback is about is not part of the import.",
  feedbackUnavailable: "The Knowledge this feedback is about is in conflict or missing.",
};

const REASON_NAMES = Object.keys(IMPORT_REASON_ZH) as ImportReasonName[];

/** No sentence begins with another (import-reason-text.test.ts), so a reason divides into them in one way only. */
function importReasonInEnglish(reason: string): string {
  const sentences: string[] = [];
  let rest = reason;
  while (rest !== "") {
    const next = REASON_NAMES.find((name) => rest.startsWith(IMPORT_REASON_ZH[name]));
    if (next === undefined) return reason;
    sentences.push(IMPORT_REASON_EN[next]);
    rest = rest.slice(IMPORT_REASON_ZH[next].length);
  }
  return sentences.join(" ");
}

/** A preview as a person reads it: each conflict says why in `language`. */
export function conflictsInLanguage<
  Preview extends Pick<ProjectDataImportPreview, "conflictDetails" | "conflictGroups">,
>(preview: Preview, language: DisplayLanguage): Preview {
  if (language === "zh-TW") return preview;
  const inEnglish = <Conflict extends { reason: string }>(conflict: Conflict): Conflict => ({
    ...conflict,
    reason: importReasonInEnglish(conflict.reason),
  });
  return {
    ...preview,
    conflictDetails: preview.conflictDetails.map(inEnglish),
    conflictGroups: preview.conflictGroups.map(inEnglish),
  };
}
