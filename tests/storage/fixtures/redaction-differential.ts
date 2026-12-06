// Fictional credential-shaped text for the differential redaction test: every family builds its text at runtime from
// split prefixes and a seeded random body, so no credential-shaped literal is written here. The body is the part that
// must never survive masking.

export type Random = () => number;

export function xorshift(seed: number): Random {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const UPPER_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const join = (...parts: string[]) => parts.join("");
function body(random: Random, length: number, alphabet = ALPHANUMERIC): string {
  let text = "";
  for (let index = 0; index < length; index += 1) text += alphabet[Math.floor(random() * alphabet.length)];
  return text;
}
function pick<T>(random: Random, items: readonly T[]): T {
  return items[Math.floor(random() * items.length)]!;
}

export interface SecretSample {
  text: string;
  body: string;
  /** Spans lines, so a shape can lay it out one line per entry. */
  multiline?: boolean;
}

export const SECRET_FAMILIES: Readonly<Record<string, (random: Random) => SecretSample>> = {
  pem: (random) => {
    const type = pick(random, ["RSA ", "EC ", "OPENSSH ", "", "ENCRYPTED ", "PGP "]);
    const block = type === "PGP " ? " BLOCK" : "";
    const first = body(random, 40);
    const second = body(random, 40);
    return {
      text: join(
        ...["-----", "BEGIN ", type, "PRIVATE KEY", block, "-----\n", first, "\n", second],
        ...["\n-----", "END ", type, "PRIVATE KEY", block, "-----"],
      ),
      body: first,
      multiline: true,
    };
  },
  putty: (random) => {
    const first = body(random, 40);
    return {
      text: join(
        "PuTTY-User-Key-",
        "File-2: ssh-rsa\nEncryption: none\nPrivate-Lines: 1\n",
        first,
        "\nPrivate-MAC: 0af3c1",
      ),
      body: first,
      multiline: true,
    };
  },
  ghp: (random) => withBody(body(random, 36), (b) => join("gh", "p_", b)),
  ghpat: (random) => withBody(body(random, 60, `${ALPHANUMERIC}_`), (b) => join("github", "_pat_", b)),
  ant: (random) => withBody(body(random, 40), (b) => join("sk-", "ant-", b)),
  oai: (random) => withBody(body(random, 40), (b) => join("s", "k-", b)),
  xoxb: (random) => withBody(body(random, 30), (b) => join("xo", "xb-", b)),
  xapp: (random) => withBody(body(random, 30), (b) => join("xa", "pp-1-", b)),
  hook: (random) =>
    withBody(body(random, 24), (b) => join("https://hooks.slack", ".com/services/T0ABCDEF/B0ABCDEF/", b)),
  aiza: (random) => withBody(body(random, 35), (b) => join("AI", "za", b)),
  ya29: (random) => withBody(body(random, 40), (b) => join("ya", "29.", b)),
  gocspx: (random) => withBody(body(random, 28), (b) => join("GOC", "SPX-", b)),
  akia: (random) => withBody(body(random, 16, UPPER_DIGITS), (b) => join("AK", "IA", b)),
  awssec: (random) => withBody(body(random, 40), (b) => join("aws_secret", "_access_key=", b)),
  awspair: (random) => {
    const id = body(random, 16, UPPER_DIGITS);
    return withBody(body(random, 40), (b) => join("AK", "IA", id, " ", b));
  },
  conn: (random) => {
    const scheme = pick(random, ["postgres", "mysql", "redis", "mongodb+srv", "amqp"]);
    return withBody(body(random, 16), (b) => join(scheme, "://admin:", b, "@db.internal:5432/app"));
  },
  jwt: (random) => {
    const head = body(random, 20);
    const middle = body(random, 30);
    return { text: join("ey", "J", head, ".", middle, ".", body(random, 20)), body: middle };
  },
  sklive: (random) => withBody(body(random, 24), (b) => join("sk", "_live_", b)),
  glpat: (random) => withBody(body(random, 20), (b) => join("gl", "pat-", b)),
  npm: (random) => withBody(body(random, 36), (b) => join("np", "m_", b)),
  sg: (random) => {
    const head = body(random, 22);
    return withBody(body(random, 22), (b) => join("S", "G.", head, ".", b));
  },
  hf: (random) => withBody(body(random, 34), (b) => join("h", "f_", b)),
  bearer: (random) => withBody(body(random, 30), (b) => join("Authori", "zation: Bearer ", b)),
  cookie: (random) => withBody(body(random, 24), (b) => join("Coo", "kie: sid=", b, "; theme=dark")),
  kvpw: (random) => {
    const key = pick(random, [
      "password",
      "api_key",
      "secret",
      "token",
      "DB_PASSWORD",
      "client_secret",
      "apiKey",
      "accessToken",
      "pass_word",
      "passwd",
      "pwd",
    ]);
    const separator = pick(random, [":", "=", ": ", "="]);
    return withBody(body(random, 14), (b) => join(key, separator, b));
  },
  query: (random) =>
    withBody(body(random, 24), (b) => join("https://api.example.test/v1?", "access_token=", b, "&x=1")),
  azure: (random) => withBody(body(random, 30), (b) => join("Endpoint=sb://x.test/;", "AccountKey=", b, ";")),
  priv: (random) => withBody(body(random, 20), (b) => join("<pri", "vate>", b, "</pri", "vate>")),
};
function withBody(secret: string, text: (body: string) => string): SecretSample {
  return { text: text(secret), body: secret };
}

function filler(random: Random): string {
  return pick(random, [
    "ran tests",
    "deploy ok",
    "see log",
    "$ cat file",
    "note:",
    "",
    " ",
    "step 3",
    "done.",
    "export X=1",
    "[REDACTED:openai_token]",
    "-----",
    "\\path\\to",
    "引擎",
    "😀 emoji",
  ]);
}
function splitText(random: Random, text: string, pieces: number): string[] {
  const count = Math.min(pieces, text.length);
  const points = new Set<number>();
  while (points.size < count - 1) points.add(1 + Math.floor(random() * (text.length - 1)));
  const parts: string[] = [];
  let cursor = 0;
  for (const point of [...points].sort((a, b) => a - b)) {
    parts.push(text.slice(cursor, point));
    cursor = point;
  }
  parts.push(text.slice(cursor));
  return parts;
}
function cutAt(text: string, pattern: RegExp, keepSeparator: boolean): string[] {
  const at = text.search(pattern);
  return at < 0 ? [text] : [text.slice(0, at + (keepSeparator ? 1 : 0)), text.slice(at + 1)];
}

/** What may join two tokens written back to back. */
export const TOKEN_SEPARATORS = ["", "-", "_", ".", "/", ":", "=", "+", "~", "|", " ", "\n", ",", ";", '"', "'"];

/** How a secret is laid out in a stored JSON document: whole, in a sentence, split across entries, fields or records. */
export const DOCUMENT_SHAPES: Readonly<Record<string, (secret: SecretSample, random: Random) => unknown>> = {
  whole: (s) => ({ notes: s.text }),
  sentence: (s, r) => ({ notes: `${filler(r)} ${s.text} ${filler(r)}` }),
  arrayItem: (s, r) => ({ lines: [filler(r), s.text, filler(r)] }),
  splitLines: (s, r) => ({ lines: [filler(r), ...s.text.split("\n"), filler(r)] }),
  splitRandom: (s, r) => ({ lines: [filler(r), ...splitText(r, s.text, 2 + Math.floor(r() * 3)), filler(r)] }),
  splitFields: (s, r) => {
    const [before, after] = splitText(r, s.text, 2);
    return { before, mid: filler(r), after };
  },
  splitFieldsNested: (s) => {
    const lines = s.text.split("\n");
    return { a: { lines: lines.slice(0, 1) }, b: { lines: lines.slice(1) } };
  },
  splitNestedArr: (s) => {
    const lines = s.text.split("\n");
    const half = Math.max(1, Math.floor(lines.length / 2));
    return { lines: [lines.slice(0, half), lines.slice(half)] };
  },
  splitWithNonString: (s) => {
    const lines = s.text.split("\n");
    return { lines: [lines[0], 1, ...lines.slice(1)] };
  },
  keyed: (s, r) => ({
    [pick(r, ["password", "token", "secret", "api_key", "credential", "db_password", "accessKey"])]: s.body,
  }),
  keyedSpaced: (s, r) => ({ [pick(r, ["password", "token", "secret"])]: ` ${s.body}\n` }),
  keyValSplit: (s) => ({ env: ["PASSWORD=", s.body] }),
  nameValue: (s) => ({ name: "password", value: s.body }),
  embeddedJson: (s) => ({ payload: JSON.stringify({ x: s.text }) }),
  embeddedJson2: (s) => ({ payload: JSON.stringify({ lines: s.text.split("\n") }) }),
  deep: (s) => {
    let value: unknown = { v: s.text };
    for (let depth = 0; depth < 20; depth += 1) value = { n: value };
    return value;
  },
  repeatedKey: (s) => ({ k: [s.text, s.text] }),
  tabs: (s) => ({ notes: s.text.replace(/ /g, "\t") }),
  crlf: (s) => ({ notes: s.text.replace(/\n/g, "\r\n") }),
  keyIsSecret: (s) => ({ [s.text]: 1 }),
  keyIsSecret2: (s) => ({ map: { [s.text]: "x" } }),
  splitSpace: (s) => {
    const at = s.text.lastIndexOf(" ");
    return at < 0 ? { lines: [s.text] } : { lines: [s.text.slice(0, at), s.text.slice(at)] };
  },
  splitSpace2: (s) => {
    const at = s.text.lastIndexOf(" ");
    return at < 0 ? { lines: [s.text] } : { lines: [s.text.slice(0, at + 1), s.text.slice(at + 1)] };
  },
  splitAtColon: (s) => ({ lines: cutAt(s.text, /[:=]/, true) }),
  keyThenValue: (s) => {
    const at = s.text.search(/[:=]/);
    return at < 0 ? { x: s.text } : { [s.text.slice(0, at)]: s.text.slice(at + 1).trim() };
  },
  prettyLines: (s) => ({ output: s.text.split("\n").map((line, n) => ({ n, line })) }),
  mixedObjArr: (s) => {
    const lines = s.text.split("\n");
    return { steps: [{ out: lines.slice(0, 1).join("\n") }, { out: lines.slice(1).join("\n") }] };
  },
  arrInObj: (s) => {
    const lines = s.text.split("\n");
    return { head: lines[0], rest: lines.slice(1) };
  },
  numericKeysOrder: (s) => {
    const lines = s.text.split("\n");
    return { "2": lines.slice(1).join("\n"), "1": lines[0] };
  },
  // A secret broken by a line break or a tab inside one string.
  wrapInString: (s, r) => {
    if (s.multiline) return { notes: s.text };
    const at = s.text.indexOf(s.body) + 1 + Math.floor(r() * (s.body.length - 1));
    return { notes: `see ${s.text.slice(0, at)}${pick(r, ["\n", "\r\n", "\n  ", "\t"])}${s.text.slice(at)} end` };
  },
  // A value an outer credential key turns down that holds a key and value of its own.
  keyedOuter: (s, r) => ({
    [pick(r, ["aws_secret_access_key", "password", "token", "secret", "api_key", "authorization", "cookie"])]:
      `${pick(r, ["api_key: ", "password=", "token: ", "see ", ""])}${s.text}${pick(r, ["@h/db", "", " end"])}`,
  }),
  // Another token written right after the secret, or right before it.
  concatNext: (s, r) => ({
    notes: `${s.text}${pick(r, TOKEN_SEPARATORS)}${pick(r, Object.values(SECRET_FAMILIES))(r).text}`,
  }),
  concatPrev: (s, r) => ({
    notes: `${pick(r, Object.values(SECRET_FAMILIES))(r).text}${pick(r, TOKEN_SEPARATORS)}${s.text}`,
  }),
  // Records with fields that are not strings between the pieces.
  splitAcrossRecords: (s, r) => ({
    output: splitText(r, s.text, 2 + Math.floor(r() * 3)).map((line, n) => ({ n, line, ok: true })),
  }),
};

export function sentenceAround(secret: SecretSample, random: Random): string {
  return `${filler(random)} ${secret.text} ${filler(random)}`;
}

/** Whether any 8-character window of the body, every 4 characters, is in the text. */
export function leaksBody(text: string, secretBody: string): boolean {
  for (let index = 0; index + 8 <= secretBody.length; index += 4) {
    if (text.includes(secretBody.slice(index, index + 8))) return true;
  }
  return false;
}

/** A JSON document as text a reader sees: its strings decoded, keys included. */
export function decodedDocument(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return text;
  }
  const collect = (node: unknown): string => {
    if (typeof node === "string") return node;
    if (node && typeof node === "object") {
      return Object.entries(node)
        .map(([key, child]) => `${key}\u0001${collect(child)}`)
        .join("\u0002");
    }
    return String(node);
  };
  return `${JSON.stringify(value)}\u0000${collect(value)}`;
}
