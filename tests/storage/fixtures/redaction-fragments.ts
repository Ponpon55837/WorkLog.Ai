/** Fictional pieces that glue into credential-shaped, delimiter-shaped and marker-shaped text; prefixes are joined at runtime. */
const BODY = "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";

export const REDACTION_FRAGMENTS: readonly string[] = [
  `ghp_${BODY}`,
  `${"sk"}-ant-${BODY}`,
  `${"sk"}-${BODY}`,
  `xoxb-${BODY}`,
  `AIza${BODY}`,
  `ya29.${BODY}`,
  `GOCSPX-${BODY}`,
  "AKIA" + "1234567890ABCDEF",
  "ASIA1234567890ABCDEF",
  `${"A".repeat(20)}${"b".repeat(20)}`,
  "aws_secret_access_key",
  `eyJ${"a".repeat(10)}`,
  `.${"b".repeat(10)}`,
  `sk_live_${BODY}`,
  `glpat-${BODY}`,
  `npm_${BODY}`,
  `hf_${BODY}`,
  `SK${"0a".repeat(16)}`,
  `SG.${BODY.slice(0, 16)}`,
  "-----BEGIN PRIVATE KEY-----",
  "-----END PRIVATE KEY-----",
  "-----BEGIN RSA PRIVATE KEY-----",
  "PuTTY-User-Key-File-2:",
  "Private-MAC: 0af3",
  "hooks.slack.com/services/T00/B00/abcdefgh12",
  "://",
  "a://",
  "postgres://user:",
  "u:",
  "@host",
  "@h/",
  "abcdefgh",
  "abcdef",
  "p4ssw0rdX",
  "x9Y8z7W6v5U4",
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "api_key",
  "apikey",
  "accessKey",
  "credentials",
  "authorization",
  "Authorization: Bearer ",
  "bearer ",
  "basic ",
  "cookie",
  "Cookie: ",
  "sid=abc",
  "AccountKey=",
  "SharedAccessSignature=",
  "?key=",
  "&token=",
  "?access_token=",
  "&signature=",
  "=",
  ":",
  " = ",
  ": ",
  "=>",
  '"',
  "'",
  "`",
  '\\"',
  "\\",
  " ",
  "\n",
  "\t",
  ",",
  ";",
  ")",
  "(",
  "}",
  "{",
  "]",
  "[",
  "<",
  ">",
  "/",
  "-",
  "_",
  ".",
  "#",
  "?",
  "&",
  "@",
  "<private>",
  "</private>",
  "<PRIVATE>",
  "[REDACTED:",
  "[REDACTED:environment_secret]",
  "[REDACTED:aws_access_key]",
  "[REDACTED:connection_string_password]",
  "[REDACTED:private_block]",
  "[REDACTED",
  "REDACTED:",
  "${VAR}",
  "{{x}}",
  "$(cmd)",
  "null",
  "true",
  "getToken(session)",
  "process.env.TOKEN",
  "string",
  "changeme",
  "xxxxxxxx",
  "12345678",
  "/home/user",
  "中文",
  "\u3000",
  "，",
];

export const REDACTION_JSON_KEYS: readonly string[] = [
  "password",
  "token",
  "note",
  "secret",
  "apiKey",
  "path",
  "cookie",
  "authorization",
  "outcomes",
  "aws_secret_access_key",
];

/** Small seeded generator so a failure names the seed and replays. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function glueFragments(random: () => number, maxPieces: number): string {
  const count = 1 + Math.floor(random() * maxPieces);
  let text = "";
  for (let index = 0; index < count; index += 1) {
    text += REDACTION_FRAGMENTS[Math.floor(random() * REDACTION_FRAGMENTS.length)]!;
  }
  return text;
}

export function randomJsonValue(random: () => number): unknown {
  const pickKey = () =>
    REDACTION_JSON_KEYS[Math.floor(random() * REDACTION_JSON_KEYS.length)]! + (random() < 0.3 ? "2" : "");
  const mode = random();
  if (mode < 0.5) return Array.from({ length: 1 + Math.floor(random() * 3) }, () => glueFragments(random, 5));
  if (mode < 0.8) {
    return Object.fromEntries(
      Array.from({ length: 1 + Math.floor(random() * 3) }, () => [
        pickKey(),
        random() < 0.2 ? [glueFragments(random, 3)] : glueFragments(random, 4),
      ]),
    );
  }
  return { a: [{ token: glueFragments(random, 3) }, glueFragments(random, 3)], b: glueFragments(random, 3) };
}
