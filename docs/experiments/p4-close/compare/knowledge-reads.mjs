/*
 * #526: one Knowledge record read by its id, in 1.7.0 and now, on the same database (made by 1.7.0, a copy upgraded).
 * Four cases × two questions. Each reader follows its version's guidance, once with the default page and once asking for
 * one change at a time; it reads on until the question is answered, and every call and character counts.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { open, project, workspace } from "./builds.mjs";

const TOOL = "work_get_knowledge_history";
const BODY = "Synthetic convention: run the fictional check before every fictional release. ".repeat(30).trim();
const REVISED = `${BODY} Then file the fictional form.`;
const confirm = { confirm: true };
/** The updates of each case after the record was made, and what a right answer then says. */
const CASES = {
  "only created": { updates: [], now: ["active", BODY], last: { action: "created" } },
  "only confirmed again": { updates: [confirm, confirm], now: ["active", BODY], last: { action: "created" } },
  "body revised": {
    updates: [{ body: REVISED }, confirm],
    now: ["active", REVISED],
    last: { action: "updated", before: { body: BODY }, after: { body: REVISED } },
  },
  "archived, then restored": {
    updates: [{ status: "archived" }, { status: "active" }],
    now: ["active", BODY],
    last: { action: "restored", before: { status: "archived" }, after: { status: "active" } },
  },
};
/** Fields that say when somebody looked, not what the record says. */
const ONLY_TIMES = new Set(["lastConfirmedAt", "updatedAt"]);
const says = ({ action, changedFields }) =>
  action === "created" || changedFields.some((field) => !ONLY_TIMES.has(field));

/** One question answered: the answer, the calls and the characters of every response. */
function reader(side, target) {
  const spent = { calls: 0, characters: 0 };
  const read = async (more) => {
    const { value, characters } = await side.call(TOOL, { ...target, ...more });
    spent.calls += 1;
    spent.characters += characters;
    return value;
  };
  return { read, spent };
}

async function currentRule(side, target, page) {
  const { read, spent } = reader(side, target);
  const { knowledge } = await read(side.version === "now" ? { view: "current" } : page);
  return { ...spent, answer: [knowledge.status, knowledge.body, knowledge.appliesTo] };
}

async function lastChange(side, target, page) {
  const { read, spent } = reader(side, target);
  // 1.7.0 has no cursor: reading on is asking again for twice as many.
  const readOn =
    side.version === "now"
      ? ({ changes }) =>
          changes.completeness.nextCursor && { view: "changes", ...page, cursor: changes.completeness.nextCursor }
      : ({ history }, { limit }) => limit && history.length === limit && { limit: 2 * limit };
  for (let input = side.version === "now" ? { view: "changes", ...page } : page; input;) {
    const value = await read(input);
    const event = (value.changes?.items ?? value.history).find(says);
    if (event) {
      const { action, changedFields, before, after } = event;
      const pick = (of) => Object.fromEntries(changedFields.filter((f) => !ONLY_TIMES.has(f)).map((f) => [f, of[f]]));
      return {
        ...spent,
        answer: action === "created" ? { action } : { action, before: pick(before), after: pick(after) },
      };
    }
    input = readOn(value, input);
  }
  return { ...spent, answer: undefined };
}

const QUESTIONS = {
  "What is the rule now, and where does it apply?": currentRule,
  "What was the last actual change?": lastChange,
};
const PAGES = { "default page": {}, "one change at a time": { limit: 1 } };

export async function knowledgeReads() {
  const folder = workspace();
  const files = { "1.7.0": join(folder, "old.sqlite"), now: join(folder, "now.sqlite") };
  const old = await open("1.7.0", files["1.7.0"]);
  const { root } = project(old.store, folder, "orchard");
  const targets = {};
  for (const [name, { updates }] of Object.entries(CASES)) {
    const recorded = old.store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: name,
      kind: "procedure",
      title: `Synthetic convention, ${name}`,
      body: BODY,
      appliesTo: ["src/**"],
    });
    targets[name] = { projectRoot: root, knowledgeId: recorded.knowledge.id };
    for (const update of updates) old.store.updateKnowledge({ ...targets[name], ...update });
  }
  old.store.databaseHandle?.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  await old.close();
  copyFileSync(files["1.7.0"], files.now);
  const sides = [await open("1.7.0", files["1.7.0"]), await open("now", files.now)];

  const rows = [];
  for (const [name, expected] of Object.entries(CASES)) {
    for (const [question, ask] of Object.entries(QUESTIONS)) {
      const right = ask === currentRule ? [...expected.now, ["src/**"]] : expected.last;
      for (const [page, limit] of Object.entries(PAGES)) {
        const [before, after] = await Promise.all(sides.map((side) => ask(side, targets[name], limit)));
        const show = ({ calls, characters, answer }) => ({
          calls,
          characters,
          right: isDeepStrictEqual(answer, right),
        });
        const verdict =
          after.characters < before.characters ? "better" : after.characters > before.characters ? "worse" : "same";
        rows.push({ case: name, question, page, "1.7.0": show(before), now: show(after), verdict });
      }
    }
  }
  for (const side of sides) await side.close();
  const count = (verdict) => rows.filter((row) => row.verdict === verdict).length;
  return { better: count("better"), same: count("same"), worse: count("worse"), rows };
}
