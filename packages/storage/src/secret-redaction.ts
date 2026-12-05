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
    if (code <= 32) return false;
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
  return { next };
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
    // A token is a whole run of token characters at both ends: its end already runs to the run's end, and a prefix
    // after `-` takes the run from its start. A match from the middle of a run would leave the shorter run before its
    // marker to match on the next pass, one pass per 255 characters of `-xoxb-` repeated. The body is atomic, so
    // the scan stays linear.
    pattern: /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*-)?xox[abprs]-(?=([A-Za-z0-9-]{20,255}))\1(?![A-Za-z0-9_-])/g,
    literal: /xox/,
  },
  {
    kind: "slack_token",
    pattern: /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*-)?xapp-[0-9]-(?=([A-Za-z0-9-]{20,255}))\1(?![A-Za-z0-9_-])/g,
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
    // A whole run of token characters, as above.
    pattern: /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*-)?AIza(?=([A-Za-z0-9_-]{30,100}))\1(?![A-Za-z0-9_-])/g,
    literal: /AIza/,
  },
  {
    kind: "google_api_key",
    pattern:
      /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*-)?(?:ya29\.(?=([A-Za-z0-9_-]{20,500}))\1|GOCSPX-(?=([A-Za-z0-9_-]{20,100}))\2)(?![A-Za-z0-9_-])/g,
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
      /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]*-)?(?:(?:sk|rk)_(?:live|test)_(?=([A-Za-z0-9]{16,255}))\1|glpat-(?=([A-Za-z0-9_-]{20,255}))\2|npm_[A-Za-z0-9]{36}|SG\.(?=([A-Za-z0-9_-]{16,255}))\3\.(?=([A-Za-z0-9_-]{16,255}))\4|hf_(?=([A-Za-z0-9]{30,255}))\5|SK[0-9a-f]{32})(?![A-Za-z0-9_-])/g,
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
/** A marker is one unit: a range touching part of it covers all of it, and a range of nothing but markers is no secret. */
function snapToMarkers(spans: readonly SecretRange[], range: SecretRange): SecretRange | undefined {
  let { start, end } = range;
  let covered = 0;
  for (const span of spans) {
    if (span.end <= start || span.start >= end) continue;
    if (span.start < start) start = span.start;
    if (span.end > end) end = span.end;
    covered += span.end - span.start;
  }
  return end - start > covered ? { start, end } : undefined;
}

/** What one detector masks in `value`: its matches widened to whole markers, merged, and in order. */
function detectorRanges(detector: Detector, value: string, spans: readonly SecretRange[]): SecretRange[] {
  let found: SecretRange[];
  if (detector.scan) {
    found = detector.scan(value);
  } else {
    found = [];
    for (const match of value.matchAll(detector.pattern!)) {
      const groups = match.slice(1) as Array<string | undefined>;
      if (detector.accept && !detector.accept(groups, value.charAt(match.index + match[0].length))) continue;
      if (!detector.masksGroup) {
        found.push({ start: match.index, end: match.index + match[0].length });
      } else {
        const from = match.index + (groups[0] ?? "").length;
        found.push({ start: from, end: from + (groups[1] ?? "").length });
      }
    }
  }
  const ranges: SecretRange[] = [];
  let first = 0;
  for (const candidate of found) {
    while (first < spans.length && spans[first]!.end <= candidate.start) first += 1;
    let stop = first;
    while (stop < spans.length && spans[stop]!.start < candidate.end) stop += 1;
    const range = snapToMarkers(first === stop ? [] : spans.slice(first, stop), candidate);
    if (!range) continue;
    const last = ranges[ranges.length - 1];
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
    else ranges.push(range);
  }
  return ranges;
}

function uncountRedaction(summary: RedactionSummary, kind: SensitiveDataKind): void {
  const count = summary.byKind[kind];
  if (!count) return;
  summary.total -= 1;
  if (count === 1) delete summary.byKind[kind];
  else summary.byKind[kind] = count - 1;
}

/**
 * Each range becomes one marker and counts once. A marker it swallows hides nothing on its own any more, so it stops
 * counting; one that came with the input was never counted.
 */
function maskRanges(
  value: string,
  ranges: readonly SecretRange[],
  kind: SensitiveDataKind,
  spans: readonly SecretRange[],
  redactions: RedactionSummary,
): string {
  let masked = "";
  let cursor = 0;
  let span = 0;
  for (const range of ranges) {
    for (; span < spans.length && spans[span]!.start < range.end; span += 1) {
      const { start, end } = spans[span]!;
      if (start >= range.start)
        uncountRedaction(redactions, value.slice(start + REDACTED_MARKER_PREFIX.length, end - 1) as SensitiveDataKind);
    }
    addRedaction(redactions, kind);
    masked += value.slice(cursor, range.start) + `[REDACTED:${kind}]`;
    cursor = range.end;
  }
  return masked + value.slice(cursor);
}

function redactSecrets(input: string, redactions: RedactionSummary): string {
  if (!mayContainSecret(input)) return input;
  let value = input;
  for (const detector of DETECTORS) {
    if (!detector.literal.test(value)) continue;
    const spans = markerSpans(value);
    const ranges = detectorRanges(detector, value, spans);
    if (ranges.length > 0) value = maskRanges(value, ranges, detector.kind, spans, redactions);
  }
  return value;
}

/**
 * Tokens are whole runs and markers are units, so a second pass finds nothing new on every input measured; the cap is
 * a guarantee of termination, not a step the detectors are expected to reach.
 */
const MAX_ROUNDS = 4;
function redactContent(input: string): RedactedText {
  const redactions = emptyRedactions();
  let value = input;
  for (let round = 1; ; round += 1) {
    // Private blocks go first so a credential inside one is counted once, as private_block.
    const next = redactSecrets(redactPrivateBlocks(value, redactions), redactions);
    if (next === value) return { value, redactions };
    value = next;
    if (round === MAX_ROUNDS) {
      // Still changing: one marker for the whole value is certain to be stable and to hide everything. It is one
      // marker, so it counts once, as the kind found most often.
      let kind: SensitiveDataKind = "environment_secret";
      for (const [found, count] of Object.entries(redactions.byKind) as Array<[SensitiveDataKind, number]>) {
        if (count > (redactions.byKind[kind] ?? 0)) kind = found;
      }
      return { value: `[REDACTED:${kind}]`, redactions: { total: 1, byKind: { [kind]: 1 } } };
    }
  }
}

/**
 * `key` is the JSON key the string sits under. The content rules run first, so a value that is one known secret
 * keeps that secret's kind; the key's rule then judges what is left.
 */
export function redactText(input: string, key?: string): RedactedText {
  const content = redactContent(input);
  if (key === undefined) return content;
  // A value the key's rule takes as written stays masked whole, even when what the content rules leave of it would
  // not pass on its own; the content output is judged too, so a second pass finds nothing new.
  const asWritten = content.value === input ? undefined : keyedLeafRange(key, input);
  const keyed =
    keyedLeafRange(key, content.value) ??
    (asWritten && asWritten.range.start === 0 && asWritten.range.end === input.length
      ? { kind: asWritten.kind, range: { start: 0, end: content.value.length } }
      : undefined);
  if (!keyed) return content;
  const spans = markerSpans(content.value);
  const range = snapToMarkers(spans, keyed.range);
  if (!range) return content;
  const redactions = content.redactions;
  return { value: maskRanges(content.value, [range], keyed.kind, spans, redactions), redactions };
}

/** Own data property: a JSON key such as "__proto__" must not change the prototype. */
function assignChild(target: unknown, key: string | number, value: unknown): void {
  Object.defineProperty(target as object, key, { value, enumerable: true, writable: true, configurable: true });
}

const AUTH_VALUE = /^((?:bearer|basic|token|digest|negotiate)[ \t]{1,4})([^\s"'\\]+)/i;
const AWS_VALUE = /^[A-Za-z0-9/+=]{40}(?=["'\s,;}]|$)/;
/** The JSON key is the context a `key: value` rule reads from text; here it is known exactly, and so is the value's end. */
function keyedLeafRange(key: string, value: string): { kind: SensitiveDataKind; range: SecretRange } | undefined {
  let start = key.length;
  while (start > 0 && key.length - start < KEYED_MAX_KEY_LENGTH && isKeyCharCode(key.charCodeAt(start - 1))) start -= 1;
  if (start === key.length) return undefined;
  const run = key.slice(start).toLowerCase();
  const word = (name: string) =>
    run.endsWith(name) &&
    (run.length === name.length || !isAlphanumericCode(run.charCodeAt(run.length - name.length - 1)));
  const whole = { kind: "environment_secret" as const, range: { start: 0, end: value.length } };
  if (word("aws_secret_access_key")) {
    const m = AWS_VALUE.exec(value);
    if (m) return { kind: "aws_secret_key", range: { start: 0, end: 40 } };
  }
  if (word("authorization")) {
    const m = AUTH_VALUE.exec(value);
    if (m && isLiteralSecretValue(m[2]!, 8) && !m[2]!.startsWith("$"))
      return { kind: "environment_secret", range: { start: m[1]!.length, end: m[0].length } };
  }
  // A cookie header holds every cookie it sends, on one line or several.
  if (word("cookie") && value.includes("=") && !value.startsWith("$")) return whole;
  const rule = keyedRuleFor(key, start, key.length);
  if (!rule) return undefined;
  const bare = key.length - start === BARE_TOKEN_KEY_LENGTH && rule.keyword === "token";
  // Judged as written, as the text scanner judges `"key":"value"`, and without the newline a value read from a file
  // often ends with, which would otherwise make a token look like prose.
  const trimmed = value.trimEnd();
  return isAcceptedKeyedValue(value, rule, true, bare) ||
    (trimmed !== value && isAcceptedKeyedValue(trimmed, rule, true, bare))
    ? whole
    : undefined;
}

const PRIVATE_KEY_DETECTORS = DETECTORS.filter((detector) => detector.kind === "private_key");
/**
 * A key printed line by line sits in several list entries or sibling fields. It is found in the container's strings
 * joined by newlines and masked piece by piece, so every entry stays and keeps its place. A key inside one string is
 * left to that string's own pass. Counts once per key.
 */
function maskPrivateKeysAcross(values: readonly unknown[], redactions: RedactionSummary): readonly unknown[] {
  const indexes: number[] = [];
  let opens = false;
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (typeof value !== "string") continue;
    indexes.push(index);
    if (!opens) opens = PRIVATE_KEY_DETECTORS.some((detector) => detector.literal.test(value));
  }
  if (!opens || indexes.length < 2) return values;
  const strings = indexes.map((index) => values[index] as string);
  const starts: number[] = [];
  let length = 0;
  for (const text of strings) {
    starts.push(length);
    length += text.length + 1;
  }
  const joined = strings.join("\n");
  const spans = markerSpans(joined);
  const cuts: SecretRange[][] = strings.map(() => []);
  for (const detector of PRIVATE_KEY_DETECTORS) {
    if (!detector.literal.test(joined)) continue;
    let entry = 0;
    for (const range of detectorRanges(detector, joined, spans)) {
      while (entry + 1 < starts.length && starts[entry + 1]! <= range.start) entry += 1;
      let last = entry;
      while (last + 1 < starts.length && starts[last + 1]! < range.end) last += 1;
      if (last === entry) continue;
      addRedaction(redactions, "private_key");
      for (let piece = entry; piece <= last; piece += 1) {
        const from = Math.max(range.start - starts[piece]!, 0);
        const to = Math.min(range.end - starts[piece]!, strings[piece]!.length);
        if (to > from) cuts[piece]!.push({ start: from, end: to });
      }
    }
  }
  if (cuts.every((pieces) => pieces.length === 0)) return values;
  const result = values.slice();
  cuts.forEach((pieces, piece) => {
    if (pieces.length === 0) return;
    pieces.sort((a, b) => a.start - b.start);
    let text = "";
    let cursor = 0;
    for (const { start, end } of pieces) {
      if (end <= cursor) continue;
      text +=
        strings[piece]!.slice(cursor, Math.max(start, cursor)) + (start >= cursor ? "[REDACTED:private_key]" : "");
      cursor = end;
    }
    result[indexes[piece]!] = text + strings[piece]!.slice(cursor);
  });
  return result;
}

interface StringLeaf {
  /** The object key it sits under; none in a list. */
  key?: string;
  value: string;
}

/**
 * The one place a container's strings are masked, for a value being written and for stored JSON text alike: a private
 * key split across them first, then each string with its key as context.
 */
function redactContainerStrings(leaves: readonly StringLeaf[], redactions: RedactionSummary): string[] {
  const each = (values: readonly string[]): string[] =>
    values.map((value, index) => {
      const result = redactText(value, leaves[index]!.key);
      combineRedactions(redactions, result.redactions);
      return result.value;
    });
  let values = each(
    maskPrivateKeysAcross(
      leaves.map((leaf) => leaf.value),
      redactions,
    ) as string[],
  );
  // Each string is now a fixed point by itself. Masking them can pair a header with a different footer across
  // strings, so the group is a fixed point only when no key spans it any more; same cap and fallback as one string.
  for (let round = 2; ; round += 1) {
    const across = maskPrivateKeysAcross(values, redactions) as string[];
    if (across === values) return values;
    if (round === MAX_ROUNDS) {
      return across.map((value) =>
        PRIVATE_KEY_DETECTORS.some((detector) => detector.literal.test(value)) ? "[REDACTED:private_key]" : value,
      );
    }
    values = each(across);
  }
}

/** Walks with an explicit stack, so a deeply nested value cannot overflow the call stack. */
export function redactValue<T>(input: T): RedactedValue<T> {
  const redactions = emptyRedactions();
  const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;
  const createContainer = (value: object): unknown => (Array.isArray(value) ? new Array(value.length) : {});
  if (!isContainer(input)) {
    if (typeof input !== "string") return { value: input, redactions };
    return { value: redactContainerStrings([{ value: input }], redactions)[0] as T, redactions };
  }

  const root = createContainer(input);
  const ancestors = new Set<object>();
  const work: Array<{ source: object; target: unknown } | { exit: object }> = [{ source: input, target: root }];
  while (work.length > 0) {
    const item = work.pop()!;
    if ("exit" in item) {
      ancestors.delete(item.exit);
      continue;
    }
    const { source, target } = item;
    if (ancestors.has(source)) {
      throw new TypeError("Cannot redact a circular value.");
    }
    ancestors.add(source);
    work.push({ exit: source });
    const isArray = Array.isArray(source);
    const keys: ReadonlyArray<string | number> = isArray ? Array.from(source.keys()) : Object.keys(source);
    const leaves: StringLeaf[] = [];
    for (const key of keys) {
      const child = (source as Record<string | number, unknown>)[key];
      if (typeof child === "string") leaves.push(isArray ? { value: child } : { key: key as string, value: child });
    }
    const masked = leaves.length === 0 ? [] : redactContainerStrings(leaves, redactions);
    let next = 0;
    for (const key of keys) {
      const child = (source as Record<string | number, unknown>)[key];
      if (typeof child === "string") {
        assignChild(target, key, masked[next]);
        next += 1;
      } else if (isContainer(child)) {
        const created = createContainer(child);
        work.push({ source: child, target: created });
        assignChild(target, key, created);
      } else {
        assignChild(target, key, child);
      }
    }
  }

  return { value: root as T, redactions };
}

interface JsonFrame {
  object: boolean;
  expectsKey: boolean;
  key?: string;
  leaves: Array<StringLeaf & { start: number; end: number }>;
}

/**
 * Masks the string values of valid JSON text where they stand. Only a string that changes is rewritten; every other
 * character (numbers beyond double precision, a repeated key, spacing) is copied as written, which parsing and
 * serializing the document would not do.
 */
function maskJsonStrings(input: string, redactions: RedactionSummary): string {
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const close = (frame: JsonFrame) => {
    if (frame.leaves.length === 0) return;
    const masked = redactContainerStrings(frame.leaves, redactions);
    frame.leaves.forEach((leaf, index) => {
      if (masked[index] !== leaf.value)
        edits.push({ start: leaf.start, end: leaf.end, text: JSON.stringify(masked[index]) });
    });
  };
  const frames: JsonFrame[] = [{ object: false, expectsKey: false, leaves: [] }];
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
      const raw = input.slice(index + 1, end);
      const value = raw.includes("\\") ? (JSON.parse(input.slice(index, end + 1)) as string) : raw;
      const frame = frames[frames.length - 1]!;
      if (frame.expectsKey) {
        frame.key = value;
        frame.expectsKey = false;
      } else {
        frame.leaves.push(
          frame.object ? { key: frame.key, value, start: index, end: end + 1 } : { value, start: index, end: end + 1 },
        );
      }
      index = end;
    } else if (code === 123 || code === 91) {
      frames.push({ object: code === 123, expectsKey: code === 123, leaves: [] });
    } else if (code === 125 || code === 93) {
      close(frames.pop()!);
    } else if (code === 44) {
      const frame = frames[frames.length - 1]!;
      if (frame.object) frame.expectsKey = true;
    }
  }
  close(frames.pop()!);
  if (edits.length === 0) return input;
  edits.sort((a, b) => a.start - b.start);
  let output = "";
  let cursor = 0;
  for (const edit of edits) {
    output += input.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return output + input.slice(cursor);
}

/**
 * Stored JSON is masked string value by string value with the same function that masks a value when it is written,
 * so a match never spans two values and nothing but a masked string changes. A document none of the detectors'
 * literals appear in is returned as is; a key sits in the text too, and an escape could hide a literal.
 */
export function redactJsonText(input: string): RedactedText {
  if (!input.includes("\\") && !PRIVATE_TAG_TEST.test(input) && !mayContainSecret(input)) {
    return { value: input, redactions: emptyRedactions() };
  }
  try {
    JSON.parse(input);
  } catch {
    return redactText(input);
  }
  const redactions = emptyRedactions();
  return { value: maskJsonStrings(input, redactions), redactions };
}

export function combineRedactionSummaries(...summaries: readonly RedactionSummary[]): RedactionSummary {
  const result = emptyRedactions();
  for (const summary of summaries) {
    combineRedactions(result, summary);
  }
  return result;
}
