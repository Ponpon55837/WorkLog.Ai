// The product's candidate context as a view for truth.mjs. The contract fixes what the answer says, not how it names
// its fields, so the fields are found by what they hold: a section by its name anywhere in the path, a total by being a
// number there, a flag by "handoff" or "truncated". What cannot be found reads as undefined, which breaks the property.
import { SECTIONS } from "./truth.mjs";

/** Every leaf (a string, a number, a boolean, or an array taken whole) with the keys that lead to it. */
function* leaves(value, path = []) {
  if (value !== null && typeof value === "object" && !Array.isArray(value))
    for (const [key, inner] of Object.entries(value)) yield* leaves(inner, [...path, key]);
  else yield { path, value };
}
const mentions = (path, word) => path.some((key) => key.toLowerCase().includes(word.toLowerCase()));
const itemText = (item) => (typeof item === "string" ? item : (item?.text ?? ""));

function sessionView(session) {
  const found = [...leaves(session)];
  const flags = found.filter(({ value }) => typeof value === "boolean");
  return {
    id: session.id,
    title: session.title,
    summary: found.find(({ path, value }) => path.length === 1 && /^summary/i.test(path[0]) && typeof value === "string")?.value,
    sections: Object.fromEntries(
      SECTIONS.map((name) => {
        const own = found.filter(({ path }) => mentions(path, name));
        return [
          name,
          {
            total: own.find(({ value }) => typeof value === "number")?.value,
            items: (own.find(({ value }) => Array.isArray(value))?.value ?? []).map(itemText),
          },
        ];
      }),
    ),
    handoff: flags.find(({ path }) => mentions(path, "handoff") && !mentions(path, "truncated"))?.value,
    truncated: flags.some(({ path, value }) => mentions(path, "truncated") && !mentions(path, "handoff") && value),
    size: JSON.stringify(session).length,
  };
}

/** `unlistedExpected`: the count is accepted under any name, so it is looked up by value; 0 may be left out. */
export function viewOfAnswer(json, size, unlistedExpected) {
  const { sessions } = json;
  const aside = ["sessions", "server", "existingKnowledge", "existingKnowledgeOmitted"];
  const rest = Object.fromEntries(Object.entries(json).filter(([key]) => !aside.includes(key)));
  const numbers = [...leaves(rest)].filter(({ value }) => typeof value === "number");
  const isSourceCount = ({ path }) => path[0] === "request" && /source|sessioncount/i.test(path.at(-1));
  const others = numbers.filter((leaf) => !isSourceCount(leaf) && !/candidate/i.test(leaf.path.at(-1)));
  return {
    size,
    listsSourceIds: [...leaves(json.request)].some(({ path, value }) => Array.isArray(value) && mentions(path, "session")),
    sourceCount: numbers.find(isSourceCount)?.value,
    unlisted: others.find(({ value }) => value === unlistedExpected)?.value,
    sessions: sessions.map(sessionView),
  };
}
