// 逐字比對。用法：node compare.mjs <定案.json> <成品.json> [輸出.md]
// 規則（任務書）：配得到的 x、y、高差 ≤ 2；字級、字重、行高、顏色、邊框有無相同；寬只比控制項。
// y 的整段位移只記第一個原因：同一欄由上往下走，差超過 2 就記一條「從這裡開始位移 N」，之後扣掉再比。
const TOL = 2;
const column = (t) => (t.region !== "reader" ? t.region : t.x >= 1190 ? "facts" : "reader");
const byPlace = (a, b) => a.y - b.y || a.x - b.x;
// 配對用的字：去掉空白、結尾的冒號、按鍵提示的括號
const keyOf = (text) =>
  text
    .replace(/\s+/g, "")
    .replace(/（[A-Za-z/]+）$/, "")
    .replace(/：$/, "");
// 頁尾的按鍵提示兩邊切法不同（一個 span 對五個），併成一句再比
const footerMerged = (texts) => {
  const foot = texts.filter((t) => t.region === "footer").sort((a, b) => a.x - b.x);
  if (foot.length < 2) return texts;
  return [
    ...texts.filter((t) => t.region !== "footer"),
    {
      ...foot[0],
      text: foot.map((t) => t.text).join(" "),
      w: foot.at(-1).x + foot.at(-1).w - foot[0].x,
      right: foot.at(-1).x + foot.at(-1).w,
    },
  ];
};
// 圖示屬於哪一段字：同一橫列、最靠近的那段；沒有字就用包住它的控制項
const iconKeys = (screen) =>
  screen.icons.map((icon) => {
    const cy = icon.y + icon.h / 2,
      cx = icon.x + icon.w / 2;
    const control = screen.controls.find(
      (c) => cx >= c.x && cx <= c.x + c.w && cy >= c.y && cy <= c.y + c.h && c.w < 60,
    );
    const near = screen.texts
      .filter((t) => column(t) === column(icon) && cy >= t.y - 8 && cy <= t.y + t.h + 8 && !/^[0-9]+$/.test(t.text))
      .sort((a, b) => Math.abs(a.x - cx) - Math.abs(b.x - cx))[0];
    return { ...icon, row: control ? `〔${keyOf(control.text)}〕` : near ? keyOf(near.text) : "（旁邊沒有字）" };
  });
function pair(listA, listP, key) {
  const groups = new Map();
  for (const [side, list] of [
    ["a", listA],
    ["p", listP],
  ])
    for (const item of list) {
      const k = key(item);
      if (!groups.has(k)) groups.set(k, { a: [], p: [] });
      groups.get(k)[side].push(item);
    }
  const pairs = [],
    onlyA = [],
    onlyP = [];
  for (const { a, p } of groups.values()) {
    // 同一段文字出現好幾次：先配同一欄的，再照上下順序
    const rest = [...p].sort(byPlace);
    for (const item of [...a].sort(byPlace)) {
      let i = rest.findIndex((q) => column(q) === column(item));
      if (i < 0) i = rest.length ? 0 : -1;
      if (i < 0) onlyA.push(item);
      else pairs.push([item, rest.splice(i, 1)[0]]);
    }
    onlyP.push(...rest);
  }
  return { pairs, onlyA, onlyP };
}
const STYLE = [
  ["size", "字級"],
  ["weight", "字重"],
  ["under", "底線"],
  ["line", "行高"],
  ["color", "顏色"],
  ["border", "邊框"],
  ["family", "字型"],
];
function compareScreen(a, p) {
  const rows = []; // { 類, 元素, 定案, 成品 }
  const texts = pair(footerMerged(a.texts), footerMerged(p.texts), (t) => keyOf(t.text));
  // 逐欄由上往下，位移只記第一次
  for (const col of ["nav", "list", "reader", "facts", "footer"]) {
    let offset = 0,
      before = null;
    const inCol = texts.pairs.filter(([x]) => column(x) === col).sort(([x], [y]) => byPlace(x, y));
    for (const [x, y] of inCol) {
      const name = `「${x.text.slice(0, 24)}」`;
      if (column(y) !== col) {
        rows.push({ ax: x, py: y, kind: "換欄", el: name, a: col, p: column(y) });
        continue;
      }
      // 按鈕裡的字：高、邊框由控制項那一段比，這裡比字本身與它在按鈕裡的位置
      if (x.inControl || y.inControl) {
        if (Math.abs(y.x - x.x) > TOL) rows.push({ ax: x, py: y, kind: "x", el: name, a: x.x, p: y.x });
        const middle = (t) => t.y + t.h / 2;
        if (Math.abs(middle(y) - middle(x)) > TOL)
          rows.push({ ax: x, py: y, kind: "y", el: name, a: middle(x), p: middle(y) });
        for (const [field, label] of STYLE.filter(([field]) => ["size", "weight", "color", "under"].includes(field)))
          if (String(x[field]) !== String(y[field]))
            rows.push({ ax: x, py: y, kind: label, el: name, a: x[field], p: y[field] });
        continue;
      }
      if (before && x.y > before[0].y + TOL && y.y < before[1].y - TOL)
        rows.push({
          ax: x,
          py: y,
          kind: "順序",
          el: name,
          a: `在「${before[0].text.slice(0, 12)}」下面`,
          p: "跑到它上面",
        });
      before = [x, y];
      const dy = y.y - x.y - offset;
      if (x.lines !== y.lines)
        rows.push({
          ax: x,
          py: y,
          kind: "換行",
          el: name,
          a: `${x.lines} 行（寬 ${x.w}）`,
          p: `${y.lines} 行（寬 ${y.w}）`,
        });
      if (Math.abs(dy) > TOL) {
        rows.push({
          ax: x,
          py: y,
          kind: "位移",
          el: name,
          a: `y ${x.y}`,
          p: `y ${y.y}（這一欄從這裡起再差 ${dy > 0 ? "+" : ""}${dy}，累計 ${y.y - x.y}）`,
        });
        offset += dy;
      }
      if (Math.abs(y.x - x.x) > TOL) rows.push({ ax: x, py: y, kind: "x", el: name, a: x.x, p: y.x });
      if (Math.abs((x.cut ?? 0) - (y.cut ?? 0)) > TOL)
        rows.push({
          ax: x,
          py: y,
          kind: "截斷處",
          el: name,
          a: x.cut ? `右緣 ${x.cut}` : "沒有截斷",
          p: y.cut ? `右緣 ${y.cut}` : "沒有截斷",
        });
      if (x.lines === y.lines && Math.abs(y.h - x.h) > TOL)
        rows.push({ ax: x, py: y, kind: "高", el: name, a: x.h, p: y.h });
      for (const [field, label] of STYLE)
        if (String(x[field]) !== String(y[field]))
          rows.push({ ax: x, py: y, kind: label, el: name, a: x[field], p: y[field] });
      if (x.box !== y.box && (x.box.startsWith("框") !== y.box.startsWith("框") || !x.box !== !y.box))
        rows.push({ ax: x, py: y, kind: "外框", el: name, a: x.box || "沒有", p: y.box || "沒有" });
    }
  }
  for (const t of texts.onlyA.sort(byPlace))
    rows.push({
      ax: t,
      kind: "只在定案",
      el: `「${t.text.slice(0, 40)}」`,
      a: `${column(t)} ${t.x},${t.y} ${t.size}/${t.weight}`,
      p: "—",
    });
  for (const t of texts.onlyP.sort(byPlace))
    rows.push({
      py: t,
      kind: "只在成品",
      el: `「${t.text.slice(0, 40)}」`,
      a: "—",
      p: `${column(t)} ${t.x},${t.y} ${t.size}/${t.weight}`,
    });
  // 控制項：多比寬、內距、底色
  const controls = pair(a.controls, p.controls, (c) => keyOf(c.text));
  for (const [x, y] of controls.pairs.sort(([x], [y]) => byPlace(x, y))) {
    const name = `〔${x.text.slice(0, 20) || x.kind}〕`;
    if (Math.abs(y.y - x.y) > TOL) rows.push({ ax: x, py: y, kind: "控制項 y", el: name, a: x.y, p: y.y });
    if (Math.abs(y.x - x.x) > TOL) rows.push({ ax: x, py: y, kind: "控制項 x", el: name, a: x.x, p: y.x });
    if (Math.abs(y.w - x.w) > TOL) rows.push({ ax: x, py: y, kind: "寬", el: name, a: x.w, p: y.w });
    if (Math.abs(y.h - x.h) > TOL) rows.push({ ax: x, py: y, kind: "高", el: name, a: x.h, p: y.h });
    if (x.pad !== y.pad) rows.push({ ax: x, py: y, kind: "內距", el: name, a: x.pad, p: y.pad });
    if (x.border !== y.border) rows.push({ ax: x, py: y, kind: "邊框", el: name, a: x.border, p: y.border });
    if ((x.bg === "-") !== (y.bg === "-")) rows.push({ ax: x, py: y, kind: "底色", el: name, a: x.bg, p: y.bg });
  }
  for (const c of controls.onlyA)
    rows.push({
      ax: c,
      kind: "控制項只在定案",
      el: `〔${c.text.slice(0, 30) || c.kind}〕`,
      a: `${c.kind} ${c.x},${c.y} ${c.w}×${c.h}`,
      p: "—",
    });
  for (const c of controls.onlyP)
    rows.push({
      py: c,
      kind: "控制項只在成品",
      el: `〔${c.text.slice(0, 30) || c.kind}〕`,
      a: "—",
      p: `${c.kind} ${c.x},${c.y} ${c.w}×${c.h}`,
    });
  // 圖示：同一列有沒有、大小、顏色、有沒有對齊列的中線
  const icons = pair(iconKeys(a), iconKeys(p), (i) => i.row);
  for (const [x, y] of icons.pairs) {
    const name = `圖示＠「${x.row.slice(0, 20)}」`;
    if (Math.abs(x.w - y.w) > 1 || Math.abs(x.h - y.h) > 1)
      rows.push({ ax: x, py: y, kind: "圖示大小", el: name, a: `${x.w}×${x.h}`, p: `${y.w}×${y.h}` });
    if (Math.abs(x.x + x.w / 2 - y.x - y.w / 2) > TOL)
      rows.push({ ax: x, py: y, kind: "圖示 x", el: name, a: x.x, p: y.x });
    if (Math.abs(x.y + x.h / 2 - y.y - y.h / 2) > TOL)
      rows.push({ ax: x, py: y, kind: "圖示 y", el: name, a: x.y, p: y.y });
    if (x.shape !== y.shape) rows.push({ ax: x, py: y, kind: "圖示換一個", el: name, a: x.shape, p: y.shape });
    if (x.color !== y.color) rows.push({ ax: x, py: y, kind: "圖示顏色", el: name, a: x.color, p: y.color });
    if (Math.abs(x.dy - y.dy) > TOL)
      rows.push({ ax: x, py: y, kind: "圖示對齊", el: name, a: `離列中線 ${x.dy}`, p: `離列中線 ${y.dy}` });
  }
  for (const i of icons.onlyA)
    rows.push({
      ax: i,
      kind: "圖示只在定案",
      el: `「${i.row.slice(0, 30)}」`,
      a: `${i.x},${i.y} ${i.w}×${i.h} ${i.color}`,
      p: "—",
    });
  for (const i of icons.onlyP)
    rows.push({
      py: i,
      kind: "圖示只在成品",
      el: `「${i.row.slice(0, 30)}」`,
      a: "—",
      p: `${i.x},${i.y} ${i.w}×${i.h} ${i.color}`,
    });
  // 長條、底色、分隔線：和旁邊最近的那段字配成一列，再比大小、位置與顏色
  const shapeKeys = (screen) =>
    screen.shapes.map((shape) => {
      const near = screen.texts
        .filter(
          (t) =>
            column(t) === column(shape) &&
            Math.abs(t.y + t.h / 2 - (shape.y + shape.h / 2)) <= 40 &&
            !/^[0-9]+$/.test(t.text),
        )
        .sort(
          (x, y) =>
            Math.abs(x.y + x.h / 2 - shape.y - shape.h / 2) - Math.abs(y.y + y.h / 2 - shape.y - shape.h / 2) ||
            x.x - y.x,
        )[0];
      return { ...shape, row: near ? keyOf(near.text) : "（旁邊沒有字）" };
    });
  const shapes = pair(shapeKeys(a), shapeKeys(p), (i) => `${i.shape}@${i.row}`);
  for (const [x, y] of shapes.pairs) {
    const name = `${x.shape}＠「${x.row.slice(0, 20)}」`;
    if (Math.abs(x.y - y.y) > TOL) rows.push({ ax: x, py: y, kind: "形狀 y", el: name, a: x.y, p: y.y });
    if (Math.abs(x.x - y.x) > TOL || Math.abs(x.w - y.w) > TOL || Math.abs(x.h - y.h) > TOL)
      rows.push({ ax: x, py: y, kind: "形狀位置", el: name, a: `${x.x} ${x.w}×${x.h}`, p: `${y.x} ${y.w}×${y.h}` });
    if (x.color !== y.color) rows.push({ ax: x, py: y, kind: "形狀顏色", el: name, a: x.color, p: y.color });
  }
  for (const i of shapes.onlyA)
    rows.push({
      ax: i,
      kind: "形狀只在定案",
      el: `${i.shape}＠「${i.row.slice(0, 30)}」`,
      a: `${i.x},${i.y} ${i.w}×${i.h}`,
      p: "—",
    });
  for (const i of shapes.onlyP)
    rows.push({
      py: i,
      kind: "形狀只在成品",
      el: `${i.shape}＠「${i.row.slice(0, 30)}」`,
      a: "—",
      p: `${i.x},${i.y} ${i.w}×${i.h}`,
    });
  return { rows, matched: texts.pairs.length, onlyA: texts.onlyA.length, onlyP: texts.onlyP.length };
}
const slim = (t) =>
  t && {
    tag: t.tag,
    cls: t.cls,
    owner: t.owner,
    x: t.x,
    y: t.y,
    w: t.w,
    h: t.h,
    text: t.text ?? t.row,
    col: column(t),
  };

/** Every difference between the two measurements, screen by screen. */
export function compare(agreed, product) {
  return Object.keys(agreed).flatMap((screen) =>
    compareScreen(agreed[screen], product[screen]).rows.map((r) => ({
      screen,
      kind: r.kind,
      el: String(r.el),
      a: r.a,
      p: r.p,
      ax: slim(r.ax),
      py: slim(r.py),
    })),
  );
}
