/** Why decoding a settings file and writing it again would not keep everything the user put in it. */
export type LossyRewrite = "lossyEncoding" | "lossyDuplicateKey" | "lossyNumber";

// Strings first, so nothing inside one is read as a number or a brace. The text has already parsed as JSON.
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}]/g;

function jsonLoss(text: string): LossyRewrite | undefined {
  const objects: Set<unknown>[] = [];
  for (const [token, colon] of text.matchAll(JSON_TOKEN)) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (colon !== undefined) {
      // Decoded, so `"a"` and `"\u0061"` are the same key.
      const key: unknown = JSON.parse(token.slice(0, -colon.length));
      const keys = objects.at(-1);
      if (keys?.has(key)) return "lossyDuplicateKey";
      keys?.add(key);
    } else if (!token.startsWith('"')) {
      const value = Number(token);
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) return "lossyNumber";
    }
  }
  return undefined;
}

/**
 * rewritable(file) <=> encode(decode(bytes)) = bytes, and for JSON no key twice and every integer safe. Ask only about
 * a JSON file that parses.
 */
export function lossyRewriteOf(bytes: Buffer, format: "json" | "toml"): LossyRewrite | undefined {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) return "lossyEncoding";
  return format === "json" ? jsonLoss(text) : undefined;
}
