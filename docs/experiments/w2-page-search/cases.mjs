// Hand-written cases: what is written, what is searched, and the answer written by hand.
const section = (heading, words, uid) => ({ heading, words, uid: uid ?? heading.join() });
const write = (page, title, sections, extra = {}) => ({ op: "write", project: "apiary", page, title, sections, ...extra });
const tracked = (project) => ({ op: "project", project, status: "tracked" });
const base = [tracked("apiary"), tracked("orchard")];
const filler = Array.from({ length: 200 }, () => "例外");

export const SEARCHES = [
  { name: "a word only in the text", changes: [write("p1", ["ledger"], [section(["例外"], ["api"]), section(["部署流程"], ["簽章", "輪替"])])], query: ["簽章"], want: ["p1#1"] },
  { name: "a word only in the title opens the top", changes: [write("p1", ["簽章"], [section(["例外"], ["api"])])], query: ["簽章"], want: ["p1^"] },
  { name: "a word only in a heading", changes: [write("p1", ["ledger"], [section(["金鑰"], ["api"])])], query: ["金鑰"], want: ["p1#0"] },
  { name: "English by its first four letters, three need the whole word", changes: [write("p1", ["ledger"], [section(["例外"], ["rotation"])])], query: ["rota"], want: ["p1#0"] },
  { name: "three letters are not a start", changes: [write("p1", ["ledger"], [section(["例外"], ["rotation"])])], query: ["rot"], want: [] },
  { name: "words spread over title and sections", changes: [write("p1", ["ledger"], [section(["例外"], ["api"]), section(["金鑰"], ["backup"])])], query: ["ledger", "backup"], want: ["p1#1"] },
  { name: "one word missing", changes: [write("p1", ["ledger"], [section(["例外"], ["api"])])], query: ["ledger", "backup"], want: [] },
  { name: "same title in two projects", changes: [write("p1", ["金鑰"], [section(["例外"], ["輪替"])]), write("p2", ["金鑰"], [section(["例外"], ["輪替"])], { project: "orchard", minute: 1 })], query: ["輪替"], want: ["p2#0", "p1#0"] },
  { name: "three sections, the best two", changes: [write("p1", ["ledger"], [section(["例外"], ["api"]), section(["金鑰"], ["api", "backup"]), section(["帳冊"], ["backup"])])], query: ["api", "backup"], want: ["p1#1", "p1#0"] },
  { name: "a title match keeps one section row", changes: [write("p1", ["api"], [section(["例外"], ["api"]), section(["金鑰"], ["api"])])], query: ["api"], want: ["p1^", "p1#0"] },
  { name: "a word only in an old version", changes: [write("p1", ["ledger"], [section(["例外"], ["簽章"])]), write("p1", ["ledger"], [section(["例外"], ["api"])], { minute: 1 })], query: ["簽章"], want: [] },
  { name: "a renamed page answers by its new name", changes: [write("p1", ["金鑰"], [section(["例外"], ["api"])]), write("p1", ["帳冊"], [section(["例外"], ["api"])], { minute: 1 })], query: ["金鑰"], want: [] },
  { name: "a deleted page", changes: [write("p1", ["金鑰"], [section(["例外"], ["api"])]), { op: "delete", page: "p1", minute: 1 }], query: ["api"], want: [] },
  { name: "a paused project", changes: [write("p1", ["金鑰"], [section(["例外"], ["api"])]), { op: "project", project: "apiary", status: "paused" }], query: ["api"], want: [] },
  { name: "five pages, the newest", changes: [1, 2, 3, 4, 5, 6].map((n) => write(`p${n}`, ["ledger"], [section(["例外"], ["api"])], { minute: n })), query: ["api"], want: ["p6#0", "p5#0", "p4#0", "p3#0", "p2#0"] },
  { name: "a title match before a newer text match", changes: [write("p1", ["api"], [section(["例外"], ["金鑰"])]), write("p2", ["ledger"], [section(["例外"], ["api"])], { minute: 5 })], query: ["api"], want: ["p1^", "p2#0"] },
  { name: "a late word is in the excerpt", changes: [write("p1", ["ledger"], [section(["金鑰"], [...filler, "簽章"])])], query: ["簽章"], want: ["p1#0"] },
].map((entry) => ({ ...entry, changes: [...base, ...entry.changes] }));

const [a, b, c] = [["金鑰"], ["輪替"], ["排程"]];
const start = [section(a, ["api"], "u1"), section(b, ["backup"], "u2")];
/** What changes between the search and the choice; the choice is the first row for "backup". */
export const OPENINGS = [
  { name: "nothing changed", then: [], want: { index: 1 } },
  { name: "the section moved", then: [write("p1", ["ledger"], [start[1], start[0]], { minute: 1 })], want: { index: 0 } },
  { name: "the page was renamed", then: [write("p1", ["帳冊"], start, { minute: 1 })], want: { index: 1 } },
  { name: "the section was edited", then: [write("p1", ["ledger"], [start[0], section(b, ["例外"], "u2")], { minute: 1 })], want: { index: 1 } },
  { name: "the heading was changed", then: [write("p1", ["ledger"], [start[0], section(c, ["backup"], "u2")], { minute: 1 })], want: { top: true } },
  { name: "the section was removed", then: [write("p1", ["ledger"], [start[0]], { minute: 1 })], want: { top: true } },
  { name: "the heading now repeats", then: [write("p1", ["ledger"], [section(b, ["例外"], "u3"), ...start], { minute: 1 })], want: { top: true } },
  { name: "a new section under the old heading (a known limit)", then: [write("p1", ["ledger"], [start[0], section(b, ["例外"], "u9")], { minute: 1 })], want: { index: 1 } },
  { name: "the page was deleted", then: [{ op: "delete", page: "p1", minute: 1 }], want: { gone: true } },
  { name: "the project was paused", then: [{ op: "project", project: "apiary", status: "paused" }], want: { gone: true } },
  { name: "a repeated heading in the same version", first: [section(b, ["api"], "u1"), section(b, ["backup"], "u2")], then: [], want: { index: 1 } },
  { name: "one of two repeated headings left", first: [section(b, ["api"], "u1"), section(b, ["backup"], "u2")], then: [write("p1", ["ledger"], [section(b, ["api"], "u1")], { minute: 1 })], want: { top: true } },
].map((entry) => ({ ...entry, changes: [...base, write("p1", ["ledger"], entry.first ?? start)] }));
