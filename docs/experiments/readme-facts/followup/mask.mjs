/*
 * What a judge must not see: names and identifiers that tell which tool a round used. One masker serves one round, so
 * that a record keeps the same alias in the facts and in the answers, also when an answer shortens its identifier.
 */
const HEX =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,64}\b/g;
const RECORD = /\bobs(?:ervation)?s?[: ]?#?(\d+)(?:@[\w./-]+)?|(?<![\w&])#(\d+)\b/gi;
const TODO = /\b[A-Z]-\d{3,4}\b/g;
const REVISION = /\b(?:revisions?|rev)["']?[ =:]*(\d+)/gi;
const EDITIONS = /第\s?(\d+(?:\s?[、,，至到和與–-]\s?\d+)*)\s?版/g;

/** The names under which a tool keeps its records. */
export function namesIn(stored) {
  const names = new Set();
  const walk = (value, key = "") => {
    if (Array.isArray(value)) for (const one of value) walk(one, key);
    else if (value && typeof value === "object") for (const [name, one] of Object.entries(value)) walk(one, name);
    else if (typeof value === "string" && /(?:^id|Id|_id|_key|Key)$/.test(key) && /^[\w:./@-]{6,}$/.test(value))
      names.add(value);
  };
  walk(stored);
  return names;
}

/** `texts` is everything that will be masked, `names` what `namesIn` found. */
export function masker(texts, names = []) {
  const whole = texts.join("\n");
  const hexes = [...new Set([...whole.matchAll(HEX)].map(([text]) => text))].sort((a, b) => b.length - a.length);
  const aliases = new Map();
  const alias = (key) => {
    if (!aliases.has(key)) aliases.set(key, `〔代號 ${aliases.size + 1}〕`);
    return aliases.get(key);
  };
  const hex = (text) => alias(hexes.find((one) => one.startsWith(text)) ?? text);
  const known = [...names].filter((name) => !name.match(HEX)).sort((a, b) => b.length - a.length);
  return (text) => {
    let masked = text;
    for (const name of known) masked = masked.replaceAll(name, () => alias(name));
    return masked
      .replaceAll(HEX, hex)
      .replaceAll(EDITIONS, (_, list) => list.replaceAll(/\d+/g, (number) => alias(`revision ${number}`)))
      .replaceAll(REVISION, (_, number) => alias(`revision ${number}`))
      .replaceAll(RECORD, (_, one, other) => alias(`record ${one ?? other}`))
      .replaceAll(TODO, alias)
      .replaceAll(/(?:docs\/)?(?:handoff|todo)\.md/g, "<紀錄檔>")
      .replaceAll(/mcp__[\w-]+__\w+/g, "<工具>")
      .replaceAll(/WorkLog\.Ai|Work[ -]Intelligence|Memorix|\bLoom(?=_|\b)/gi, "<工具>")
      .replaceAll(/\b(?:sessions?|observations?|(?:session )?briefs?)\b/gi, "紀錄");
  };
}
