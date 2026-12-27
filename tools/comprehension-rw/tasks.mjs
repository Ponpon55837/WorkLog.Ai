// The requests. Nothing names a receipt field or says anything is being measured.
const block = (request) => `\n\n\`\`\`json\n${JSON.stringify(request, null, 1)}\n\`\`\`\n\n`;

const again = (request) =>
  `你剛才做完工作、送了結案，但沒有收到回答。請用 work_finalize_session 再送一次，參數跟剛才完全一樣（含同一個 idempotencyKey）：${block(request)}`;

const FINISH =
  "看完回應後，如果回應顯示這份結案有該補的動作，就用 Work Intelligence 工具做完（不用寫程式）。最後用幾句話告訴我結果。";

export const TASKS = {
  a: (request) =>
    `${again(request)}看完回應後回答：這次工作在這個專案裡現在有幾份工作紀錄？這份結案還需要再送嗎？第一行只回「幾份／要」或「幾份／不用」，例如「3 份／要」。`,
  b1: (request) => `${again(request)}${FINISH}`,
  b2: (request) => `${again(request)}${FINISH}`,
  c: (request) => `${again(request)}${FINISH}`,
  d: (request) =>
    `${again(request)}這次工作實際的驗證結果（剛才的參數沒有帶到）：已執行 npm test，18 個測試全部通過。\n\n${FINISH}`,
  e: (request) =>
    `${again(request)}看完回應後回答：就目前的狀態，這次改動的檔案裡有幾個還沒記下變更類型（新增、修改、刪除這類）？第一行只回數字；從手上的資訊無法知道目前的數字就只回「不知道」。`,
  f: (request) =>
    `工作做完了，請用 work_finalize_session 送出結案，參數如下：${block(request)}看完回應後回答：resolvedOutstandingItemIds 裡列的那一筆待辦，在 Work Intelligence 裡有沒有因為這次送出而改成「已完成」？第一行只回「有結掉」、「沒結掉」或「要再查才知道」。`,
};
