import type { RedactionSummary, SensitiveDataKind } from "@work-intelligence/core";

export interface RedactedText {
  value: string;
  redactions: RedactionSummary;
}

export interface RedactedValue<T> {
  value: T;
  redactions: RedactionSummary;
}

interface SecretRange {
  start: number;
  end: number;
}

/** Every pattern must run in time linear in the input: it runs synchronously over every stored string. */
type Detector = {
  kind: SensitiveDataKind;
  pattern?: RegExp;
  scan?: (text: string) => SecretRange[];
  masksGroup?: boolean;
  accept?: (groups: ReadonlyArray<string | undefined>, next: string) => boolean;
  /** Text the detector cannot match without: it gates the detector, and all of them together gate a value or a document. */
  literal: RegExp;
};

const PRIVATE_TAG = /<(\/?)private>/gi;
const PRIVATE_TAG_TEST = /<\/?private>/i;
const PRIVATE_BLOCK_MARKER = "[REDACTED:private_block]";
const CALLER_NAME_LIMIT = 100;
const SECRET_VALUE_TERMINATOR = /["'\s,;}]/;

const GENERIC_PLACEHOLDERS = new Set([
  "changeme",
  "change-me",
  "example",
  "placeholder",
  "redacted",
  "replace-me",
  "your-secret",
]);

const TYPE_KEYWORDS = new Set([
  "string",
  "str",
  "number",
  "int",
  "integer",
  "float",
  "double",
  "boolean",
  "bool",
  "bigint",
  "symbol",
  "any",
  "unknown",
  "object",
  "never",
  "void",
  "undefined",
  "buffer",
  "bytes",
  "bytearray",
  "uint8array",
]);
const TYPE_MEMBER = `(?:${[...TYPE_KEYWORDS].join("|")})(?:\\[\\])*\\??`;
const TYPE_ANNOTATION = new RegExp(`^${TYPE_MEMBER}(?:\\|(?:${TYPE_MEMBER}|null\\??))*=?$`, "i");

function isIdentifierLike(value: string): boolean {
  const normalized = value.trim();
  return (
    GENERIC_PLACEHOLDERS.has(normalized.toLowerCase()) ||
    /^[0-9a-f]{7,64}$/i.test(normalized) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(normalized)
  );
}

function isAssignedSecretValue(groups: ReadonlyArray<string | undefined>, next: string): boolean {
  const value = groups[1] ?? "";
  return (
    value.length >= 8 &&
    (next === "" || SECRET_VALUE_TERMINATOR.test(next)) &&
    !isIdentifierLike(value) &&
    !TYPE_KEYWORDS.has(value.toLowerCase())
  );
}

interface KeyedRule {
  keyword: string;
  /** Only a 40-character base64 value is an AWS secret access key. */
  exactLength?: number;
  /** A bare number is a count (`max_token: 4096`), not a credential. */
  rejectNumeric?: boolean;
  /** `PWD=/home/user` is the shell's working directory. */
  rejectPath?: boolean;
  /** `db_credentials`, not the setting `withCredentials`. */
  separatedOnly?: boolean;
}

const KEYED_MAX_KEY_LENGTH = 64;
/** Only bounds the text scanner's search for a closing quote; a JSON value's end is known. */
const KEYED_MAX_QUOTED_LENGTH = 1024;
const KEYED_MIN_UNQUOTED_LENGTH = 8;
const KEYED_MIN_QUOTED_LENGTH = 6;
const REDACTED_MARKER_PREFIX = "[REDACTED:";
/** Order matters: the first keyword a key ends with decides (`secretaccesskey` before `accesskey`). */
const KEYED_RULES: readonly KeyedRule[] = [
  { keyword: "secretaccesskey", exactLength: 40 },
  { keyword: "password" },
  { keyword: "passwd" },
  { keyword: "passphrase" },
  { keyword: "pwd", rejectPath: true },
  { keyword: "secretkey" },
  { keyword: "secret" },
  { keyword: "token", rejectNumeric: true },
  { keyword: "apikey" },
  { keyword: "accesskey" },
  { keyword: "credentials", separatedOnly: true },
  { keyword: "credential", separatedOnly: true },
];
/** Every key `keyedRuleFor` accepts contains its keyword, with `_ . -` allowed between the letters. */
const KEYED_KEY_LITERAL = new RegExp(
  KEYED_RULES.map((rule) => rule.keyword)
    .filter((keyword, _, all) => !all.some((other) => other !== keyword && keyword.includes(other)))
    .map((keyword) => [...keyword].join("[_.-]*"))
    .join("|"),
  "i",
);
const KEYED_PLACEHOLDERS = new Set([
  ...GENERIC_PLACEHOLDERS,
  "include",
  "omit",
  "same-origin",
  "required",
  "optional",
  "string",
  "boolean",
  "undefined",
  "password",
  "secret",
  "token",
  "null",
  "nil",
  "none",
  "true",
  "false",
]);
const LEADING_LITERAL = /^(?:true|false|null|nil|undefined|none|[01])(?=[,;)}\]'`]|$)/i;
const BARE_TOKEN_MIN_LENGTH = 12;
const BARE_TOKEN_KEY_LENGTH = 5;
const BARE_TOKEN_LETTERS_ONLY_LENGTH = 24;
const MASKED_FILLER = /^(.)\1+$/;
const DOTTED_IDENTIFIER = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/;
const FUNCTION_CALL = /^[A-Za-z_][\w.]*\(.*\)$/;
const BASE64_SECRET = /^[A-Za-z0-9/+=]+$/;

function isAlphanumericCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isKeySeparatorCode(code: number): boolean {
  return code === 95 || code === 45 || code === 46;
}

function isKeyCharCode(code: number): boolean {
  return isAlphanumericCode(code) || isKeySeparatorCode(code);
}

function isLineSpaceCode(code: number): boolean {
  return code === 32 || code === 9;
}

function isValueEndCode(code: number): boolean {
  return (
    code === 96 ||
    (code >= 0x3000 && code <= 0x303f) ||
    (code >= 0xff01 && code <= 0xff0f) ||
    (code >= 0xff1a && code <= 0xff20)
  );
}

function isQuoteCode(code: number): boolean {
  return code === 34 || code === 39 || code === 96;
}

function keyedRuleFor(text: string, start: number, end: number): KeyedRule | undefined {
  for (const rule of KEYED_RULES) {
    const keyword = rule.keyword;
    let index = end - 1;
    let offset = keyword.length - 1;
    while (offset >= 0 && index >= start) {
      const code = text.charCodeAt(index);
      if (isKeySeparatorCode(code) && offset < keyword.length - 1) {
        index -= 1;
      } else if ((code | 32) === keyword.charCodeAt(offset)) {
        index -= 1;
        offset -= 1;
      } else {
        break;
      }
    }
    if (offset >= 0) continue;
    const first = index + 1;
    if (first === start) return rule;
    const before = text.charCodeAt(first - 1);
    if (!isAlphanumericCode(before)) return rule;
    const code = text.charCodeAt(first);
    if (rule.separatedOnly) continue;
    const isUpper = code >= 65 && code <= 90;
    const beforeIsLowerOrDigit = (before >= 97 && before <= 122) || (before >= 48 && before <= 57);
    if (isUpper && beforeIsLowerOrDigit) return rule;
  }
  return undefined;
}

function looksLikeCredential(value: string): boolean {
  let lower = false;
  let upper = false;
  let digit = false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 32) return false;
    if (code < 32) continue;
    if (code >= 97 && code <= 122) lower = true;
    else if (code >= 65 && code <= 90) upper = true;
    else if (code >= 48 && code <= 57) digit = true;
  }
  return (
    Number(lower) + Number(upper) + Number(digit) >= 2 && (digit || value.length >= BARE_TOKEN_LETTERS_ONLY_LENGTH)
  );
}

const LEADING_MARKERS = /^(?:\[REDACTED:[a-z_]+\])+/;
function isLiteralSecretValue(value: string, minLength: number): boolean {
  // A value led by a marker is judged by what follows it: the marker is masked already, the rest is not.
  const rest = value.replace(LEADING_MARKERS, "");
  if (rest !== value) return isLiteralSecretValue(rest, minLength);
  if (value.length < minLength) return false;
  if (value.startsWith("[REDACTED") || value.startsWith("[[")) return false;
  if (value.startsWith("${") || value.startsWith("{{") || value.startsWith("$(") || value.startsWith("<")) return false;
  return !KEYED_PLACEHOLDERS.has(value.toLowerCase()) && !MASKED_FILLER.test(value);
}

function isAcceptedKeyedValue(value: string, rule: KeyedRule, quoted: boolean, bareJsonToken: boolean): boolean {
  if (!isLiteralSecretValue(value, quoted ? KEYED_MIN_QUOTED_LENGTH : KEYED_MIN_UNQUOTED_LENGTH)) return false;
  if (bareJsonToken && (value.length < BARE_TOKEN_MIN_LENGTH || !looksLikeCredential(value))) return false;
  if (rule.exactLength !== undefined) {
    return value.length === rule.exactLength && BASE64_SECRET.test(value);
  }
  if (quoted) return true;
  if (value.startsWith("$") || value.includes("<") || value.includes(">")) return false;
  if (LEADING_LITERAL.test(value) || TYPE_ANNOTATION.test(value)) return false;
  if (rule.rejectNumeric && /^[0-9]+$/.test(value)) return false;
  if (rule.rejectPath && /^(?:[/~.]|[A-Za-z]:[\\/])/.test(value)) return false;
  return value.length > 128 || (!DOTTED_IDENTIFIER.test(value) && !FUNCTION_CALL.test(value));
}

function readKeyedValue(
  text: string,
  separator: number,
  rule: KeyedRule,
  keyLead: number,
  bareJsonToken: boolean,
): { range?: SecretRange; next: number } {
  const length = text.length;
  let cursor = separator + 1;
  // `=>`
  if (text.charCodeAt(separator) === 61 && text.charCodeAt(cursor) === 62) cursor += 1;
  const spaceLimit = cursor + 16;
  while (cursor < length && cursor < spaceLimit && isLineSpaceCode(text.charCodeAt(cursor))) cursor += 1;
  if (cursor >= length) return { next: length };

  let quote = 0;
  let escaped = false;
  let start = cursor;
  const first = text.charCodeAt(cursor);
  if (first === 92 && isQuoteCode(text.charCodeAt(cursor + 1)) && text.charCodeAt(cursor + 1) !== 96) {
    quote = text.charCodeAt(cursor + 1);
    escaped = true;
    start = cursor + 2;
  } else if (isQuoteCode(first)) {
    quote = first;
    start = cursor + 1;
  }
  if (quote !== 0) {
    const limit = Math.min(length, start + KEYED_MAX_QUOTED_LENGTH);
    for (let index = start; index < limit; index += 1) {
      const code = text.charCodeAt(index);
      if (code === 10 || code === 13) break;
      if (escaped) {
        if (code === 92 && text.charCodeAt(index + 1) === quote) {
          return finishKeyed(text, rule, start, index, true, index + 2, bareJsonToken);
        }
        continue;
      }
      if (code === 92) {
        index += 1;
        continue;
      }
      if (code === quote) return finishKeyed(text, rule, start, index, true, index + 1, bareJsonToken);
    }
  }

  let end = start;
  while (end < length) {
    const code = text.charCodeAt(end);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 34 || code === 92) break;
    if (isValueEndCode(code)) break;
    if ((code === 38 && (keyLead === 63 || keyLead === 38)) || (code === 59 && keyLead === 59)) break;
    end += 1;
  }
  // A `)` belongs to the value when it holds a `(`, so `getToken(session)` stays whole.
  const closesCall = text.slice(start, end).includes("(");
  let trimmed = end;
  while (trimmed > start && ",;)}]'`".includes(text[trimmed - 1]!) && !(closesCall && text[trimmed - 1] === ")")) {
    trimmed -= 1;
  }
  return finishKeyed(text, rule, start, trimmed, false, end, bareJsonToken);
}

function finishKeyed(
  text: string,
  rule: KeyedRule,
  start: number,
  end: number,
  quoted: boolean,
  next: number,
  bareJsonToken: boolean,
): { range?: SecretRange; next: number } {
  if (end > start && isAcceptedKeyedValue(text.slice(start, end), rule, quoted, bareJsonToken)) {
    return { range: { start, end }, next };
  }
  // A quoted value the rule turns down is still text: scanning goes on inside it.
  return { next: quoted ? start : next };
}

function scanKeyedSecrets(text: string): SecretRange[] {
  const ranges: SecretRange[] = [];
  const length = text.length;
  let index = 0;
  while (index < length) {
    const code = text.charCodeAt(index);
    if (code !== 58 && code !== 61) {
      index += 1;
      continue;
    }
    let cursor = index - 1;
    let spaces = 0;
    while (cursor >= 0 && spaces < 4 && isLineSpaceCode(text.charCodeAt(cursor))) {
      cursor -= 1;
      spaces += 1;
    }
    let keyQuoted = false;
    if (cursor >= 0 && isQuoteCode(text.charCodeAt(cursor))) {
      if (spaces > 0) {
        const after = text.charCodeAt(index + 1);
        if (!(Number.isNaN(after) || isLineSpaceCode(after) || isQuoteCode(after) || after === 92 || after === 62)) {
          index += 1;
          continue;
        }
      }
      keyQuoted = true;
      cursor -= 1;
      // `\"key\":` inside an escaped JSON string.
      if (cursor >= 0 && text.charCodeAt(cursor) === 92) cursor -= 1;
    }
    const keyEnd = cursor + 1;
    while (cursor >= 0 && keyEnd - cursor <= KEYED_MAX_KEY_LENGTH && isKeyCharCode(text.charCodeAt(cursor))) {
      cursor -= 1;
    }
    const keyStart = cursor + 1;
    const rule = keyStart < keyEnd ? keyedRuleFor(text, keyStart, keyEnd) : undefined;
    if (!rule) {
      index += 1;
      continue;
    }
    const bareJsonToken = keyQuoted && keyEnd - keyStart === BARE_TOKEN_KEY_LENGTH && rule.keyword === "token";
    const read = readKeyedValue(text, index, rule, keyStart > 0 ? text.charCodeAt(keyStart - 1) : 0, bareJsonToken);
    if (read.range) ranges.push(read.range);
    index = Math.max(read.next, index + 1);
  }
  return ranges;
}

const DETECTORS: readonly Detector[] = [
  {
    kind: "private_key",
    pattern:
      /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP) )?PRIVATE KEY(?: BLOCK)?-----(?=([\s\S]+?-----END (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP) )?PRIVATE KEY(?: BLOCK)?-----)|([\s\S]*))\1\2/gi,
    accept: (groups) => groups[0] !== undefined,
    literal: /-----BEGIN /i,
  },
  {
    kind: "private_key",
    pattern: /PuTTY-User-Key-File-[23]:(?=([\s\S]+?Private-MAC:[ \t]*[0-9A-Fa-f]*)|([\s\S]*))\1\2/g,
    accept: (groups) => groups[0] !== undefined,
    literal: /PuTTY-User-Key-File-/,
  },
  {
    kind: "github_token",
    pattern: /(?<![A-Za-z0-9_])(?:github_pat_[A-Za-z0-9_]{50,255}|gh[pousr]_[A-Za-z0-9]{36,255})(?![A-Za-z0-9_])/g,
    literal: /github_pat_|gh[pousr]_/,
  },
  {
    kind: "anthropic_token",
    pattern: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9_-])/g,
    literal: /sk-ant-/,
  },
  {
    kind: "openai_token",
    pattern: /(?<![A-Za-z0-9_-])sk-(?!ant-)[A-Za-z0-9_-]{20,255}(?![A-Za-z0-9_-])/g,
    literal: /sk-/,
  },
  {
    kind: "slack_token",
    // `-` may precede the prefix and is part of the body, so `xoxb-xoxb-…` starts a candidate at every prefix; the
    // atomic body scans each one at most 255 characters once instead of also backtracking through it.
    pattern: /(?<![A-Za-z0-9_])xox[abprs]-(?=([A-Za-z0-9-]{20,255}))\1(?![A-Za-z0-9_-])/g,
    literal: /xox/,
  },
  {
    kind: "slack_token",
    pattern: /(?<![A-Za-z0-9_])xapp-[0-9]-(?=([A-Za-z0-9-]{20,255}))\1(?![A-Za-z0-9_-])/g,
    literal: /xapp-/,
  },
  {
    kind: "slack_token",
    pattern: /(hooks\.slack\.com\/services\/)(T[A-Z0-9]{2,32}\/B[A-Z0-9]{2,32}\/[A-Za-z0-9]{8,64})(?![A-Za-z0-9])/g,
    masksGroup: true,
    literal: /hooks\.slack\.com/,
  },
  {
    kind: "google_api_key",
    // `-AIza-AIza…` starts a candidate at every prefix, so the body is taken atomically.
    pattern: /(?<![A-Za-z0-9_])AIza(?=([A-Za-z0-9_-]{30,100}))\1(?![A-Za-z0-9_-])/g,
    literal: /AIza/,
  },
  {
    kind: "google_api_key",
    pattern:
      /(?<![A-Za-z0-9_])(?:ya29\.(?=([A-Za-z0-9_-]{20,500}))\1|GOCSPX-(?=([A-Za-z0-9_-]{20,100}))\2)(?![A-Za-z0-9_-])/g,
    literal: /ya29\.|GOCSPX-/,
  },
  {
    kind: "aws_access_key",
    // `_` may touch the id: an underscore is a separator in names, not part of the key.
    pattern: /(?<![A-Za-z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g,
    literal: /AKIA|ASIA/,
  },
  {
    kind: "aws_secret_key",
    pattern: /((?<![A-Za-z0-9])aws_secret_access_key["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})(?=["'\s,;}]|$)/gi,
    masksGroup: true,
    literal: /aws_secret_access_key/i,
  },
  {
    kind: "aws_secret_key",
    // Only this position makes a bare 40-character string an AWS secret; a lone one is often a git SHA.
    pattern: /(\[REDACTED:aws_access_key\]["']?[ \t\r\n"',:;=]{1,8})([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/g,
    masksGroup: true,
    literal: /\[REDACTED:aws_access_key\]/,
  },
  {
    kind: "connection_string_password",
    pattern:
      /(?<![A-Za-z0-9+.-])([0-9+.-]*[A-Za-z][A-Za-z0-9+.-]*:\/\/[^:\s/@]*:)([^\s"'?#]{8,256}?)(@[^\s@/?#"'<>]+)(?![^\s/?#"'<>])/g,
    masksGroup: true,
    // `http://localhost:3000/user@example.com` is a port and a path, not a password.
    accept: (groups) => !/^[0-9]{1,5}\//.test(groups[1] ?? ""),
    literal: /:\/\//,
  },
  {
    kind: "connection_string_password",
    pattern: /(?<![A-Za-z0-9+.-])([0-9+.-]*[A-Za-z][A-Za-z0-9+.-]*:\/\/[^:\s/@]+:)([^\s/@]{8,})(@[^\s/]+)/g,
    masksGroup: true,
    literal: /:\/\//,
  },
  {
    kind: "jwt",
    pattern: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
    literal: /eyJ/,
  },
  {
    kind: "environment_secret",
    pattern:
      /(?<![A-Za-z0-9_])(?:(?:sk|rk)_(?:live|test)_(?=([A-Za-z0-9]{16,255}))\1|glpat-(?=([A-Za-z0-9_-]{20,255}))\2|npm_[A-Za-z0-9]{36}|SG\.(?=([A-Za-z0-9_-]{16,255}))\3\.(?=([A-Za-z0-9_-]{16,255}))\4|hf_(?=([A-Za-z0-9]{30,255}))\5|SK[0-9a-f]{32})(?![A-Za-z0-9_-])/g,
    literal: /sk_live_|sk_test_|rk_live_|rk_test_|glpat-|npm_|SG\.|hf_|SK[0-9a-f]{32}/,
  },
  {
    kind: "environment_secret",
    pattern:
      /((?<![A-Za-z0-9])authorization["']?[ \t]{0,3}[:=][ \t]{0,3}["']?(?:bearer|basic|token|digest|negotiate)[ \t]{1,4})([^\s"'\\]+)/gi,
    masksGroup: true,
    accept: (groups) => isLiteralSecretValue(groups[1] ?? "", 8) && !(groups[1] ?? "").startsWith("$"),
    literal: /authorization/i,
  },
  {
    kind: "environment_secret",
    pattern: /((?<![A-Za-z0-9])cookie["']?[ \t]{0,3}:[ \t]{0,3}["']?)([^\r\n"']+)/gi,
    masksGroup: true,
    accept: (groups) => {
      const value = groups[1] ?? "";
      return value.includes("=") && !value.startsWith("$");
    },
    literal: /cookie/i,
  },
  {
    kind: "environment_secret",
    // The value run is taken atomically and checked by `accept`, so `token=token=…` is not re-scanned from every keyword.
    pattern: /(\b(?:api[_-]?key|secret|token|password)\b\s*[:=]\s*["']?)(?=([A-Za-z0-9_./+=:-]*))\2/gi,
    masksGroup: true,
    accept: isAssignedSecretValue,
    literal: /api[_-]?key|secret|token|password/i,
  },
  {
    kind: "environment_secret",
    pattern:
      /([?&](?:access_token|refresh_token|id_token|api[_-]?key|key|token|secret|client_secret|password|x-amz-signature|x-amz-security-token|signature)=)([^&\s"'#<>]{8,})/gi,
    accept: (groups) => isLiteralSecretValue(groups[1] ?? "", 8),
    masksGroup: true,
    literal:
      /[?&](?:access_token|refresh_token|id_token|api[_-]?key|key|token|secret|client_secret|password|x-amz-signature|x-amz-security-token|signature)=/i,
  },
  {
    kind: "environment_secret",
    pattern:
      /((?<![A-Za-z0-9])(?:AccountKey|SharedAccessKey|SharedAccessSignature|PrimaryKey|SecondaryKey)[ \t]?=[ \t]?)([^;\s"'<>]{8,})/gi,
    accept: (groups) => isLiteralSecretValue(groups[1] ?? "", 8),
    masksGroup: true,
    literal: /accountkey|sharedaccess|primarykey|secondarykey/i,
  },
  {
    kind: "environment_secret",
    scan: scanKeyedSecrets,
    literal: KEYED_KEY_LITERAL,
  },
];

function unionOf(literals: readonly RegExp[], flags: string): RegExp {
  return new RegExp([...new Set(literals.map((literal) => literal.source))].join("|"), flags);
}
const DETECTOR_LITERALS = DETECTORS.map((detector) => detector.literal);
const ANY_LITERAL_IGNORING_CASE = unionOf(
  DETECTOR_LITERALS.filter((literal) => literal.flags.includes("i")),
  "i",
);
const ANY_LITERAL_MATCHING_CASE = unionOf(
  DETECTOR_LITERALS.filter((literal) => !literal.flags.includes("i")),
  "",
);
/** False only when no detector can match; built from the detectors' own literals so the two never disagree. */
function mayContainSecret(text: string): boolean {
  return ANY_LITERAL_IGNORING_CASE.test(text) || ANY_LITERAL_MATCHING_CASE.test(text);
}

function emptyRedactions(): RedactionSummary {
  return { total: 0, byKind: {} };
}

function addRedaction(summary: RedactionSummary, kind: SensitiveDataKind): void {
  summary.total += 1;
  summary.byKind[kind] = (summary.byKind[kind] ?? 0) + 1;
}

/** An unclosed opening tag and a stray closing tag stay as written: records often name the tag itself. */
function redactPrivateBlocks(input: string, redactions: RedactionSummary): string {
  if (!input.includes("<")) {
    return input;
  }
  const opens: number[] = [];
  const blocks: Array<{ start: number; end: number }> = [];
  for (const match of input.matchAll(PRIVATE_TAG)) {
    if (match[1] !== "/") {
      opens.push(match.index);
      continue;
    }
    const start = opens.pop();
    if (start === undefined) {
      continue;
    }
    while (blocks.length > 0 && blocks[blocks.length - 1]!.start > start) {
      blocks.pop();
    }
    blocks.push({ start, end: match.index + match[0].length });
  }
  if (blocks.length === 0) {
    return input;
  }
  let output = "";
  let cursor = 0;
  for (const block of blocks) {
    output += input.slice(cursor, block.start) + PRIVATE_BLOCK_MARKER;
    addRedaction(redactions, "private_block");
    cursor = block.end;
  }
  return output + input.slice(cursor);
}

export function countUnclosedPrivateTags(input: string): number {
  if (!input.includes("<")) {
    return 0;
  }
  let open = 0;
  for (const match of input.matchAll(PRIVATE_TAG)) {
    if (match[1] !== "/") {
      open += 1;
    } else if (open > 0) {
      open -= 1;
    }
  }
  return open;
}

function combineRedactions(target: RedactionSummary, source: RedactionSummary): void {
  target.total += source.total;
  for (const [kind, count] of Object.entries(source.byKind) as Array<[SensitiveDataKind, number]>) {
    target.byKind[kind] = (target.byKind[kind] ?? 0) + count;
  }
}

/** Call it on the full text before any length cut, so a block straddling the cut is still removed. */
export function redactPrivateBlocksText(input: string): RedactedText {
  const redactions = emptyRedactions();
  return { value: redactPrivateBlocks(input, redactions), redactions };
}

const MARKER = /\[REDACTED:[a-z_]+\]/g;
function markerSpans(text: string): SecretRange[] {
  if (!text.includes(REDACTED_MARKER_PREFIX)) return [];
  const spans: SecretRange[] = [];
  for (const m of text.matchAll(MARKER)) spans.push({ start: m.index, end: m.index + m[0].length });
  return spans;
}

/** What one detector finds in `text`, in order. */
function detectorRanges(detector: Detector, text: string): SecretRange[] {
  if (detector.scan) return detector.scan(text);
  const found: SecretRange[] = [];
  for (const match of text.matchAll(detector.pattern!)) {
    const groups = match.slice(1) as Array<string | undefined>;
    if (detector.accept && !detector.accept(groups, text.charAt(match.index + match[0].length))) continue;
    if (!detector.masksGroup) {
      found.push({ start: match.index, end: match.index + match[0].length });
    } else {
      const from = match.index + (groups[0] ?? "").length;
      found.push({ start: from, end: from + (groups[1] ?? "").length });
    }
  }
  return found;
}

/** Whether a key's rule takes the whole value under it, as the text scanner judges `"key":"value"`. */
function keyedWhole(key: string, value: string): boolean {
  let start = key.length;
  while (start > 0 && key.length - start < KEYED_MAX_KEY_LENGTH && isKeyCharCode(key.charCodeAt(start - 1))) start -= 1;
  if (start === key.length) return false;
  const run = key.slice(start).toLowerCase();
  const word = (name: string) =>
    run.endsWith(name) &&
    (run.length === name.length || !isAlphanumericCode(run.charCodeAt(run.length - name.length - 1)));
  // A cookie header holds every cookie it sends, on one line or several.
  if (word("cookie") && value.includes("=") && !value.startsWith("$")) return true;
  const rule = keyedRuleFor(key, start, key.length);
  if (!rule) return false;
  const bare = key.length - start === BARE_TOKEN_KEY_LENGTH && rule.keyword === "token";
  // Without the newline a value read from a file often ends with, which would otherwise make a token look like prose.
  const trimmed = value.trimEnd();
  return (
    isAcceptedKeyedValue(value, rule, true, bare) ||
    (trimmed !== value && isAcceptedKeyedValue(trimmed, rule, true, bare))
  );
}
const COOKIE_KEY = /cookie/i;
function mayBeKeyed(key: string): boolean {
  return KEYED_KEY_LITERAL.test(key) || COOKIE_KEY.test(key);
}

// eslint-disable-next-line no-control-regex -- the characters JSON text escapes
const NEEDS_ESCAPE = /[\u0000-\u001f"\\\ud800-\udfff]/;
/** A string as JSON text writes it, without the quotes. */
function escaped(value: string): string {
  return NEEDS_ESCAPE.test(value) ? JSON.stringify(value).slice(1, -1) : value;
}
/** No detector literal holds a character JSON escapes, so a literal in a string is also in its escaped form. */
function mayHoldSecret(value: string): boolean {
  return mayContainSecret(escaped(value)) || PRIVATE_TAG_TEST.test(value);
}

/**
 * One document: one stored field. Its strings, keys and values alike, in document order, and the glue between them as
 * the JSON text reads (`glue[i]` comes before string `i`, the last entry after the last string). A text field is one
 * string and no glue.
 */
interface StreamInput {
  glue?: readonly string[];
  texts: readonly string[];
  /** The key a value sits under; none for a key, a list item or a lone string. */
  keyOf: ReadonlyArray<string | undefined>;
  /**
   * A key, or a value its schema calls a name (an id, an enum value, a time, a section heading): something code
   * matches on rather than text a person wrote. A range that only passes over a name leaves it as it is.
   */
  named: readonly boolean[];
  /** Longest a text field may be, for the few that have a limit. */
  limitOf?: ReadonlyArray<number | undefined>;
  /** How the JSON text wrote each string, so an unchanged string is matched as written. */
  raw?: readonly string[];
}

interface Piece {
  start: number;
  end: number;
  kind: SensitiveDataKind;
}
/** In order, overlapping pieces merged; pieces lie inside one string each, so only pieces of one string overlap. */
function mergePieces(pieces: Piece[]): Piece[] {
  for (let index = 1; index < pieces.length; index += 1) {
    if (pieces[index]!.start < pieces[index - 1]!.start) {
      pieces.sort((a, b) => a.start - b.start);
      break;
    }
  }
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const last = merged[merged.length - 1];
    if (last && piece.start < last.end) last.end = Math.max(last.end, piece.end);
    else merged.push(piece);
  }
  return merged;
}

const ONE_MARKER = /^\[REDACTED:[a-z_]+\]$/;
/** From this round on, in a value that still changes, every run of non-space characters holding a marker is masked. */
const WIDEN_ROUND = 4;
/** In this round every value is masked whole, after which nothing is left to change. */
const LAST_ROUND = 8;
/** No detector matches across white space, so a run of non-space characters is the most one match can grow over. */
const NON_SPACE_RUN = /\S+/g;

function lastMarkerKind(value: string): SensitiveDataKind {
  let kind: SensitiveDataKind = "environment_secret";
  for (const span of markerSpans(value)) {
    kind = value.slice(span.start + REDACTED_MARKER_PREFIX.length, span.end - 1) as SensitiveDataKind;
  }
  return kind;
}

/** Where escape sequences start in a segment of JSON text, in order. */
function escapeStarts(body: string): number[] {
  const starts: number[] = [];
  for (let index = body.indexOf("\\"); index !== -1; index = body.indexOf("\\", index)) {
    starts.push(index);
    index += body.charCodeAt(index + 1) === 117 ? 6 : 2;
  }
  return starts;
}

/**
 * Masks one document. Every round lays its strings out twice and runs every detector over each layout: first each
 * string decoded and closed off from the next by `"\n"`, then the document as its JSON text reads. What a detector
 * finds is cut back to the strings it covers: glue is never changed, a key a range only passes over keeps its name, a
 * marker and an escape are units, and each piece becomes one marker. Rounds run until nothing changes; the count is
 * read from the output at the end. Returns undefined when nothing changed.
 */
function maskStream(input: StreamInput): { texts: string[]; redactions: RedactionSummary } | undefined {
  const { glue, named, keyOf, limitOf, raw } = input;
  const count = input.texts.length;
  if (count === 0) return undefined;
  const cur = input.texts.slice();
  const starts: number[] = new Array<number>(count);
  const lens: number[] = new Array<number>(count);
  let text = "";
  let docView = false;
  /** Whether the strings in the text read as they do decoded. */
  let sameStrings = true;
  let spans: SecretRange[] | undefined;
  let escapes = new Map<number, number[]>();
  /** Pieces applied so far. */
  let applied = 0;
  const dirty = new Set<number>();
  /** Per string, which of its markers this run made; a string not listed holds only markers that came with the input. */
  const made = new Map<number, boolean[]>();

  const lay = (doc: boolean): void => {
    docView = doc;
    let next = doc ? glue![0]! : glue ? '"' : "";
    sameStrings = true;
    for (let seg = 0; seg < count; seg += 1) {
      const value = cur[seg]!;
      const asWritten =
        doc &&
        raw &&
        value === input.texts[seg] &&
        !(raw[seg]!.includes("\\") && value.includes(REDACTED_MARKER_PREFIX));
      const body = !doc ? value : asWritten ? raw[seg]! : escaped(value);
      if (body !== value) sameStrings = false;
      starts[seg] = next.length;
      lens[seg] = body.length;
      next += body + (doc ? glue![seg + 1]! : seg + 1 < count ? '"\n"' : glue ? '"' : "");
    }
    text = next;
    spans = undefined;
    escapes = new Map();
  };
  /** Reads the strings back from the text after it changed. */
  const settle = (): void => {
    for (const seg of dirty) {
      const body = text.slice(starts[seg]!, starts[seg]! + lens[seg]!);
      cur[seg] = docView && body.includes("\\") ? (JSON.parse(`"${body}"`) as string) : body;
    }
    dirty.clear();
  };
  const markers = (): SecretRange[] => (spans ??= markerSpans(text));
  const segmentAt = (offset: number): number => {
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  /** Widens `[start, end)` inside segment `seg` of the JSON text to whole escape sequences. */
  const wholeEscapes = (seg: number, start: number, end: number): SecretRange => {
    const segStart = starts[seg]!;
    let list = escapes.get(seg);
    if (!list) {
      list = escapeStarts(text.slice(segStart, segStart + lens[seg]!));
      escapes.set(seg, list);
    }
    const widen = (offset: number, toEnd: boolean): number => {
      // The last escape starting before `offset`.
      let low = 0;
      let high = list.length - 1;
      let found = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (segStart + list[mid]! < offset) {
          found = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      if (found === -1) return offset;
      const from = segStart + list[found]!;
      const to = from + (text.charCodeAt(from + 1) === 117 ? 6 : 2);
      return offset < to ? (toEnd ? to : from) : offset;
    };
    return { start: widen(start, false), end: widen(end, true) };
  };
  /** Cuts ranges back to the strings they cover, as pieces in order. */
  const cut = (ranges: SecretRange[], kind: SensitiveDataKind): Piece[] => {
    const pieces: Piece[] = [];
    if (ranges.length === 0) return pieces;
    const all = markers();
    let span = 0;
    for (const range of ranges) {
      for (let seg = segmentAt(range.start); seg < count && starts[seg]! < range.end; seg += 1) {
        const segStart = starts[seg]!;
        const segEnd = segStart + lens[seg]!;
        let start = Math.max(range.start, segStart);
        let end = Math.min(range.end, segEnd);
        if (end <= start) continue;
        // A name the range only passes over is left as it is.
        if (named[seg] && range.start < segStart && range.end > segEnd) continue;
        if (docView) ({ start, end } = wholeEscapes(seg, start, end));
        while (span > 0 && all[span - 1]!.end > start) span -= 1;
        while (span < all.length && all[span]!.end <= start) span += 1;
        let covered = 0;
        for (let at = span; at < all.length && all[at]!.start < end; at += 1) {
          const marker = all[at]!;
          if (marker.start < start) start = marker.start;
          if (marker.end > end) end = marker.end;
          covered += marker.end - marker.start;
        }
        // A piece of nothing but markers hides nothing new.
        if (end - start > covered) pieces.push({ start, end, kind });
      }
    }
    return mergePieces(pieces);
  };
  /** Every piece becomes one new marker; a piece lies inside one string. */
  const apply = (pieces: readonly Piece[]): void => {
    if (pieces.length === 0) return;
    applied += pieces.length;
    const all = markers();
    let span = 0;
    let output = "";
    let cursor = 0;
    let delta = 0;
    let at = 0;
    for (let seg = segmentAt(pieces[0]!.start); seg < count; seg += 1) {
      const start = starts[seg]!;
      const end = start + lens[seg]!;
      starts[seg] = start + delta;
      if (at === pieces.length) {
        if (delta === 0) break;
        continue;
      }
      if (pieces[at]!.start >= end) continue;
      dirty.add(seg);
      escapes.delete(seg);
      while (span < all.length && all[span]!.start < start) span += 1;
      const was = made.get(seg);
      const now: boolean[] = [];
      let ordinal = 0;
      for (; at < pieces.length && pieces[at]!.start < end; at += 1) {
        const piece = pieces[at]!;
        for (; span < all.length && all[span]!.start < piece.start; span += 1, ordinal += 1) {
          now.push(was?.[ordinal] ?? false);
        }
        // Markers the piece swallows are gone.
        for (; span < all.length && all[span]!.start < piece.end; span += 1) ordinal += 1;
        now.push(true);
        const marker = `[REDACTED:${piece.kind}]`;
        output += text.slice(cursor, piece.start) + marker;
        const change = marker.length - (piece.end - piece.start);
        lens[seg] = lens[seg]! + change;
        delta += change;
        cursor = piece.end;
      }
      for (; span < all.length && all[span]!.start < end; span += 1, ordinal += 1) now.push(was?.[ordinal] ?? false);
      made.set(seg, now);
    }
    text = output + text.slice(cursor);
    spans = undefined;
  };
  /**
   * Runs every detector whose literal is in the text. `known` holds which literals an earlier layout of the same,
   * unchanged strings held: no literal spans a quote, so the glue cannot hold or join one.
   */
  const sweep = (known?: readonly boolean[]): boolean[] => {
    const found: boolean[] = [];
    if (known ? known[DETECTORS.length] : PRIVATE_TAG_TEST.test(text)) {
      found[DETECTORS.length] = true;
      // A private block pairs inside one string.
      const blocks: SecretRange[] = [];
      let opens: number[] = [];
      let seg = 0;
      for (const match of text.matchAll(PRIVATE_TAG)) {
        let at = seg;
        while (at + 1 < count && starts[at + 1]! <= match.index) at += 1;
        if (at !== seg) {
          seg = at;
          opens = [];
        }
        if (match[1] !== "/") {
          opens.push(match.index);
          continue;
        }
        const start = opens.pop();
        if (start === undefined) continue;
        while (blocks.length > 0 && blocks[blocks.length - 1]!.start > start) blocks.pop();
        blocks.push({ start, end: match.index + match[0].length });
      }
      apply(cut(blocks, "private_block"));
    }
    DETECTORS.forEach((detector, index) => {
      found[index] = known ? known[index]! : detector.literal.test(text);
      if (found[index]) apply(cut(detectorRanges(detector, text), detector.kind));
    });
    return found;
  };

  const keyed: number[] = [];
  for (let seg = 0; seg < count; seg += 1) {
    const key = keyOf[seg];
    if (key !== undefined && mayBeKeyed(key)) keyed.push(seg);
  }
  for (let round = 1; ; round += 1) {
    const appliedBefore = applied;
    const before = round >= WIDEN_ROUND ? cur.slice() : undefined;
    // The key's rule judges the value as the round found it, and is applied after the content rules, so a value that
    // is one known secret keeps that secret's kind.
    const whole = new Set<number>();
    for (const seg of keyed) if (keyedWhole(keyOf[seg]!, cur[seg]!)) whole.add(seg);
    if (round === 1 || docView) lay(false);
    const appliedBeforeSweep = applied;
    const literals = sweep();
    settle();
    if (glue) {
      lay(true);
      sweep(applied === appliedBeforeSweep && sameStrings ? literals : undefined);
      settle();
      lay(false);
    }
    const pieces: Piece[] = [];
    for (let seg = 0; seg < count; seg += 1) {
      const value = cur[seg]!;
      const all = { start: starts[seg]!, end: starts[seg]! + lens[seg]! };
      const limit = limitOf?.[seg];
      if (value === "" || ONE_MARKER.test(value)) continue;
      if (round >= LAST_ROUND && (!named[seg] || value !== before![seg])) {
        pieces.push({ ...all, kind: lastMarkerKind(value) });
      } else if (whole.has(seg)) {
        pieces.push({ ...all, kind: "environment_secret" });
      } else if (before && !named[seg] && value !== before[seg]) {
        // Past the cap, in a value that still changes, every run of non-space characters holding a marker becomes one
        // marker: a marker can then no longer grow by a match inside its run, and the words around the run stay.
        const found = markerSpans(value);
        let at = 0;
        for (const run of value.matchAll(NON_SPACE_RUN)) {
          const end = run.index + run[0].length;
          while (at < found.length && found[at]!.end <= run.index) at += 1;
          if (at === found.length) break;
          if (found[at]!.start >= end || ONE_MARKER.test(run[0])) continue;
          let kind: SensitiveDataKind = "environment_secret";
          for (let next = at; next < found.length && found[next]!.start < end; next += 1) {
            kind = value.slice(
              found[next]!.start + REDACTED_MARKER_PREFIX.length,
              found[next]!.end - 1,
            ) as SensitiveDataKind;
          }
          pieces.push({ start: all.start + run.index, end: all.start + end, kind });
        }
      } else if (limit !== undefined && value.length > limit) {
        // The tail becomes one marker, so the value fits; the next round sees what is left.
        const kind = lastMarkerKind(value);
        let from = Math.max(0, limit - `[REDACTED:${kind}]`.length);
        for (const span of markerSpans(value)) if (span.start < from && span.end > from) from = span.start;
        // A surrogate pair is one character: the cut never leaves half of one before the marker.
        const code = value.charCodeAt(from - 1);
        if (code >= 0xd800 && code <= 0xdbff) from -= 1;
        pieces.push({ start: all.start + from, end: all.end, kind });
      }
    }
    apply(pieces);
    settle();
    if (applied === appliedBefore) break;
  }
  if (applied === 0) return undefined;
  const redactions = emptyRedactions();
  for (const [seg, flags] of made) {
    const value = cur[seg]!;
    const found = markerSpans(value);
    flags.forEach((fresh, ordinal) => {
      if (!fresh) return;
      const marker = found[ordinal];
      if (!marker) return;
      addRedaction(
        redactions,
        value.slice(marker.start + REDACTED_MARKER_PREFIX.length, marker.end - 1) as SensitiveDataKind,
      );
    });
  }
  return { texts: cur, redactions };
}

/**
 * A text field: one string, matched as it reads. With a `limit`, a value masking makes longer has its tail turned into
 * one marker, so it fits.
 */
export function redactText(input: string, limit?: number): RedactedText {
  if (!mayContainSecret(input) && !PRIVATE_TAG_TEST.test(input)) return { value: input, redactions: emptyRedactions() };
  const result = maskStream({
    texts: [input],
    keyOf: [undefined],
    named: [false],
    ...(limit === undefined ? {} : { limitOf: [limit] }),
  });
  return result
    ? { value: result.texts[0]!, redactions: result.redactions }
    : { value: input, redactions: emptyRedactions() };
}

/**
 * The name a caller gives itself or its model, as stored. It is masked before it is cut, so the cut never leaves part
 * of a match behind. A lookup by name passes through here too.
 */
export function redactCallerName(name: string | null | undefined): RedactedText | undefined {
  const given = name?.trim();
  if (!given) return undefined;
  const masked = redactText(given, CALLER_NAME_LIMIT);
  return { value: masked.value.slice(0, CALLER_NAME_LIMIT), redactions: masked.redactions };
}

/**
 * Which strings of a stored JSON document are names, by position: `props` for an object's keys, `item` for a list's
 * items. A value is a name when `names` accepts it; anything the shape does not reach is text.
 */
export interface StoredShape {
  readonly props?: ReadonlyMap<string, StoredShape>;
  readonly item?: StoredShape;
  readonly names?: (value: string) => boolean;
}

/** Own data property: a JSON key such as "__proto__" must not change the prototype. */
function assignChild(target: unknown, key: string | number, value: unknown): void {
  Object.defineProperty(target as object, key, { value, enumerable: true, writable: true, configurable: true });
}

/**
 * `input` is one document, one stored field, laid out as `JSON.stringify` would write it; a string is a JSON string
 * document. Walks with an explicit stack, so a deeply nested value cannot overflow the call stack. `shape` is the stored
 * field's: the strings it names are left as they are when a range only passes over them.
 */
export function redactValue<T>(input: T, shape?: StoredShape): RedactedValue<T> {
  const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;
  if (typeof input === "string") {
    if (!mayHoldSecret(input)) return { value: input, redactions: emptyRedactions() };
    const result = maskStream({ glue: ['"', '"'], texts: [input], keyOf: [undefined], named: [false] });
    return result
      ? { value: result.texts[0] as T, redactions: result.redactions }
      : { value: input, redactions: emptyRedactions() };
  }
  if (!isContainer(input)) return { value: input, redactions: emptyRedactions() };
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(input);
  } catch {
    serialized = undefined;
  }
  // The JSON text holds every literal either layout could: no literal holds a character JSON escapes. A value whose
  // JSON text another `toJSON` writes is laid out in full.
  const literal = serialized === undefined || mayContainSecret(serialized) || PRIVATE_TAG_TEST.test(serialized);
  return walkValue(input, literal, shape) ?? walkValue(input, true, shape)!;
}

/**
 * Copies a value and, when `lay` is set, lays its strings out as one document and masks it. Without `lay`, returns
 * undefined on meeting a `toJSON` method, whose JSON text is not what the copy holds.
 */
function walkValue<T>(input: T & object, lay: boolean, shape: StoredShape | undefined): RedactedValue<T> | undefined {
  const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;
  const glue: string[] = [];
  const texts: string[] = [];
  const keyOf: Array<string | undefined> = [];
  const isKey: boolean[] = [];
  const named: boolean[] = [];
  /** Where each string was copied to, so a masked one can be put in its place. */
  const slotOf: object[] = [];
  const slotKey: Array<string | number> = [];
  let buffer = "";
  const segment = (
    value: string,
    target: object,
    key: string | number,
    under: string | undefined,
    asKey: boolean,
    at?: StoredShape,
  ) => {
    if (!lay) return;
    glue.push(buffer + '"');
    buffer = '"';
    texts.push(value);
    keyOf.push(under);
    isKey.push(asKey);
    named.push(asKey || at?.names?.(value) === true);
    slotOf.push(target);
    slotKey.push(key);
  };
  interface Frame {
    source: object;
    target: object;
    keys: ReadonlyArray<string | number>;
    index: number;
    array: boolean;
    wrote: boolean;
    shape: StoredShape | undefined;
  }
  const write = (text: string) => {
    if (lay) buffer += text;
  };
  const open = (source: object, at: StoredShape | undefined): Frame => {
    const array = Array.isArray(source);
    write(array ? "[" : "{");
    return {
      source,
      target: array ? new Array<unknown>((source as unknown[]).length) : {},
      keys: array ? Array.from((source as unknown[]).keys()) : Object.keys(source),
      index: 0,
      array,
      wrote: false,
      shape: at,
    };
  };
  const omitted = (value: unknown): boolean =>
    value === undefined || typeof value === "function" || typeof value === "symbol";
  const hasToJson = (value: object) => typeof (value as { toJSON?: unknown }).toJSON === "function";
  if (!lay && hasToJson(input)) return undefined;
  const root = open(input, shape);
  const frames: Frame[] = [root];
  const ancestors = new Set<object>([input]);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    if (frame.index === frame.keys.length) {
      write(frame.array ? "]" : "}");
      ancestors.delete(frame.source);
      frames.pop();
      continue;
    }
    const key = frame.keys[frame.index]!;
    const child = (frame.source as Record<string | number, unknown>)[key];
    frame.index += 1;
    const at = frame.array ? frame.shape?.item : frame.shape?.props?.get(key as string);
    if (frame.wrote && (frame.array || !omitted(child))) write(",");
    if (frame.array || !omitted(child)) frame.wrote = true;
    if (!frame.array) {
      // JSON leaves the property out.
      if (omitted(child)) {
        assignChild(frame.target, key, child);
        continue;
      }
      segment(key as string, frame.target, key, undefined, true);
      write(":");
    }
    if (typeof child === "string") {
      assignChild(frame.target, key, child);
      segment(child, frame.target, key, frame.array ? undefined : (key as string), false, at);
    } else if (isContainer(child)) {
      if (ancestors.has(child)) throw new TypeError("Cannot redact a circular value.");
      if (!lay && hasToJson(child)) return undefined;
      ancestors.add(child);
      const created = open(child, at);
      assignChild(frame.target, key, created.target);
      frames.push(created);
    } else {
      write(omitted(child) || (typeof child === "number" && !Number.isFinite(child)) ? "null" : String(child));
      assignChild(frame.target, key, child);
    }
  }
  glue.push(buffer);
  const value = root.target as T;
  const result = lay ? maskStream({ glue, texts, keyOf, named }) : undefined;
  if (!result) return { value, redactions: emptyRedactions() };

  const renamed = new Map<object, Map<string, string>>();
  for (let seg = 0; seg < texts.length; seg += 1) {
    const masked = result.texts[seg]!;
    if (masked === texts[seg]) continue;
    if (!isKey[seg]) {
      assignChild(slotOf[seg], slotKey[seg]!, masked);
      continue;
    }
    let names = renamed.get(slotOf[seg]!);
    if (!names) renamed.set(slotOf[seg]!, (names = new Map()));
    names.set(slotKey[seg] as string, masked);
  }
  // A key that changed takes its old place; a later key masked to the same name replaces the earlier value, as JSON
  // text with a repeated key reads.
  for (const [target, names] of renamed) {
    const record = target as Record<string, unknown>;
    const entries = Object.keys(record).map((key) => [names.get(key) ?? key, record[key]] as const);
    for (const key of Object.keys(record)) delete record[key];
    for (const [key, child] of entries) assignChild(record, key, child);
  }
  return { value, redactions: result.redactions };
}

/**
 * Each property is one stored field and so one document: a string is a text field, anything else a JSON document.
 * Fields stored apart are masked apart, as export masks them; `shapes` holds the stored shape of the JSON fields that
 * have one.
 */
export function redactFields<T extends object>(
  input: T,
  shapes?: Partial<Record<keyof T, StoredShape | undefined>>,
): RedactedValue<T> {
  const redactions = emptyRedactions();
  const value: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(input)) {
    const result =
      typeof field === "string" ? redactText(field) : redactValue(field, shapes?.[key as keyof T] ?? undefined);
    combineRedactions(redactions, result.redactions);
    assignChild(value, key, result.value);
  }
  return { value: value as T, redactions };
}

/**
 * Stored JSON text is one document, masked with the same stream a value is masked with when it is written. Only a
 * string that changes is rewritten; every other character (numbers beyond double precision, a repeated key, spacing)
 * is copied as written. A document none of the detectors' literals appear in is returned as is; an escape could hide
 * a literal. `shape` is the stored field's, as for `redactValue`.
 */
export function redactJsonText(input: string, shape?: StoredShape): RedactedText {
  if (!input.includes("\\") && !PRIVATE_TAG_TEST.test(input) && !mayContainSecret(input)) {
    return { value: input, redactions: emptyRedactions() };
  }
  try {
    JSON.parse(input);
  } catch {
    return redactText(input);
  }
  const glue: string[] = [];
  const texts: string[] = [];
  const keyOf: Array<string | undefined> = [];
  const named: boolean[] = [];
  const bounds: number[] = [];
  const raw: string[] = [];
  const ARRAY = 1;
  const EXPECTS_KEY = 2;
  const EXPECTS_VALUE = 3;
  const frames: number[] = [ARRAY];
  const keys: Array<string | undefined> = [undefined];
  /** The shape of the container each frame is, the document itself held by the outermost. */
  const shapes: Array<StoredShape | undefined> = [{ item: shape }];
  const child = (top: number): StoredShape | undefined =>
    frames[top] === ARRAY ? shapes[top]?.item : shapes[top]?.props?.get(keys[top]!);
  let cursor = 0;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === 34) {
      let end = input.indexOf('"', index + 1);
      for (;;) {
        let slashes = 0;
        while (input.charCodeAt(end - 1 - slashes) === 92) slashes += 1;
        if (slashes % 2 === 0) break;
        end = input.indexOf('"', end + 1);
      }
      const written = input.slice(index + 1, end);
      const value = written.includes("\\") ? (JSON.parse(input.slice(index, end + 1)) as string) : written;
      const top = frames.length - 1;
      glue.push(input.slice(cursor, index + 1));
      cursor = end;
      bounds.push(index + 1, end);
      texts.push(value);
      raw.push(written);
      if (frames[top] === EXPECTS_KEY) {
        keys[top] = value;
        frames[top] = EXPECTS_VALUE;
        keyOf.push(undefined);
        named.push(true);
      } else {
        keyOf.push(frames[top] === EXPECTS_VALUE ? keys[top] : undefined);
        named.push(child(top)?.names?.(value) === true);
      }
      index = end;
    } else if (code === 123 || code === 91) {
      shapes.push(child(frames.length - 1));
      frames.push(code === 123 ? EXPECTS_KEY : ARRAY);
      keys.push(undefined);
    } else if (code === 125 || code === 93) {
      frames.pop();
      keys.pop();
      shapes.pop();
    } else if (code === 44 && frames[frames.length - 1] === EXPECTS_VALUE) {
      frames[frames.length - 1] = EXPECTS_KEY;
    }
  }
  glue.push(input.slice(cursor));
  const result = maskStream({ glue, texts, keyOf, named, raw });
  if (!result) return { value: input, redactions: emptyRedactions() };
  let output = "";
  cursor = 0;
  for (let seg = 0; seg < texts.length; seg += 1) {
    if (result.texts[seg] === texts[seg]) continue;
    output += input.slice(cursor, bounds[2 * seg]) + JSON.stringify(result.texts[seg]).slice(1, -1);
    cursor = bounds[2 * seg + 1]!;
  }
  return { value: output + input.slice(cursor), redactions: result.redactions };
}

export function combineRedactionSummaries(...summaries: readonly RedactionSummary[]): RedactionSummary {
  const result = emptyRedactions();
  for (const summary of summaries) {
    combineRedactions(result, summary);
  }
  return result;
}
