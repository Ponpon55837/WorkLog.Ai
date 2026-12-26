// 故意改壞成品五處（只在瀏覽器裡改，不動產品檔）。參數是畫面名稱；只改 home。
(screen) => {
  if (screen !== "home") return;
  const find = (text) => [...document.querySelectorAll("body *")].find((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim() === text));
  find("這個決策來自哪次工作").style.color = "rgb(255, 0, 0)"; // 1 顏色
  find("Agent 自己決定的，還沒有人確認。").style.lineHeight = "40px"; // 2 行高
  find("還沒驗的").remove(); // 3 少一行字
  const facts = [...document.querySelectorAll("[data-testid=attention-facts]")].find((e) => e.checkVisibility()); // 4 順序對調：右側資料欄「專案」「提出」
  facts.append(facts.firstElementChild);
  find("確認").closest("button").style.padding = "0 30px"; // 5 按鈕內距
}
