// 在頁面裡執行：英文字比中文長，列出放不下的地方。每一條是「在哪裡：哪段字」。
(() => {
  const found = [];
  const seen = (e) => {
    const box = e.getBoundingClientRect();
    return box.width > 2 && box.height > 2 && e.checkVisibility({ visibilityProperty: true }) && !e.closest(".sr-only");
  };
  const say = (where, e) => found.push(`${where}：${e.textContent.replace(/\s+/g, " ").trim().slice(0, 40)}`);
  const textBox = (e) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return range.getBoundingClientRect();
  };
  if (document.documentElement.scrollWidth > innerWidth) found.push("整頁可以橫向捲動");
  // 導覽的字留在自己那一格裡
  for (const e of document.querySelectorAll(".app-sidebar__item"))
    for (const label of e.querySelectorAll("span"))
      if (seen(label) && !label.matches(".app-sidebar__counter, .app-sidebar__counter *")) {
        const text = textBox(label),
          own = e.getBoundingClientRect();
        if (text.left < own.left - 0.5 || text.right > own.right + 0.5) say("導覽超出", label);
      }
  // 標籤欄、分頁、按鈕的字只有一行
  for (const e of document.querySelectorAll(
    "dt, .threads__owed li > button > :first-child, [role=tab], .tabs a, [data-reader-bar] button",
  ))
    if (seen(e) && !e.querySelector("div, p, li, br") && e.children.length === 0) {
      const line = parseFloat(getComputedStyle(e).lineHeight) || parseFloat(getComputedStyle(e).fontSize) * 1.5;
      if (textBox(e).height > line * 1.6) say("標籤折行", e);
    }
  // 少了字就要有刪節號；會捲動的框不算，字還讀得到
  const clipper = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement)
      if (getComputedStyle(a).overflowX !== "visible") return a;
    return null;
  };
  const pen = document.createElement("canvas").getContext("2d");
  for (const e of document.querySelectorAll("body *")) {
    if (!seen(e) || e.closest("svg, option")) continue;
    const c = getComputedStyle(e);
    if (e.tagName === "SELECT") {
      // 下拉的字畫在瀏覽器自己的框裡，量不到位置，所以照同一個字型算；那個框裡 text-overflow 不作用
      const chosen = e.selectedOptions[0]?.textContent.trim() ?? "";
      pen.font = c.font;
      const room = e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight);
      if (pen.measureText(chosen).width > room + 0.5 && c.appearance === "base-select")
        found.push(`少字沒有刪節號：下拉「${e.getAttribute("aria-label")}」的「${chosen}」`);
      continue;
    }
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    const box = clipper(e);
    if (!box || /auto|scroll/.test(getComputedStyle(box).overflowX)) continue;
    if (textBox(e).right <= box.getBoundingClientRect().right + 0.5) continue;
    let ellipsis = false;
    for (let a = e; a; a = a === box ? null : a.parentElement)
      ellipsis ||= getComputedStyle(a).textOverflow === "ellipsis" && getComputedStyle(a).overflowX !== "visible";
    if (!ellipsis) say("少字沒有刪節號", e);
  }
  // 工具列只有一排；報告的章節本來就是直的一欄
  for (const bar of document.querySelectorAll("[data-reader-bar], [role=tablist]:not([aria-orientation=vertical])")) {
    const middles = [...bar.querySelectorAll("a, button")].filter(seen).map((e) => {
      const box = e.getBoundingClientRect();
      return box.top + box.height / 2;
    });
    if (Math.max(...middles) - Math.min(...middles) > 8) found.push(`工具列折行：${bar.getAttribute("aria-label")}`);
  }
  return found;
})();
