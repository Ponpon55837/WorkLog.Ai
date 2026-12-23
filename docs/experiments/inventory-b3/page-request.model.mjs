// The update request of a Knowledge page on two computers, by the rule of mergedUpdateRequest today: the later request
// survives unless the newest version *this import adds* is a web save made after it. `answeredAt` is a repair: the page
// keeps the time of the last request a save answered. `seen` is the model's own memory, no rule reads it.
import { clone, report } from "./engine.mjs";

const TIME = (state) => 1 + Math.max(0, ...[...state.at, ...state.files].flatMap((page) => (page ? [page.asked, page.answered, ...page.versions.map(([, at]) => at)] : [])));

const model = (flags) => {
  const imported = (ours, file) => {
    const page = clone(ours);
    const added = file.versions.filter(([id]) => !page.versions.some(([mine]) => mine === id));
    page.versions = [...page.versions, ...added].sort((a, b) => a[1] - b[1]);
    const newest = added.length > 0 ? page.versions.at(-1) : undefined;
    const latest = Math.max(page.asked, file.asked);
    if (flags.answeredAt) {
      page.answered = Math.max(page.answered, file.answered);
      page.asked = latest > page.answered ? latest : 0;
    } else if (flags.fileWins) page.asked = file.asked;
    else if (flags.neverMerge) page.asked = ours.asked;
    else page.asked = newest?.[2] === "web" && newest[1] >= latest ? 0 : latest;
    return page;
  };
  const next = (state) => {
    const out = [];
    const at = TIME(state);
    state.at.forEach((page, m) => {
      const step = (name, change) => {
        const after = clone(state);
        change(after.at[m], after);
        out.push([`${"AB"[m]} ${name}`, after]);
      };
      if (page.asked === 0) step("要求更新", (self) => void (self.asked = at));
      if (page.versions.length < 3)
        for (const author of ["agent", "web"])
          step(`存檔（${author}）`, (self) => {
            self.versions.push([`${"AB"[m]}${at}`, at, author]);
            if (self.asked) Object.assign(self, { seen: self.asked, answered: Math.max(self.answered, self.asked) });
            self.asked = 0;
          });
      step("匯出存檔", (self, after) => void (after.files[m] = clone(self)));
      const take = (file) => (self, after) => void (after.at[m] = { ...imported(self, file), seen: self.seen });
      step("匯入對方的新檔", take(state.at[1 - m]));
      state.files.forEach((file, f) => file && step(`匯入 ${"AB"[f]} 的舊檔`, take(file)));
    });
    return out;
  };
  const check = (state, before) => {
    const bad = [];
    state.at.forEach((page, m) => {
      if (page.asked !== 0 && page.asked <= page.seen) bad.push("本機已回答的請求又變成待處理");
      if (before.at[m].asked > Math.max(page.asked, page.seen) && page.versions.length === before.at[m].versions.length) bad.push("沒人回答的請求不見了");
      for (const file of [...state.files, state.at[1 - m]]) {
        if (!file) continue;
        const once = imported(page, file);
        const answered = [page.seen, page.answered, file.answered, ...once.versions.map(([, at, author]) => (author === "web" ? at : 0))];
        if (file.asked > Math.max(...answered) && once.asked < file.asked) bad.push("對方沒人回答的請求沒有帶過來");
        if (JSON.stringify(imported(once, file)) !== JSON.stringify(once)) bad.push("同檔第二次匯入仍寫入");
      }
    });
    return bad;
  };
  const key = (state) => {
    const pages = [...state.at, ...state.files];
    const times = [...new Set(pages.flatMap((page) => (page ? [0, page.asked, page.answered, page.seen, ...page.versions.map(([, at]) => at)] : [])))].sort((a, b) => a - b);
    const short = (time) => times.indexOf(time);
    return JSON.stringify(pages.map((page) => page && [short(page.asked), short(page.answered), short(page.seen), page.versions.map(([id, at, author]) => [id[0], short(at), author])]));
  };
  const page = { asked: 0, answered: 0, seen: 0, versions: [] };
  return { roots: [["空的", { at: [page, clone(page)], files: [null, null] }]], next, check, key };
};

report(import.meta.url, model, { options: { depth: 6, ms: 30_000 }, wrong: ["fileWins", "neverMerge"], repairs: [["answeredAt"]] });
