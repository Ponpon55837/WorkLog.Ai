// 在頁面裡執行：列出每個有自己文字的元素、每個控制項、每個圖示。兩邊（定案、成品）用同一支。
// 回傳 { texts, controls, icons }；座標是 getBoundingClientRect，已四捨五入到 0.5。
(() => {
  const r5 = (n) => Math.round(n * 2) / 2;
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const vis = (e) => {
    const q = e.getBoundingClientRect();
    return e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && q.width > 0 && q.height > 0;
  };
  // 只給讀屏軟體的字（裁成 1px）不算畫面上的字
  const srOnly = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a),
        q = a.getBoundingClientRect();
      if (
        (c.clip !== "auto" && c.position === "absolute") ||
        (c.clipPath !== "none" && q.width <= 2) ||
        (q.width <= 1 && q.height <= 1 && c.overflow !== "visible")
      )
        return true;
    }
    return false;
  };
  const NAV_RIGHT = 72; // 左側導覽不比（導覽徽章已裁定不算差異）
  // 顏色四捨五入到小數兩位：0.0192 與 0.019 這種看不出來的差不列
  const colour = (c) =>
    c.replace(/-?\d*\.\d+/g, (n) => String(Math.round(parseFloat(n) * 100) / 100)).replace(/\s+/g, " ");
  const hasBorder = (c) =>
    ["Top", "Right", "Bottom", "Left"].some(
      (s) =>
        parseFloat(c[`border${s}Width`]) > 0 &&
        c[`border${s}Style`] !== "none" &&
        !/rgba\(.*,\s*0\)$|transparent/.test(c[`border${s}Color`]),
    );
  const ownBg = (c) => (/rgba\(.*,\s*0\)$|transparent/.test(c.backgroundColor) ? "-" : colour(c.backgroundColor));
  const region = (q) => (q.y >= innerHeight - 34 ? "footer" : q.x < 464 ? "list" : "reader");
  // 這個元素所在的「框」：最近一個有邊框或底色、而且不是整欄的祖先
  const boxOf = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a),
        q = a.getBoundingClientRect();
      if (q.width > 700 && q.height > 600) break;
      if (
        (hasBorder(c) && parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderLeftWidth) > 0) ||
        (a !== e &&
          ownBg(c) !== "-" &&
          q.height < 400 &&
          !a.matches("button,a,li,[role=tab],[role=radio],[aria-current],.is-selected,[aria-selected=true]") &&
          !a.querySelector(":scope > button[aria-current], :scope > a[aria-current]"))
      )
        return { border: hasBorder(c), bg: ownBg(c), w: r5(q.width), h: r5(q.height) };
    }
    return null;
  };
  const style = (e) => {
    const c = getComputedStyle(e),
      q = e.getBoundingClientRect();
    return {
      // 最近一個有 class 的祖先：用來回頭找樣式寫在哪個檔案
      owner: (() => {
        for (let a = e; a && a !== document.body; a = a.parentElement) {
          const k = String(a.className?.baseVal ?? a.className)
            .split(/\s+/)
            .find((n) => n && !n.startsWith("is-"));
          if (k) return k;
        }
        return "";
      })(),
      tag: e.tagName.toLowerCase(),
      cls: String(e.className?.baseVal ?? e.className).slice(0, 60),
      x: r5(q.x),
      y: r5(q.y),
      w: r5(q.width),
      h: r5(q.height),
      size: parseFloat(c.fontSize),
      weight: Number(c.fontWeight),
      line: c.lineHeight === "normal" ? "normal" : r5(parseFloat(c.lineHeight)),
      color: colour(c.color),
      align: c.textAlign,
      family: c.fontFamily.replace(/"/g, ""),
      pad: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map((v) => r5(parseFloat(v))).join(" "),
      border: hasBorder(c),
      bg: ownBg(c),
      region: region(q),
    };
  };
  const texts = [],
    controls = [],
    icons = [];
  const CONTROL = "button, select, input, a.ui-button, [role=tab], [role=radio], summary";
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("svg") && e.tagName.toLowerCase() !== "svg") continue;
    if (!vis(e)) continue;
    const q = e.getBoundingClientRect();
    if (q.right <= NAV_RIGHT || q.bottom <= 0 || srOnly(e)) continue;
    if (e.tagName.toLowerCase() === "svg") {
      const c = getComputedStyle(e);
      let host = e.parentElement;
      while (host && !norm(host.textContent) && !host.getAttribute("aria-label") && !host.title)
        host = host.parentElement;
      const label = host ? norm(host.textContent).slice(0, 40) || host.getAttribute("aria-label") || host.title : "";
      const hq = host?.getBoundingClientRect();
      icons.push({
        row: label,
        x: r5(q.x),
        y: r5(q.y),
        w: r5(q.width),
        h: r5(q.height),
        color: colour(c.color),
        fill: colour(c.fill),
        dy: hq ? r5(q.y + q.height / 2 - (hq.y + hq.height / 2)) : 0,
        region: region(q),
      });
      continue;
    }
    const own = norm(
      [...e.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join(" "),
    );
    const isControl = e.matches(CONTROL);
    if (isControl) {
      const s = style(e);
      const label =
        norm(
          e.tagName === "SELECT"
            ? (e.selectedOptions[0]?.textContent ?? "")
            : e.tagName === "INPUT"
              ? e.getAttribute("aria-label") || e.placeholder || e.type
              : e.textContent,
        ) ||
        e.getAttribute("aria-label") ||
        e.title ||
        "";
      controls.push({ ...s, text: label, kind: e.getAttribute("role") || s.tag, disabled: e.disabled === true });
    }
    if (!own || e.tagName === "OPTION" || e.tagName === "SCRIPT" || e.tagName === "STYLE") continue;
    const s = style(e);
    // 文字本身占幾行（字型不同造成的換行要另外標）
    const range = document.createRange();
    range.selectNodeContents(e);
    const tops = new Set([...range.getClientRects()].filter((b) => b.width > 0).map((b) => Math.round(b.top)));
    const box = boxOf(e);
    texts.push({
      ...s,
      text: own,
      lines: tops.size,
      box: box ? `${box.border ? "框" : "底"} ${box.bg} ${box.w}×${box.h}` : "",
      inControl: !!e.closest(CONTROL),
    });
  }
  // 沒有文字的東西：長條、底色塊與單邊的分隔線
  const shapes = [];
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("svg") || !vis(e) || srOnly(e)) continue;
    const q = e.getBoundingClientRect();
    if (q.right <= NAV_RIGHT || q.bottom <= 0 || q.y >= innerHeight) continue;
    const c = getComputedStyle(e);
    const at = {
      x: r5(q.x),
      y: r5(q.y),
      w: r5(q.width),
      h: r5(q.height),
      region: region(q),
      owner: style(e).owner,
      tag: e.tagName.toLowerCase(),
    };
    const sides = ["Top", "Right", "Bottom", "Left"].filter(
      (s) =>
        parseFloat(c[`border${s}Width`]) > 0 &&
        c[`border${s}Style`] !== "none" &&
        !/rgba\(.*,\s*0\)$|transparent/.test(c[`border${s}Color`]),
    );
    if (!norm(e.textContent) && ownBg(c) !== "-" && !e.matches(CONTROL))
      shapes.push({ ...at, shape: "底色", color: ownBg(c) });
    if (sides.length && sides.length < 4)
      for (const s of sides)
        shapes.push({
          ...at,
          shape: `線${s}`,
          color: colour(c[`border${s}Color`]),
          x: s === "Right" ? r5(q.right) : at.x,
          y: s === "Bottom" ? r5(q.bottom) : at.y,
          w: s === "Left" || s === "Right" ? 1 : at.w,
          h: s === "Top" || s === "Bottom" ? 1 : at.h,
        });
  }
  return { texts, controls, icons, shapes, viewport: [innerWidth, innerHeight] };
})();
