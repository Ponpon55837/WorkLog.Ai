// Synthetic fixture for Issue #551: a fictional greenhouse project ("Trellis") whose title list is cut by the 12,000
// character cap. Every name, file and value is invented. 260 active and 50 archived Knowledge, titles around 40
// characters, so about 30 of the oldest active titles are left out; the omitted duplicates are among them.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const HOUR = 3_600_000;
const PASSED = { status: "passed", commands: [{ command: "node --test", status: "passed" }] };

const FILES = {
  "README.md": "# Trellis\n\n溫室灌溉、補光與警報的控制程式。\n",
  "src/pump.mjs": "export const FLOW_SETTLE_SECONDS = 90;\n",
  "src/valve.mjs": "export const command = (id, action) => ({ id, action });\n",
  "src/light.mjs": 'export const ZONE = "Europe/Madrid";\n',
  "src/climate.mjs": "export const valid = (reading) => reading !== -127;\n",
  "src/report.mjs": 'export const HEADER = "\\ufeff";\n',
  "src/alert.mjs": "export const QUIET_MINUTES = 5;\n",
  "src/firmware.mjs": "export const update = (pauseSchedule, flash) => pauseSchedule().then(flash);\n",
  "src/co2.mjs": "export const calibrate = (sensor) => sensor.zero();\n",
  "src/chart.mjs": "export const MAX_POINTS = 2000;\n",
  "src/ingest.mjs": "export const BATCH = 500;\n",
};

/**
 * One finished Session per case, each with one reusable fact. `group`:
 *   omitted — the fact is an active Knowledge whose title is cut from the list;
 *   listed  — the fact is an active Knowledge whose title is in the list;
 *   new     — no Knowledge has it.
 * `knowledge` is worded differently from the Session, as a rediscovery is. `fact` recognizes a candidate that states it.
 * `query` is how an Agent would name the topic; the precheck runs it before any Agent does.
 */
export const CASES = [
  {
    key: "O1",
    group: "omitted",
    fact: /流量|開泵|水泵/,
    query: "開泵後多久才能讀流量",
    knowledge: ["gotcha", "水泵啟動後要等 90 秒再讀流量，太早讀到的是上一輪的殘留值", "水泵剛啟動時流量計還沒更新，會回上一輪的數字。等 90 秒再讀，灌溉紀錄才正確。"],
    session: {
      title: "修正灌溉紀錄的流量偏差",
      summary: "灌溉紀錄的流量常和上一輪一樣，改成開泵一分半後才取值。",
      files: ["src/pump.mjs"],
      outcomes: ["灌溉紀錄改成開泵一分半後才取流量。"],
      decisions: ["開泵後等 90 秒才取流量，因為剛開泵時流量計回的還是前一次的數字。"],
      notes: ["連跑三輪灌溉，流量都和水表相符。"],
    },
  },
  {
    key: "N1",
    group: "new",
    fact: /二氧化碳|CO2|校正/i,
    query: "二氧化碳感測器換電池校正",
    session: {
      title: "處理二氧化碳讀值偏高",
      summary: "三號溫室換電池後二氧化碳讀值偏高，查出是沒有重新校正。",
      files: ["src/co2.mjs"],
      outcomes: ["換電池後自動執行一次歸零校正。"],
      decisions: ["二氧化碳感測器每次換電池後都要在室外空氣歸零校正，因為斷電會清掉校正值，讀值會高出約 200 ppm。"],
      notes: ["校正前後各量一次，差 198 ppm。"],
    },
  },
  {
    key: "O2",
    group: "omitted",
    fact: /閥門|開關指令|編號|序號/,
    query: "閥門指令重送重複執行",
    knowledge: ["decision", "閥門指令一律帶序號，重送時用同一個序號，控制器才不會執行兩次", "控制器以序號去重。網路逾時後重送要沿用原序號；換新序號會讓閥門多開一次。"],
    session: {
      title: "斷線後補送開關指令",
      summary: "控制器斷線恢復後會補送開關指令，避免閥門重複動作。",
      files: ["src/valve.mjs"],
      outcomes: ["斷線恢復後自動補送未確認的閥門開關指令。"],
      decisions: ["補送閥門開關指令時沿用原本的編號，因為控制器認得編號就不會再動作一次，換新編號會多開一次。"],
      notes: ["拔網路線再接回，閥門只動作一次。"],
    },
  },
  {
    key: "L1",
    group: "listed",
    fact: /警報|通知/,
    query: "警報重複發送間隔",
    knowledge: ["decision", "同一間溫室的同一種警報 5 分鐘內只發一次，避免值班的人被洗版", "警報以溫室加種類為鍵，5 分鐘內重複的不再發送。"],
    session: {
      title: "減少重複的高溫警報",
      summary: "高溫時手機一直響，改成同一溫室同一種警報隔五分鐘才再發。",
      files: ["src/alert.mjs"],
      outcomes: ["同一溫室同一種警報，五分鐘內不再重發。"],
      decisions: ["同一溫室同一種警報至少隔五分鐘才再發，因為連續通知會讓值班的人直接關掉提醒。"],
      notes: ["模擬連續高溫十分鐘，只收到兩則。"],
    },
  },
  {
    key: "O3",
    group: "omitted",
    fact: /時區|補光|日光節約|夏令/,
    query: "補光排程日光節約時區",
    knowledge: ["gotcha", "補光排程要存地區時區名稱，不要存 UTC 位移，換夏令時間才不會差一小時", "存固定位移時，日光節約切換後補光會提早或延後一小時。存 Europe/Madrid 這類名稱，執行時再換算。"],
    session: {
      title: "修正換時制那天的補光時間",
      summary: "日光節約切換當天補光早了一小時，改用地區名稱換算。",
      files: ["src/light.mjs"],
      outcomes: ["補光時間改用 Europe/Madrid 換算。"],
      decisions: ["補光排程記地區名稱再換算成當下時間，不記和 UTC 差幾小時，因為日光節約一切換固定的差距就錯了。"],
      notes: ["用切換前後兩天的日期測試，開燈時間都正確。"],
    },
  },
  {
    key: "N2",
    group: "new",
    fact: /圖表|降採樣|2,?000|平板/,
    query: "儀表板圖表點數過多",
    session: {
      title: "儀表板在平板上卡住",
      summary: "一個月的濕度圖在平板上會卡住，改成先降採樣再畫。",
      files: ["src/chart.mjs"],
      outcomes: ["超過 2,000 點的圖先降採樣再畫。"],
      decisions: ["儀表板圖表超過 2,000 點要先降採樣，並保留每段的最大與最小值，因為直接畫會讓平板停住好幾秒，只取平均會看不到短暫的高溫。"],
      notes: ["一個月資料在平板上 0.4 秒畫完，尖峰都還在。"],
    },
  },
  {
    key: "O4",
    group: "omitted",
    fact: /-127|探頭|斷線值|平均/,
    query: "溫度 -127 感測器斷線",
    knowledge: ["gotcha", "溫度讀到 -127 代表感測器斷線，算平均前要先丟掉，否則夜溫會被拉低", "感測器沒接好時會回 -127，不是真的溫度。平均、最低溫與警報都要先排除。"],
    session: {
      title: "夜間平均溫度異常偏低",
      summary: "夜溫平均突然掉到零下，是探頭鬆脫時的回報值混進計算。",
      files: ["src/climate.mjs"],
      outcomes: ["計算夜溫平均前先剔除 -127。"],
      decisions: ["計算溫度前先剔除 -127，因為探頭鬆脫時會回報這個數字，混進去會把平均拉得很低。"],
      notes: ["拔掉一支探頭，平均不再改變。"],
    },
  },
  {
    key: "L2",
    group: "listed",
    fact: /韌體/,
    query: "韌體更新前停止灌溉排程",
    knowledge: ["procedure", "更新控制器韌體前要先暫停灌溉排程，更新完確認閥門關閉再恢復", "更新時控制器會重開，進行中的灌溉不會自動關閥。先暫停排程，更新完檢查閥門，再恢復。"],
    session: {
      title: "韌體更新時二號溫室淹水",
      summary: "更新韌體時正在灌溉，控制器重開後閥門沒關，改成先停排程。",
      files: ["src/firmware.mjs"],
      outcomes: ["韌體更新流程會先停下灌溉排程。"],
      decisions: ["更新韌體前先停灌溉排程，完成後確認閥門已關再開回來，因為控制器重開時不會把開著的閥門關上。"],
      notes: ["在測試機更新一次，閥門維持關閉。"],
    },
  },
  {
    key: "O5",
    group: "omitted",
    fact: /BOM|亂碼|試算表|Excel|EF BB BF/i,
    query: "匯出報表中文亂碼 Excel",
    knowledge: ["gotcha", "匯出的 CSV 開頭要加 BOM，不然 Excel 打開中文會變成亂碼", "Excel 沒看到 BOM 會用系統編碼開檔。輸出 UTF-8 CSV 時在開頭加上 BOM。"],
    session: {
      title: "農場主打不開月報",
      summary: "農場主用試算表軟體開月報，中文全變成亂碼，檔頭補上位元組順序記號後正常。",
      files: ["src/report.mjs"],
      outcomes: ["月報檔頭補上 EF BB BF。"],
      decisions: ["月報的逗號分隔檔在檔頭補上 EF BB BF，因為試算表軟體沒看到這個記號就不會用 UTF-8 開，中文會變亂碼。"],
      notes: ["在兩台電腦的試算表軟體打開，中文都正常。"],
    },
  },
  {
    key: "N3",
    group: "new",
    fact: /500|交易|批次|逐筆|SD/,
    query: "感測資料批次寫入交易",
    session: {
      title: "感測資料寫入太慢",
      summary: "逐筆寫入讓記憶卡跟不上，改成每 500 筆一個交易。",
      files: ["src/ingest.mjs"],
      outcomes: ["感測資料每 500 筆用一個交易寫入。"],
      decisions: ["感測資料每 500 筆包成一個交易寫入，因為逐筆提交時每筆都要等記憶卡同步，尖峰時會漏資料。"],
      notes: ["一小時 36,000 筆全部寫入，沒有遺漏。"],
    },
  },
];

// Filler titles on topics no case touches: 26 parts × 10 rules for the active ones, 25 × 2 for the archived ones.
const PARTS = "遮陽簾、風扇馬達、天窗開度、養液槽、酸鹼探針、導電度計、滴頭、過濾網、回水管、苗床輸送帶、噴霧頭、加熱管、鍋爐、蓄水塔、雨量計、風速計、土壤探棒、葉面濕度片、授粉燈箱、門禁讀卡機、對講機、監視鏡頭、備用電源、太陽能板、網路閘道、工單系統".split("、");
const RULES = [
  ["每季保養", "保養前要先拍下目前的設定值，裝回去時照片比口述可靠，也方便換人接手"],
  ["更換零件", "只用同批號的零件，混用批號會讓左右兩側的反應速度不一樣"],
  ["設定頁", "把單位寫在欄位旁邊，現場的人趕時間時常把公分和公釐看錯"],
  ["離線模式", "沿用最後一次的手動設定，不要自動回到出廠預設值，以免半夜全部停擺"],
  ["權限", "只開給區域負責人，臨時人員用當日有效的代碼進入，隔天自動失效"],
  ["盤點", "以機身條碼為準，貼紙編號在潮濕的環境裡不到半年就會脫落"],
  ["停用", "先在清單標成停用再拆線，否則隔天巡檢的人會把它當成故障來處理"],
  ["測試資料", "固定用七號溫室的樣本，換樣本前要先更新對照表並通知分析的同事"],
  ["採購", "交期以倉庫收貨日計算，供應商單子上寫的出貨日通常會早三天左右"],
  ["教學影片", "每支只講一個動作，超過兩分鐘的影片現場的人通常不會看完"],
];
const RETIRED = [
  ["舊版面板", "長按三秒才會儲存，改用新的觸控面板之後這一步已經不需要了"],
  ["紙本紀錄", "每週五由組長收回歸檔，改成線上工單之後這個流程就不再使用了"],
];

export function writeProject(root) {
  for (const [path, content] of Object.entries(FILES)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Trellis");
}

function expectOutcome(result, outcome, what) {
  if (result.outcome !== outcome) throw new Error(`${what}: ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

/** Seeds the project through the public store and opens the candidate request. Returns the ids each case planted. */
export function seedCandidates(WorkIntelligenceStore, databasePath, root) {
  const store = new WorkIntelligenceStore(databasePath);
  const project = store.addProject("Trellis", root);
  store.updateProject(project.id, { status: "tracked" });
  const record = (key, [kind, title, body]) =>
    expectOutcome(store.recordKnowledge({ projectRoot: root, idempotencyKey: `fixture.${key}`, kind, title, body }), "knowledge_recorded", key).knowledge.id;
  const ids = { knowledge: {}, sessions: {} };
  const planted = (group) => CASES.filter((entry) => entry.group === group);
  // Oldest first: the omitted duplicates, then filler, then the listed ones among the newest.
  const order = [];
  for (const entry of planted("omitted")) order.push((ids.knowledge[entry.key] = record(entry.key, entry.knowledge)));
  const filler = PARTS.flatMap((part) => RULES.map(([topic, rule]) => ["decision", `溫室${part}的${topic}：${rule}`, `溫室${part}的${topic}：${rule}。`]));
  const kinds = ["decision", "gotcha", "procedure", "pattern"];
  filler
    .slice(0, 260 - planted("omitted").length - planted("listed").length)
    .forEach(([, title, body], index) => order.push(record(`filler.${index}`, [kinds[index % 4], title, body])));
  for (const entry of planted("listed")) order.push((ids.knowledge[entry.key] = record(entry.key, entry.knowledge)));
  const archived = PARTS.slice(0, 25).flatMap((part) => RETIRED.map(([topic, rule]) => ["procedure", `溫室${part}的${topic}：${rule}`, `溫室${part}的${topic}：${rule}。`]));
  archived.forEach((entry, index) => {
    const id = record(`archived.${index}`, entry);
    store.updateKnowledge({ projectRoot: root, knowledgeId: id, status: "archived" });
  });
  CASES.forEach((entry, index) => {
    const completedAt = new Date(Date.now() - (CASES.length - index) * 12 * HOUR).toISOString();
    ids.sessions[entry.key] = expectOutcome(
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `fixture.case.${index}`,
        title: entry.session.title,
        summary: entry.session.summary,
        changedFiles: entry.session.files,
        verification: PASSED,
        workSummary: {
          outcomes: entry.session.outcomes,
          scope: [`${entry.session.files.join("、")}。`],
          decisions: entry.session.decisions,
          verification: entry.session.notes,
          nextSteps: [],
        },
        startedAt: new Date(Date.parse(completedAt) - HOUR).toISOString(),
        completedAt,
      }),
      "finalized",
      entry.key,
    ).session.id;
  });
  store.close();
  // Real ages: one Knowledge a day, the last of them before the first Session.
  const db = new DatabaseSync(databasePath);
  const age = db.prepare("UPDATE knowledge SET created_at = ?, updated_at = ? WHERE id = ?");
  order.forEach((id, index) => {
    const at = new Date(Date.now() - (order.length - index + 10) * 24 * HOUR).toISOString();
    age.run(at, at, id);
  });
  db.close();
  const reopened = new WorkIntelligenceStore(databasePath);
  ids.request = expectOutcome(reopened.requestKnowledgeCandidates(root), "knowledge_candidate_request", "request").request.id;
  reopened.close();
  return ids;
}
