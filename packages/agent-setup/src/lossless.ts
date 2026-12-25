/** Why decoding a settings file and writing it again would not keep everything the user put in it. */
export type LossyRewrite = "lossyEncoding" | "lossyDuplicateKey" | "lossyNumber";

// Strings first, so nothing inside one is read as a number or a brace. The text has already parsed as JSON.
// A string is matched a run at a time: one alternation per character overflows the stack at a few megabytes.
const JSON_TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}]/g;

/** The value a JSON number stands for: its sign, its digits without outer zeros, and the power of ten of the last. */
function exactValue(number: string): string {
  const [, sign, whole, fraction = "", exponent = "0"] = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(number)!;
  const digits = (whole + fraction).replace(/^0+/, "");
  // Not `/0+$/`, which takes quadratic time on a long run of zeros that is not at the end.
  let end = digits.length;
  while (digits[end - 1] === "0") end -= 1;
  if (end === 0) return `${sign}0`;
  return `${sign}${digits.slice(0, end)}e${BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - end)}`;
}

/** rewriting keeps a number <=> exact(written) = exact(JSON.stringify(Number(written))) */
function keepsNumber(written: string): boolean {
  const value = Number(written);
  return Number.isFinite(value) && exactValue(written) === exactValue(JSON.stringify(value));
}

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
    } else if (!token.startsWith('"') && !keepsNumber(token)) {
      return "lossyNumber";
    }
  }
  return undefined;
}

/**
 * rewritable(file) <=> encode(decode(bytes)) = bytes, and for JSON no key twice and every number keeps its value. Ask
 * only about a JSON file that parses.
 */
export function lossyRewriteOf(bytes: Buffer, format: "json" | "toml"): LossyRewrite | undefined {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) return "lossyEncoding";
  return format === "json" ? jsonLoss(text) : undefined;
}
