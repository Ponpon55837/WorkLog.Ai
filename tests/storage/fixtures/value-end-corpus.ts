// Generated credential-shaped text for the masker's value-boundary checks. Every value is built at run time.
// `value-end-baseline.json` holds what the masker covered in the first 2,000 cases of each seed before values could
// end at a marker or a tag; a later masker must still cover it. That holds on this corpus only, not on any text.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const BEGIN = "-----BEGIN " + "PRIVATE KEY-----";
const END = "-----END " + "PRIVATE KEY-----";

export const BASELINE_SEEDS = [99, 123, 4567];
export const BASELINE_CASES_PER_SEED = 2000;

export function valueEndCases(seed: number, count: number): string[] {
  let state = seed;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  const pick = <T>(items: ReadonlyArray<T>): T => items[Math.floor(next() * items.length)]!;
  const text = (length: number, from = ALPHABET) => Array.from({ length }, () => pick([...from])).join("");
  const pieces: Array<() => string> = [
    () => text(9),
    () => text(12),
    () => text(4),
    () => text(40),
    ...[
      ".",
      "=",
      "/",
      "!",
      "#",
      "</b>",
      "<br>",
      "<b>",
      "<",
      ">",
      "|",
      "。",
      ")",
      "]",
      "\\",
      " ",
      "\n",
      '"',
      "'",
      ",",
    ].map((literal) => () => literal),
    () => `eyJ${text(12)}.${text(12)}.${text(12)}`,
    () => `ghp_${text(36)}`,
    () => `AKIA${text(16, "ABCDEFGH234567")}`,
    () => `${BEGIN}\n${text(8)}\n${END}`,
  ];
  const keys = [
    "password=",
    "password:\n",
    "token: ",
    'password="',
    "password='",
    '"api_key":"',
    "secret=\n  ",
    'token:\n"',
    "aws_secret_access_key=",
    "secretAccessKey: ",
    'secretAccessKey="',
    "Authorization: Bearer ",
    "Cookie: a=",
    "https://h/?token=",
  ];
  return Array.from({ length: count }, () => {
    let value = pick(["", "x ", "<td>"]);
    for (let part = 0, parts = 1 + Number(next() < 0.3); part < parts; part += 1) {
      value += pick(keys);
      for (let piece = 0, many = 1 + Math.floor(next() * 5); piece < many; piece += 1) value += pick(pieces)();
    }
    return value;
  });
}
