// One mistake at a time, put into the built page: each kind the comparison has to see. `css` is added as a style,
// `run` changes the page and returns how to put it back.
export const MUTANTS = [
  { name: "顏色", screen: "log", css: ".reader-section h3 { color: var(--fg-muted) !important; }" },
  { name: "字級", screen: "know", css: ".reader-lead { font-size: 15px !important; }" },
  { name: "行高", screen: "pages", css: ".page-reader p { line-height: 1.6 !important; }" },
  { name: "字重", screen: "home", css: ".today-row strong, .attention-detail h3 { font-weight: 700 !important; }" },
  {
    name: "少一行",
    screen: "log",
    run: () => {
      const line = document.querySelector(".ui-side-panel .reader-points li");
      const list = line.parentElement;
      line.remove();
      return () => list.prepend(line);
    },
  },
  {
    name: "多一行",
    screen: "pending",
    run: () => {
      const line = document.querySelector(".workbench__reader .reader-lead");
      const copy = line.cloneNode(true);
      line.after(copy);
      return () => copy.remove();
    },
  },
  {
    name: "順序對調",
    screen: "manage",
    run: () => {
      const [first, second] = document.querySelectorAll(".manage-list__rows:first-of-type > li");
      second.after(first);
      return () => second.before(first);
    },
  },
  { name: "內距", screen: "log", css: ".session-facts { padding-inline: 4px !important; }" },
  { name: "段落間距", screen: "know", css: ".reader-section { margin-top: 28px !important; }" },
  { name: "多一條分隔線", screen: "pages", css: ".page-reader section { border-top: 1px solid var(--border); }" },
  {
    name: "長條顏色",
    screen: "report",
    css: ".verification-breakdown__split i { background: var(--danger) !important; }",
  },
  {
    name: "長條長度",
    screen: "report",
    run: () => {
      const bar = [...document.querySelectorAll(".report-breakdown__line i")].at(-1);
      const width = bar.style.width;
      bar.style.width = "50%";
      return () => (bar.style.width = width);
    },
  },
  {
    name: "圖示大小",
    screen: "graph",
    css: ".workbench__list svg { width: 22px !important; height: 22px !important; }",
  },
  {
    name: "圖示換一個",
    screen: "home",
    run: () => {
      const [first, ...rest] = document.querySelectorAll(".workbench__list svg");
      const other = rest.find((icon) => icon.innerHTML !== first.innerHTML);
      const kept = first.innerHTML;
      first.innerHTML = other.innerHTML;
      return () => (first.innerHTML = kept);
    },
  },
  {
    name: "筆數",
    screen: "log",
    run: () => {
      const counter = document.querySelector(".ui-side-panel .ui-counter");
      const kept = counter.textContent;
      counter.textContent = "9";
      return () => (counter.textContent = kept);
    },
  },
  {
    name: "文字",
    screen: "graph",
    run: () => {
      const title = document.querySelector(".workbench__reader h2");
      const kept = title.textContent;
      title.textContent = `${kept}。`;
      return () => (title.textContent = kept);
    },
  },
  { name: "左緣差 3 像素", screen: "home", css: ".list-entry { padding-left: 11px !important; }" },
  { name: "連結少了底線", screen: "home", css: ".workbench__reader a { text-decoration: none !important; }" },
  { name: "標記顏色", screen: "know", css: ".workbench__list svg { color: var(--fg) !important; }" },
  {
    name: "按鈕高度",
    screen: "manage",
    css: ".workbench__reader .ui-button { min-height: 28px !important; height: 28px !important; }",
  },
  { name: "截斷處", screen: "pending", css: ".pending__time { min-width: 5em !important; }" },
];
