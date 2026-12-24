// Every short history of one chain of Knowledge. All histories with the same imports run in one world, each on rows of
// its own: the rule and the truth work per chain, so they do not meet, and one import serves hundreds of histories.
import { history, lib } from "./lab.mjs";
import { World } from "./truth.mjs";
import { PICKS, RULES } from "./rule.mjs";

const { useClock } = history;
const idOf = (store, title) => store.db.prepare("SELECT id FROM knowledge WHERE title = ?").get(title)?.id;
const row = (store, title) => store.db.prepare("SELECT id, status FROM knowledge WHERE title = ?").get(title);
const change = (store, world, id, fields) => store.updateKnowledge({ projectRoot: world.root, knowledgeId: id, ...fields });
const toggle = (which) => (store, world, name) => {
  const { id, status } = row(store, `${name} ${which}`);
  change(store, world, id, { status: status === "active" ? "archived" : "active" });
};
const edit = (which) => (store, world, name, step) => change(store, world, idOf(store, `${name} ${which}`), { body: `${name} ${which} edited at ${step}.` });
const add = (store, world, title, supersedesId) =>
  store.recordKnowledge({ projectRoot: world.root, idempotencyKey: title, kind: "gotcha", title, body: `Body of ${title}.`, ...(supersedesId ? { supersedesId } : {}) });

const sessionOf = (store, name) => store.db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(`${name} S`).id;
/** A Session with one decision and one item, both of which a later list can drop. */
const session = (store, world, name) => lib.finalize({ store, root: world.root }, `${name} S`);
const lists = (which) => (store, world, name, step, machine) => {
  const id = sessionOf(store, name);
  const past = JSON.parse(store.db.prepare("SELECT work_summary_json AS json FROM sessions WHERE id = ?").get(id).json);
  const has = { nextSteps: `Measure ${name} S.`, decisions: `Keep ${name} S dry.` };
  const texts = (list) => (past[list] ?? []).map((each) => each.text ?? each);
  const next = Object.fromEntries(Object.entries(has).map(([list, text]) => [list, list !== which ? texts(list) : texts(list).includes(text) ? [] : [text]]));
  store.updateSessionWorkSummary({ sessionId: id, idempotencyKey: `${name} ${step}${machine.name}`, workSummary: { outcomes: ["The valve holds."], scope: ["src"], verification: ["Checked."], ...next } });
};
const title = (store, _world, name, step, machine) => store.updateSessionTitle({ sessionId: sessionOf(store, name), title: `${name} titled at ${step} on ${machine.name}` });
const decision = (store, name) => store.db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(sessionOf(store, name))?.id;

/** `ops`: what one computer does to its chain in one step. `starts`: what both computers hold at first. */
export const ALPHABETS = {
  // O is the old row, N replaces it.
  replaced: {
    ops: { o: toggle("O"), n: toggle("N"), e: edit("N"), b: edit("O") },
    starts: {
      "N active": (store, world, name) => add(store, world, `${name} N`, add(store, world, `${name} O`).knowledge.id),
      "both archived": (store, world, name) => {
        ALPHABETS.replaced.starts["N active"](store, world, name);
        toggle("N")(store, world, name);
      },
      "O active": (store, world, name) => {
        ALPHABETS.replaced.starts["both archived"](store, world, name);
        toggle("O")(store, world, name);
      },
    },
  },
  // A step can record a new row that replaces O.
  added: {
    ops: { o: toggle("O"), b: edit("O"), r: (store, world, name, step, machine) => add(store, world, `${name} R${step}${machine.name}`, idOf(store, `${name} O`)) },
    starts: {
      "O active": (store, world, name) => add(store, world, `${name} O`),
      "O archived": (store, world, name) => {
        add(store, world, `${name} O`);
        toggle("O")(store, world, name);
      },
    },
  },
  confirmed: {
    ops: {
      c: (store, world, name) => change(store, world, idOf(store, `${name} O`), { confirm: true }),
      w: (store, world, name) => store.knowledgeService.withdrawConfirmation(world.projectId, idOf(store, `${name} O`), "2000-01-01T00:00:00.000Z"),
      b: edit("O"),
    },
    starts: {
      plain: (store, world, name) => add(store, world, `${name} O`),
      confirmed: (store, world, name) => {
        add(store, world, `${name} O`);
        ALPHABETS.confirmed.ops.c(store, world, name);
      },
    },
  },
};

// Items and decisions of a Session: a list drops the row or lists it again (d), and somebody answers it.
ALPHABETS.items = {
  ops: {
    d: lists("nextSteps"),
    t: title,
    c: (store, _world, name) => {
      const item = store.db.prepare("SELECT id, status FROM outstanding_items WHERE source_session_id = ? ORDER BY id LIMIT 1").get(sessionOf(store, name));
      store.updateOutstandingItemStatus(item.id, item.status === "completed" ? "pending" : "completed");
    },
  },
  starts: { listed: session },
};
ALPHABETS.verdicts = {
  ops: {
    d: lists("decisions"),
    v: (store, world, name) => decision(store, name) && store.reviewSessionDecision({ projectRoot: world.root, decisionId: decision(store, name), reviewStatus: "rejected", reason: "Fictional." }),
    u: (store, _world, name) =>
      store.db
        .prepare("UPDATE session_decisions SET review_status = 'pending', reviewed_at = ?, knowledge_id = NULL, reviewed_by = NULL, review_reason = NULL, review_request_id = NULL WHERE id = ? AND review_status <> 'pending'")
        .run(new Date().toISOString(), decision(store, name) ?? ""),
  },
  starts: { listed: session },
};

/** The orders of edits (".") and imports ("AB": B takes A's file) of `length` steps that begin with an edit. */
export function patterns(length, count, most) {
  const names = "ABC".slice(0, count);
  const imports = [...names].flatMap((from) => [...names].filter((to) => to !== from).map((to) => from + to));
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", ...imports].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  // The first edit is A's, and of B and C an import names B first: another order of the computers gives the same history
  // under other names, since every edit is tried on each of them.
  const inOrder = (each) => !(/[BC]/.exec(each.join(""))?.[0] === "C");
  return all.filter((each) => inOrder(each) && each.filter((step) => step === ".").length <= most && each.some((step) => step !== "."));
}

/** How often each rewrite was walked, by what the vectors had said of the row. */
export const walkedOf = (walked) =>
  walked.reduce((all, { what, fileWins, verdict }) => {
    const name = `${what}${fileWins === undefined ? "" : fileWins ? " (file)" : " (here)"}: ${verdict}`;
    return { ...all, [name]: (all[name] ?? 0) + 1 };
  }, {});

export function runChains({ alphabet, pattern, count, rule, off, pick, strategy, wrong }) {
  useClock();
  const { ops, starts } = ALPHABETS[alphabet];
  const names = [..."ABC".slice(0, count)];
  const letters = names.flatMap((name) => Object.keys(ops).map((op) => name + op));
  const edits = pattern.filter((step) => step === ".").length;
  let words = Object.keys(ops).map((op) => [`A${op}`]);
  for (let at = 1; at < edits; at += 1) words = words.flatMap((past) => letters.map((next) => [...past, next]));
  const chains = Object.keys(starts).flatMap((start) => words.map((word) => ({ start, word })));
  chains.forEach((chain, index) => (chain.name = `c${index}`));
  const world = new World(`chains-${alphabet}-${pattern.join("")}-${count}-${rule}-${off?.join("") ?? ""}-${pick ?? ""}-${strategy ?? ""}-${wrong ? "wrong" : ""}`, count, { rule: RULES[rule], off, pick: PICKS[pick], strategy, wrong });
  world.edit(world.machines[0], (store) => {
    for (const { start, name } of chains) starts[start](store, world, name);
  });
  world.share();
  let done = 0;
  pattern.forEach((step, at) => {
    if (step !== ".") {
      world.import(world.machines["ABC".indexOf(step[1])], world.export(world.machines["ABC".indexOf(step[0])]));
      return;
    }
    for (const machine of world.machines) {
      const own = chains.filter(({ word }) => word[done][0] === machine.name);
      if (own.length > 0) world.edit(machine, (store) => own.forEach(({ word, name }) => ops[word[done][1]](store, world, name, at, machine)));
    }
    done += 1;
  });
  const result = world.report();
  const OWNERS = `SELECT 'knowledge ' || id AS key, title AS name FROM knowledge UNION ALL SELECT 'sessions ' || id, idempotency_key FROM sessions
    UNION ALL SELECT 'outstanding_items ' || i.id, s.idempotency_key FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
    UNION ALL SELECT 'session_decisions ' || d.id, s.idempotency_key FROM session_decisions d JOIN sessions s ON s.id = d.session_id`;
  const owners = new Map(world.machines.flatMap(({ store }) => store.db.prepare(OWNERS).all().map(({ key, name }) => [key, name.split(" ")[0]])));
  // A row that a list dropped for good on every computer has no owner left to ask.
  const by = (keys) => new Set(keys.map((key) => owners.get(key) ?? "gone"));
  const say = ({ start, word }) => {
    let edit = 0;
    return `${start}: ${pattern.map((step) => (step === "." ? word[edit++] : `${step[0]}>${step[1]}`)).join(" ")}`;
  };
  const show = (set) => chains.filter(({ name }) => set.has(name)).map(say);
  const silent = result.faults.filter(({ told }) => !told);
  const [bad, later] = [by(silent.map(({ key }) => key)), by(result.faults.filter(({ told }) => told).map(({ key }) => key))];
  const stays = by(world.machines.flatMap(({ listed }) => [...(listed?.keys() ?? [])]));
  const listedBy = by(world.lists.map(({ key }) => key));
  const reasons = {};
  for (const why of new Set(world.lists.map((each) => each.why))) reasons[why] = by(world.lists.filter((each) => each.why === why).map(({ key }) => key)).size;
  const first = silent[0] && `${silent[0].kind} ${silent[0].at} ${silent[0].column}`;
  world.close();
  return {
    histories: chains.length,
    silent: bad.size,
    later: [...later].filter((name) => !bad.has(name)).length,
    listed: listedBy.size,
    stays: stays.size,
    needless: by(world.lists.filter(({ needless }) => needless).map(({ key }) => key)).size,
    reasons,
    twoActive: result.twoActive,
    rounds: result.rounds,
    blockRounds: result.blockRounds,
    end: result.end,
    columns: result.columns,
    example: show(bad)[0],
    laterExample: show(later)[0],
    first,
    walked: walkedOf(result.walked),
    chosen: result.chosen,
    lastLists: result.lastLists,
    bad: show(bad),
  };
}
