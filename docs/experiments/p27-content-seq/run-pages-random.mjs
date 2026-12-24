// B, random: the same history of two computers on every copy of the product, begun on the product as it is and upgraded
// on the way. What waits, the position and the reviewed revision must be those of the product as it is; whether a cited
// Session changed is held against its text. Usage: node --no-warnings run-pages-random.mjs [histories]
import process from "node:process";
import { check, finish, table } from "./report.mjs";
import { answer, inShards, mine, shard } from "./shards.mjs";
import { restart, tick } from "./machine.mjs";
import {
  contents,
  drain,
  FILE,
  PRODUCTS,
  readPage,
  review,
  setVoid,
  start,
  storedProgress,
  summary,
} from "./pages-world.mjs";

const HISTORIES = Number(process.argv[2] ?? 90);
const STEPS = 14;
/** The generator of p27-report-source-change's random runner (mulberry32). */
function generator(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** `crossed`: a summary changes there, this computer then reads and saves a page that cites it, and the change arrives. */
const KINDS = [
  "add",
  "add",
  "summary",
  "summary",
  "title",
  "files",
  "void",
  "restore",
  "review",
  "review",
  "transfer",
  "transfer",
  "transfer",
  "crossed",
];
function planOf(seed) {
  const random = generator(seed);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const steps = Array.from({ length: STEPS }, () => ({
    kind: pick(KINDS),
    on: pick(["here", "there"]),
    which: Math.floor(random() * 1000),
    second: Math.floor(random() * 1000),
    related: random() < 0.6,
    old: random() < 0.5,
  }));
  return { steps, upgradeAt: Math.floor(random() * STEPS) };
}

/** One history on one copy. `spoil` runs on each computer right after its upgrade, or `each` before every read. */
function run({ steps, upgradeAt }, product, { spoil, each } = {}) {
  restart();
  const here = start(PRODUCTS.現況);
  const first = here.session({ files: [FILE] });
  here.session({ files: [FILE, "src/hive/queen.ts"] });
  const machines = { here };
  let upgraded = false;
  /** What each Session said here when the column was added: a change that arrived earlier left no stamp. */
  let atUpgrade = new Map();
  /** Per computer: the text of each source when the page was read to be saved, and every text it has had here since. */
  const page = { here: undefined, there: undefined };
  const note = (name) => {
    if (!page[name]) return;
    const now = contents(machines[name]);
    for (const [id, texts] of page[name].since) texts.add(now.get(id));
  };
  const save = (name, sources) => {
    const { known, outcome } = review(machines[name], sources, `Fictional ${name} ${tick()}`);
    if (outcome.startsWith("knowledge_page"))
      page[name] = {
        read: new Map(sources.map((id) => [id, known.get(id)])),
        since: new Map(sources.map((id) => [id, new Set()])),
        after: upgraded,
      };
  };
  here.requestPage();
  save("here", [first]);
  machines.there = here.copy();
  const adopt = (to, from) => {
    const { read } = page[from];
    page[to] = { read, since: new Map([...read.keys()].map((id) => [id, new Set()])), after: upgraded };
  };
  adopt("there", "here");
  /** Every save writes its own words, so they say whose page this is. */
  const pageOf = (name) =>
    machines[name].db.prepare("SELECT sections_json ->> '$[0].content' AS text FROM knowledge_pages").get().text;
  const trace = [];
  const judged = [];
  const look = () => {
    if (upgraded) each?.(here.db);
    const { changed, waiting, stored } = readPage(here);
    trace.push(JSON.stringify([waiting, stored]));
    for (const [id, text] of page.here.read) {
      const texts = [...page.here.since.get(id)];
      const voided = [text, ...texts].some((value) => value === undefined || value.endsWith('"voided"]'));
      const now = texts.at(-1);
      // Changed and changed back, or voided on the way: another reason says it, or nobody can say.
      const truth = voided
        ? undefined
        : contents(here).get(id) !== text
          ? true
          : texts.every((value) => value === text)
            ? false
            : undefined;
      if (now !== undefined && truth !== undefined) {
        const early = truth && (!upgraded || (atUpgrade.get(id) === contents(here).get(id) && !page.here.after));
        judged.push({ truth, early, said: changed.includes(id) });
      }
    }
  };
  steps.forEach(({ kind, on, which, second, related, old }, index) => {
    if (index === upgradeAt) {
      upgraded = true;
      atUpgrade = contents(here);
      for (const machine of Object.values(machines)) {
        machine.reopen(product);
        spoil?.(machine.db);
      }
    }
    const machine = machines[on];
    const ids = machine.db.prepare("SELECT id, voided_at FROM sessions ORDER BY id").all();
    const { id, voided_at: voidedAt } = ids[which % ids.length];
    if (kind === "add")
      machine.session({
        files: related ? [FILE] : ["docs/other.md"],
        ...(old ? { at: "2030-01-01T07:30:00.000Z" } : {}),
      });
    else if (kind === "summary") {
      if (!voidedAt) summary(machine, id, `Fictional ${index}.`);
    } else if (kind === "title") {
      tick();
      if (!voidedAt) machine.store.updateSessionTitle({ sessionId: id, title: `Fictional title ${index}` });
    } else if (kind === "files") {
      if (!voidedAt) machine.confirmFiles(id, related ? [FILE, `src/hive/${index}.ts`] : [`docs/${index}.md`]);
    } else if (kind === "void") {
      if (!voidedAt) setVoid(machine, id, true);
    } else if (kind === "restore") {
      if (voidedAt) setVoid(machine, id, false);
    } else if (kind === "review") {
      const live = ids.filter((row) => !row.voided_at).map((row) => row.id);
      if (live.length > 0) save(on, [...new Set([live[which % live.length], live[second % live.length]])]);
    } else if (kind === "crossed") {
      const live = `SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NULL`;
      if (!Object.values(machines).every(({ db }) => db.prepare(live).get(id))) return;
      summary(machines.there, id, `Fictional ${index}.`);
      save("here", [id]);
      const before = pageOf("here");
      machines.here.import(machines.there.file());
      if (pageOf("here") !== before) adopt("here", "there");
    } else {
      const from = on === "here" ? "there" : "here";
      const before = pageOf(on);
      machine.import(machines[from].file());
      if (pageOf(on) !== before) adopt(on, from);
    }
    note("here");
    note("there");
    if (kind === "transfer" || kind === "crossed") look();
  });
  look();
  const sources = [...page.here.read.keys()].filter((id) =>
    here.db.prepare("SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NULL").get(id),
  );
  if (sources.length > 0) trace.push(JSON.stringify([[...drain(here, sources)].sort(), storedProgress(here)]));
  for (const machine of Object.values(machines)) machine.close();
  return { trace, judged };
}

const WRONG = {
  "升級時把已存的 receipt 都歸零": { spoil: (db) => db.exec("UPDATE sessions SET receipt_revision = 0") },
  "升級時把已存的 receipt 重編成現在": {
    spoil: (db) => db.exec("UPDATE sessions SET receipt_revision = (SELECT data_revision FROM change_revisions)"),
  },
  "較晚收到也改用 content_seq": {
    each: (db) => db.exec("UPDATE sessions SET receipt_revision = content_seq WHERE content_seq > receipt_revision"),
  },
};
const seeds = Array.from({ length: HISTORIES }, (_, index) => index + 1);
if (shard) {
  const parts = mine(seeds).map((seed) => {
    const plan = planOf(seed);
    const runs = Object.fromEntries(Object.entries(PRODUCTS).map(([name, product]) => [name, run(plan, product)]));
    const expected = runs.現況.trace.join();
    const differs = (each) => each.trace.join() !== expected;
    return {
      seed,
      answers: Object.fromEntries(
        Object.entries(runs).map(([name, each]) => [name, { judged: each.judged, differs: differs(each) }]),
      ),
      // A wrong version has to turn red once, so the first histories are enough.
      wrong:
        seed > 12
          ? {}
          : Object.fromEntries(
              Object.entries(WRONG).map(([name, spoiled]) => [name, differs(run(plan, PRODUCTS.乙, spoiled))]),
            ),
    };
  });
  await answer(parts);
}
const parts = (await inShards(import.meta.url)).flat().sort((a, b) => a.seed - b.seed);
const results = Object.fromEntries(
  Object.keys(PRODUCTS).map((name) => {
    const judged = parts.flatMap(({ seed, answers }) => answers[name].judged.map((each) => ({ ...each, seed })));
    const seedsOf = (list) => [...new Set(list.map(({ seed }) => seed))];
    return [
      name,
      {
        judged: judged.length,
        changed: judged.filter(({ truth }) => truth).length,
        alarm: judged.filter(({ truth, said }) => said && !truth),
        miss: judged.filter(({ truth, early, said }) => !said && truth && !early),
        early: judged.filter(({ early, said }) => !said && early),
        differs: seedsOf(parts.filter(({ answers }) => answers[name].differs)),
      },
    ];
  }),
);
console.log(`${HISTORIES} 段歷史，每段 ${STEPS} 步，途中從現況升級一次\n`);
table(
  ["做法", "判斷次數", "真的改了", "誤報", "漏報", "漏報（修改在升級前就到了）", "待讀清單或審閱進度和現況不同的歷史"],
  Object.entries(results).map(([name, { judged, changed, alarm, miss, early, differs }]) => [
    ...[name, judged, changed, alarm.length, miss.length, early.length, differs.length],
  ]),
);
for (const name of ["丙", "乙", "甲"])
  check(
    `${name}：每一步的待讀清單、位置、審閱進度都和現況相同，跨升級也是`,
    results[name].differs.length === 0,
    results[name].differs.slice(0, 5).join("、"),
  );
for (const name of ["乙", "甲"]) check(`${name}：沒有漏報`, results[name].miss.length === 0);
const { miss } = results.現況;
check(
  "現況與丙有漏報，次數相同",
  miss.length > 0 && miss.length === results.丙.miss.length,
  `第 ${miss[0]?.seed} 段起`,
);
console.log(
  `     誤報出現在：${Object.entries(results)
    .map(
      ([name, { alarm }]) =>
        `${name} 第 ${[...new Set(alarm.map(({ seed }) => seed))].slice(0, 6).join("、") || "—"} 段`,
    )
    .join("；")}`,
);
for (const name of Object.keys(WRONG)) {
  const red = parts.filter(({ wrong }) => wrong[name]).map(({ seed }) => seed);
  check(`錯版變紅「${name}」`, red.length > 0, `前 12 段中 ${red.length} 段的待讀清單或進度不同，第 ${red[0]} 段起`);
}
finish();
