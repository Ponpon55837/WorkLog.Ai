// 在頁面裡執行：列出每個有自己文字的元素、每個控制項、每個圖示。兩邊（定案、成品）用同一支。
// 回傳 { texts, controls, icons }；座標是 getBoundingClientRect，已四捨五入到 0.5。
(() => {
  const r5 = (n) => Math.round(n * 2) / 2;
  const norm = (s) => s.replace(/\s+/g, " ").trim();
  const vis = (e) => {
    const q = e.getBoundingClientRect();
    if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || q.height <= 0) return false;
    // 沒有寬度的框，字溢出來一樣看得到
    return (
      q.width > 0 ||
      (getComputedStyle(e).overflow === "visible" &&
        [...e.childNodes].some((n) => n.nodeType === 3 && norm(n.textContent)))
    );
  };
  // 只給讀屏軟體的字（裁成 1px）不算畫面上的字
  const srOnly = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a),
        q = a.getBoundingClientRect();
      if (
        (c.clip !== "auto" && c.position === "absolute") ||
        c.clipPath === "inset(50%)" ||
        (c.clipPath !== "none" && q.width <= 2) ||
        (q.width <= 1 && q.height <= 1 && c.overflow !== "visible")
      )
        return true;
    }
    return false;
  };
  const NAV_RIGHT = 72;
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
  // 會捲動的那一欄；頁尾不在任何一欄裡，超過畫面下緣的內文還是內文
  const scrollerOf = (e) => {
    for (let a = e.parentElement; a && a !== document.body; a = a.parentElement)
      if (/auto|scroll/.test(getComputedStyle(a).overflowY)) return a;
    return null;
  };
  const region = (q, e) =>
    q.y >= innerHeight - 34 && !scrollerOf(e) ? "footer" : q.right <= NAV_RIGHT ? "nav" : q.x < 464 ? "list" : "reader";
  // 清單只比看得到的列：成品只畫看得到的，定案全部畫。閱讀區整篇都比。
  const hidden = (q, e) => {
    if (q.bottom <= 0) return true;
    const column = scrollerOf(e)?.getBoundingClientRect();
    return Boolean(column) && column.x < 464 && (q.y >= column.bottom - 1 || q.bottom <= column.top + 1);
  };
  // 和背後同色的底看不出來，不是框
  const seenBg = (a) => {
    const own = ownBg(getComputedStyle(a));
    if (own === "-") return false;
    for (let b = a.parentElement; b; b = b.parentElement) {
      const behind = ownBg(getComputedStyle(b));
      if (behind !== "-") return behind !== own;
    }
    return true;
  };
  // 這個元素所在的「框」：最近一個有邊框或底色、而且不是整欄的祖先
  const boxOf = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a),
        q = a.getBoundingClientRect();
      if (q.width > 700 && q.height > 600) break;
      if (
        (hasBorder(c) && parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderLeftWidth) > 0) ||
        (a !== e &&
          seenBg(a) &&
          q.height < 400 &&
          !a.matches("button,a,li,[role=tab],[role=radio],[aria-current],.is-selected,[aria-selected=true]") &&
          !a.querySelector(":scope > button[aria-current], :scope > a[aria-current]"))
      )
        return { border: hasBorder(c), bg: ownBg(c), w: r5(q.width), h: r5(q.height) };
    }
    return null;
  };
  // 底線畫在祖先上也看得到，只有排在行內的方塊會擋住外面的
  const underline = (e) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a);
      if (c.textDecorationLine.includes("underline"))
        return `${colour(c.textDecorationColor)} ${r5(parseFloat(c.textUnderlineOffset) || 0)}`;
      if (/^inline-./.test(c.display)) break;
    }
    return "-";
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
      under: underline(e),
      align: c.textAlign,
      family: c.fontFamily.replace(/"/g, ""),
      pad: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map((v) => r5(parseFloat(v))).join(" "),
      border: hasBorder(c),
      bg: ownBg(c),
      region: region(q, e),
    };
  };
  // 字太長被裁掉時，畫面上看得到的右緣；沒被裁就是 0
  const cutAt = (e, right) => {
    for (let a = e; a && a !== document.body; a = a.parentElement) {
      const edge = a.getBoundingClientRect().right;
      if (getComputedStyle(a).overflowX !== "visible") return right > edge + 1 ? r5(edge) : 0;
    }
    return 0;
  };
  const texts = [],
    controls = [],
    icons = [];
  const CONTROL =
    "button, select, input, a.ui-button, .tabs a, [role=tab], [role=radio], summary, nav a, a.link, a.btn, .cite a, a.week-total, .list-entry, a[target=_blank]";
  // 圖示長什麼樣：把每條路徑的座標合成一個短數字，換一個圖示就會不同
  const shapeOf = (svg) => {
    const text = [...svg.querySelectorAll("path, polyline, line, circle, rect")]
      .filter((e) => (e.getAttribute("d") ?? "x") && e.getAttribute("fill") !== "none")
      .map((e) => [e.tagName, ...["d", "points", "cx", "cy", "r"].map((n) => e.getAttribute(n) ?? "")].join())
      .join(";");
    let hash = 0;
    for (const letter of text) hash = (hash * 31 + letter.codePointAt(0)) | 0;
    return (hash >>> 0).toString(36);
  };
  // 畫面上看得到的字；只給讀屏軟體的、不給讀屏軟體的提示鍵都不算控制項的名字
  const shown = (e) => {
    let text = "";
    for (const n of e.childNodes) {
      if (n.nodeType === 3) text += n.textContent;
      else if (n.nodeType === 1 && n.getAttribute("aria-hidden") !== "true" && !n.closest("svg") && !srOnly(n))
        text += ` ${shown(n)}`;
    }
    return norm(text);
  };
  // 看不出來的分段（同字級、同粗細、同顏色的行內元素）併回外層那段字，兩邊標記的切法不同就不影響
  const foldable = (e) => {
    if (!e.parentElement || e.matches("a, button, svg, input, select, br") || e.closest("svg")) return false;
    const c = getComputedStyle(e),
      p = getComputedStyle(e.parentElement);
    return (
      c.display === "inline" &&
      ["fontSize", "fontWeight", "fontFamily", "color"].every((k) => c[k] === p[k]) &&
      ownBg(c) === "-" &&
      !hasBorder(c) &&
      c.paddingLeft === "0px" &&
      c.marginLeft === "0px"
    );
  };
  const ownNodes = (e) =>
    [...e.childNodes].flatMap((n) =>
      n.nodeType === 3 ? [n] : n.nodeType === 1 && foldable(n) && !srOnly(n) ? ownNodes(n) : [],
    );
  // 清單的一列：整列都點得到。定案是整列一個連結；成品是標題的 ::after 鋪滿整列
  const rowOf = (e) => {
    if (!e.matches("a, button") || !e.closest("aside, .workbench__list")) return null;
    const after = getComputedStyle(e, "::after");
    if (after.content !== "none" && after.position === "absolute" && e.offsetParent) return e.offsetParent;
    const q = e.getBoundingClientRect();
    return q.height >= 56 && q.width > 300 ? e : null;
  };
  // 閱讀區裡同一種寫法：標題的 ::after 鋪滿整塊，點得到的就是整塊，名字也是整塊的字
  const coverOf = (e) => {
    const after = getComputedStyle(e, "::after");
    const covers = after.content !== "none" && after.position === "absolute" && after.inset === "0px";
    return covers && getComputedStyle(e).position === "static" ? (e.offsetParent ?? e) : e;
  };
  for (const e of document.querySelectorAll("body *")) {
    if (e.closest("svg") && e.tagName.toLowerCase() !== "svg") continue;
    // 下拉框裡顯示的字就是選中的那一項，已經記在下拉這個控制項上
    if (e.tagName !== "SELECT" && e.closest("select")) continue;
    if (!vis(e)) continue;
    const q = e.getBoundingClientRect();
    if (hidden(q, e) || srOnly(e)) continue;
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
        shape: shapeOf(e),
        dy: hq ? r5(q.y + q.height / 2 - (hq.y + hq.height / 2)) : 0,
        region: region(q, e),
      });
      continue;
    }
    const own = foldable(e)
      ? ""
      : norm(
          ownNodes(e)
            .map((n) => n.textContent)
            .join(" "),
        );
    const row = rowOf(e);
    if (row) {
      const name = [...row.querySelectorAll("*")].find(
        (n) => !srOnly(n) && [...n.childNodes].some((t) => t.nodeType === 3 && norm(t.textContent)),
      );
      controls.push({ ...style(row), text: `整列 ${norm(name?.textContent ?? "")}`, kind: "row", disabled: false });
    } else if (e.matches(CONTROL)) {
      const cover = coverOf(e);
      const s = style(cover);
      const label =
        norm(
          e.tagName === "SELECT"
            ? (e.selectedOptions[0]?.textContent ?? "")
            : e.tagName === "INPUT"
              ? e.getAttribute("aria-label") || e.placeholder || e.type
              : shown(cover),
        ) || [...e.querySelectorAll("svg")].map((svg) => `圖示 ${shapeOf(svg)}`).join(" ");
      controls.push({
        ...s,
        text: label,
        kind: e.getAttribute("role") || e.tagName.toLowerCase(),
        disabled: e.disabled === true,
      });
    }
    if (e.tagName === "INPUT" && e.placeholder && !e.value) {
      const s = style(e),
        [top, right, bottom, left] = s.pad.split(" ").map(Number);
      const hint = getComputedStyle(e, "::placeholder");
      texts.push({
        ...s,
        text: norm(e.placeholder),
        x: s.x + left,
        y: r5(q.y + top + (q.height - top - bottom - s.line) / 2),
        w: s.w - left - right,
        h: s.line,
        color: colour(hint.color),
        lines: 1,
        box: "",
        inControl: true,
      });
    }
    if (!own || e.tagName === "OPTION" || e.tagName === "SCRIPT" || e.tagName === "STYLE") continue;
    const s = style(e);
    // 量字本身而不是包住它的框：內距寫在哪一層、對齊用哪種排法，看到的位置都一樣
    const rects = [],
      tops = new Set();
    for (const n of ownNodes(e)) {
      if (!norm(n.textContent)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const b of range.getClientRects())
        if (b.width > 0) {
          rects.push(b);
          tops.add(Math.round(b.top));
        }
    }
    if (rects.length) {
      const middle = (b) => b.top + b.height / 2,
        half = (s.line === "normal" ? rects[0].height : s.line) / 2,
        top = Math.min(...rects.map(middle)),
        bottom = Math.max(...rects.map(middle)),
        left = Math.min(...rects.map((b) => b.left));
      s.cut = cutAt(e, Math.max(...rects.map((b) => b.right)));
      s.x = r5(left);
      s.y = r5(top - half);
      s.w = r5(Math.max(...rects.map((b) => b.right)) - left);
      s.h = r5(bottom - top + half * 2);
    }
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
    if (hidden(q, e)) continue;
    const c = getComputedStyle(e);
    const at = {
      x: r5(q.x),
      y: r5(q.y),
      w: r5(q.width),
      h: r5(q.height),
      region: region(q, e),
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
