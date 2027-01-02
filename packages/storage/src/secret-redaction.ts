import { cutToItems, type RedactionSummary, type SensitiveDataKind } from "@work-intelligence/core";
import { sliceWholeCharacters } from "@work-intelligence/shared";

export interface RedactedText {
  value: string;
  redactions: RedactionSummary;
  /** The work of masking the text passed its ceiling, so all of it was masked, secrets or not. */
  maskedWhole?: true;
}

export interface RedactedValue<T> {
  value: T;
  redactions: RedactionSummary;
}

/**
 * A stretch of one string in which a write authorises private blocks. The stretches of one `group` are one interval
 * of a field's text (a list of strings is one text, split into items): a block is two tags paired inside one
 * interval. A tag outside every interval is text. The offsets are those of the string as the write sent it.
 *
 * @internal test-only
 */
export interface AuthorizedSpan {
  group: number;
  start: number;
  end: number;
  /** A copy of a hidden block (`CopiedBlocks`): the stretch is one block, whatever tags it holds. */
  whole?: true;
}

/** A private tag inside an authorised interval that pairs with no other tag of the interval. */
interface UnpairedTag {
  seg: number;
  closing: boolean;
}

interface SecretRange {
  start: number;
  end: number;
}

type MatchVisitor = (start: number, next: number, seen: number, range: SecretRange | undefined) => boolean;

/** Every pattern must run in time linear in the input: it runs synchronously over every stored string. */
type Detector = {
  kind: SensitiveDataKind;
  pattern?: RegExp;
  scan?: (text: string, from: number, visit: MatchVisitor) => void;
  masksGroup?: boolean;
  accept?: (groups: ReadonlyArray<string | undefined>, text: string, end: number) => boolean;
  /** Most characters `accept` reads past the match, when it reads the text at all. */
  acceptReads?: number;
  /** Text the detector cannot match without: it gates the detector, and all of them together gate a value or a document. */
  literal: RegExp;
};

const PRIVATE_TAG = /<(\/?)private>/gi;
const PRIVATE_TAG_TEST = /<\/?private>/i;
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
/** A key the key-name scanner or the connection-key rule reads on its own, so the value before it must not claim it. */
const OTHER_ASSIGNMENT = new RegExp(`(?:${KEYED_KEY_LITERAL.source}|AccountKey)s?[:=]`, "i");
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

/** A closing tag or a comment opener: neither can follow a type name, unlike an opening tag (`Map<string>`). */
const TAG_START = /<(?:\/[a-z]|!--)/iy;
/** Reads at most four characters from `at`. */
function isTagAt(text: string, at: number): boolean {
  TAG_START.lastIndex = at;
  return TAG_START.test(text);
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

function isAssignedSecretValue(groups: ReadonlyArray<string | undefined>, text: string, end: number): boolean {
  const value = groups[1] ?? "";
  // A marker or a tag ends a value only when the value stands on a later line than its key: on the key's line, and
  // when the value holds another key, the key-name scanner reads it and masks more than an early end would.
  const endsEarly =
    (text.startsWith(REDACTED_MARKER_PREFIX, end) || isTagAt(text, end)) &&
    /[\r\n]/.test(groups[0] ?? "") &&
    !OTHER_ASSIGNMENT.test(value);
  const next = endsEarly ? "" : text.charAt(end);
  return (
    value.length >= 8 &&
    (next === "" || SECRET_VALUE_TERMINATOR.test(next)) &&
    !isIdentifierLike(value) &&
    !TYPE_KEYWORDS.has(value.toLowerCase())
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
): { range?: SecretRange; next: number; seen: number } {
  const length = text.length;
  let cursor = separator + 1;
  // `=>`
  if (text.charCodeAt(separator) === 61 && text.charCodeAt(cursor) === 62) cursor += 1;
  const spaceLimit = cursor + 16;
  while (cursor < length && cursor < spaceLimit && isLineSpaceCode(text.charCodeAt(cursor))) cursor += 1;
  if (cursor >= length) return { next: length, seen: length };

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
  // How far the search for the closing quote looked.
  let seen = start;
  if (quote !== 0) {
    const limit = Math.min(length, start + KEYED_MAX_QUOTED_LENGTH);
    for (let index = start; index < limit; index += 1) {
      seen = index + 2;
      const code = text.charCodeAt(index);
      if (code === 10 || code === 13) break;
      if (escaped) {
        if (code === 92 && text.charCodeAt(index + 1) === quote) {
          return { ...finishKeyed(text, rule, start, index, true, index + 2, bareJsonToken), seen };
        }
        continue;
      }
      if (code === 92) {
        index += 1;
        continue;
      }
      if (code === quote) return { ...finishKeyed(text, rule, start, index, true, index + 1, bareJsonToken), seen };
    }
  }

  let end = start;
  while (end < length) {
    const code = text.charCodeAt(end);
    if (code === 32 || code === 9 || code === 10 || code === 13 || code === 34 || code === 92) break;
    if (isValueEndCode(code)) break;
    if (code === 60 && isTagAt(text, end)) break;
    if ((code === 38 && (keyLead === 63 || keyLead === 38)) || (code === 59 && keyLead === 59)) break;
    end += 1;
  }
  // A `)` belongs to the value when it holds a `(`, so `getToken(session)` stays whole.
  const closesCall = text.slice(start, end).includes("(");
  let trimmed = end;
  while (trimmed > start && ",;)}]'`".includes(text[trimmed - 1]!) && !(closesCall && text[trimmed - 1] === ")")) {
    trimmed -= 1;
  }
  return { ...finishKeyed(text, rule, start, trimmed, false, end, bareJsonToken), seen: Math.max(seen, end + 4) };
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
  // A value of a fixed length over a fixed character set ends where the set ends, whatever follows it.
  if (rule.exactLength !== undefined) {
    let run = start;
    while (run < end && run - start <= rule.exactLength && BASE64_SECRET.test(text[run]!)) run += 1;
    if (run - start === rule.exactLength) end = run;
  }
  if (end > start && isAcceptedKeyedValue(text.slice(start, end), rule, quoted, bareJsonToken)) {
    return { range: { start, end }, next };
  }
  // A quoted value the rule turns down is still text: scanning goes on inside it.
  return { next: quoted ? start : next };
}

function scanKeyedSecrets(text: string, from: number, visit: MatchVisitor): void {
  const length = text.length;
  let index = from;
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
    const next = Math.max(read.next, index + 1);
    if (!visit(index, next, read.seen, read.range)) return;
    index = next;
  }
}

const DETECTORS: readonly Detector[] = [
  {
    kind: "private_key",
    pattern:
      /-----BEGIN (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP) )?PRIVATE KEY(?: BLOCK)?-----(?:([\s\S]+?-----END (?:(?:RSA|EC|DSA|OPENSSH|ENCRYPTED|PGP) )?PRIVATE KEY(?: BLOCK)?-----)|[\s\S]*)/gi,
    accept: (groups) => groups[0] !== undefined,
    literal: /-----BEGIN /i,
  },
  {
    kind: "private_key",
    pattern: /PuTTY-User-Key-File-[23]:(?:([\s\S]+?Private-MAC:[ \t]*[0-9A-Fa-f]*)|[\s\S]*)/g,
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
    pattern: /((?<![A-Za-z0-9])aws_secret_access_key["']?\s*[:=]\s*["']?)([A-Za-z0-9/+=]{40})(?![A-Za-z0-9/+=])/gi,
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
    // The value run ends the pattern and is checked by `accept`, so `token=token=…` is not re-scanned from every keyword.
    pattern: /(\b(?:api[_-]?key|secret|token|password)\b\s*[:=]\s*["']?)([A-Za-z0-9_./+=:-]*)/gi,
    masksGroup: true,
    accept: isAssignedSecretValue,
    acceptReads: REDACTED_MARKER_PREFIX.length,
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

export function combineRedactions(target: RedactionSummary, source: RedactionSummary): void {
  target.total += source.total;
  for (const [kind, count] of Object.entries(source.byKind) as Array<[SensitiveDataKind, number]>) {
    target.byKind[kind] = (target.byKind[kind] ?? 0) + count;
  }
}

const MARKER = /\[REDACTED:[a-z_]+\]/g;
/** The length of the shortest secret a rule knows by its length and alphabet alone (an AWS secret access key). */
const BARE_SECRET_LENGTH = Math.min(...KEYED_RULES.flatMap((rule) => rule.exactLength ?? []));
/**
 * `K(s)`: without its markers, `s` is a field name too short to be a bare secret. No match begins or ends in such a
 * string by what stands beside it, so masking it alone or in its document gives one result, and masking cannot take a
 * string out of `K`. A match may still end inside a marker, at its `:`, so that holds only while no character follows
 * a marker; `settle` asks that of the string as it is shown.
 */
const FIELD_NAME = new RegExp(`^[A-Za-z0-9_-]{0,${BARE_SECRET_LENGTH - 1}}$`);
/** Whether settling only passes over a string: `named ∧ (closed ∨ K)`, `closed` an enum value or a time. */
function staysWhenSettled(value: string, named: boolean, closed: boolean | undefined): boolean {
  return named && (closed === true || FIELD_NAME.test(value.replace(MARKER, "")));
}
/** Text after a marker: a rule on a neighbouring string can hide it, as the password of `x://user:password@host`. */
const TEXT_AFTER_MARKER = /\][^[]/;
function markerSpans(text: string): SecretRange[] {
  if (!text.includes(REDACTED_MARKER_PREFIX)) return [];
  const spans: SecretRange[] = [];
  for (const m of text.matchAll(MARKER)) spans.push({ start: m.index, end: m.index + m[0].length });
  return spans;
}
/** What a marker writes around its kind. */
const MARKER_FRAME = "[REDACTED:]".length;
/**
 * L of the cost bound.
 *
 * @internal test-only
 */
export const LONGEST_MARKER =
  Math.max("private_block".length, ...DETECTORS.map((detector) => detector.kind.length)) + MARKER_FRAME;

/**
 * Visits what one detector matches in `text` from `from` on, in order, until `visit` returns false: where the match
 * starts, where the detector goes on from, how far it read to decide (never less), and the range it masks, if any.
 * A pattern reads at most `past` characters after its match.
 */
function eachMatch(detector: Detector, past: number, text: string, from: number, visit: MatchVisitor): void {
  if (detector.scan) {
    detector.scan(text, from, visit);
    return;
  }
  const pattern = detector.pattern!;
  pattern.lastIndex = from;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const end = match.index + match[0].length;
    if (end === match.index) pattern.lastIndex = end + 1;
    const groups = match.slice(1) as Array<string | undefined>;
    let range: SecretRange | undefined;
    if (!detector.accept || detector.accept(groups, text, end)) {
      const start = detector.masksGroup ? match.index + (groups[0] ?? "").length : match.index;
      range = { start, end: detector.masksGroup ? start + (groups[1] ?? "").length : end };
    }
    if (!visit(match.index, end, end + past, range)) return;
  }
}

/**
 * How far one attempt of a detector can read, worked out from its pattern.
 *
 * An attempt that fails, or a path an attempt gives up, ends at a part that can fail. The parts after the last one
 * that can fail never do, so a failing path reads only the pattern up to that part: each character it takes is
 * taken either by a part that repeats without bound, and then it is one of `repeats`, or by another part, and those
 * take at most `failing` characters between them, look-ahead included. So a failing path that starts at `q` reads
 * `x` only if at most `failing` characters of `[q, x)` are outside `repeats`. An attempt that matches reads, besides
 * such paths, its match and at most `fixed` characters past it.
 */
interface Reading {
  /** Most characters a match's parts take, unbounded repeats aside, look-ahead included. */
  fixed: number;
  failing: number;
  /** Most characters read before the place an attempt starts. */
  back: number;
  /** Whether a character is one an unbounded repeat of a failing path takes; none when no such repeat exists. */
  repeats?: (code: number) => boolean;
}
type PatternNode =
  | { type: "atom"; source: string }
  | { type: "empty" }
  | { type: "again"; group: number }
  | { type: "sequence"; parts: PatternNode[] }
  | { type: "choice"; branches: PatternNode[] }
  | { type: "repeat"; of: PatternNode; least: number; most: number }
  | { type: "group"; of: PatternNode; capture?: number }
  | { type: "look"; of: PatternNode; behind: boolean; negative: boolean; boundary?: boolean };
/** Reads a pattern's source into a tree: recursive descent over choice, sequence, repeat and atom. */
function parsePattern(source: string): PatternNode {
  let at = 0;
  let captures = 0;
  const fail = (): never => {
    throw new Error(`Cannot work out what /${source}/ reads at ${at}.`);
  };
  const choice = (): PatternNode => {
    const branches = [sequence()];
    while (source[at] === "|") {
      at += 1;
      branches.push(sequence());
    }
    return branches.length === 1 ? branches[0]! : { type: "choice", branches };
  };
  function sequence(): PatternNode {
    const parts: PatternNode[] = [];
    while (at < source.length && source[at] !== "|" && source[at] !== ")") parts.push(repeat());
    return { type: "sequence", parts };
  }
  function repeat(): PatternNode {
    const of = atom();
    let least = 0;
    let most = 1;
    const next = source[at];
    if (next === "*" || next === "+") {
      least = next === "+" ? 1 : 0;
      most = Infinity;
      at += 1;
    } else if (next === "?") {
      at += 1;
    } else if (next === "{") {
      const close = source.indexOf("}", at);
      const [lower, upper] = source.slice(at + 1, close).split(",");
      least = Number(lower);
      most = upper === undefined ? least : upper === "" ? Infinity : Number(upper);
      if (Number.isNaN(least) || Number.isNaN(most)) fail();
      at = close + 1;
    } else {
      return of;
    }
    if (source[at] === "?") at += 1;
    if (of.type === "look" || of.type === "empty") fail();
    return { type: "repeat", of, least, most };
  }
  function atom(): PatternNode {
    const char = source[at]!;
    if (char === "(") {
      at += 1;
      let look: { behind: boolean; negative: boolean } | undefined;
      let capture: number | undefined;
      if (source.startsWith("?:", at)) at += 2;
      else if (source.startsWith("?=", at) || source.startsWith("?!", at)) {
        look = { behind: false, negative: source[at + 1] === "!" };
        at += 2;
      } else if (source.startsWith("?<=", at) || source.startsWith("?<!", at)) {
        look = { behind: true, negative: source[at + 2] === "!" };
        at += 3;
      } else if (source[at] === "?") fail();
      else capture = captures += 1;
      const of = choice();
      if (source[at] !== ")") fail();
      at += 1;
      if (look) return { type: "look", of, ...look };
      return capture === undefined ? { type: "group", of } : { type: "group", of, capture };
    }
    if (char === "[") {
      let end = at + 1;
      while (end < source.length && source[end] !== "]") end += source[end] === "\\" ? 2 : 1;
      const text = source.slice(at, end + 1);
      at = end + 1;
      return { type: "atom", source: text };
    }
    if (char === "\\") {
      const next = source[at + 1]!;
      if (next >= "1" && next <= "9") {
        let end = at + 2;
        while (source[end]! >= "0" && source[end]! <= "9") end += 1;
        const group = Number(source.slice(at + 1, end));
        at = end;
        return { type: "again", group };
      }
      if (next === "b" || next === "B") {
        at += 2;
        return { type: "look", of: { type: "atom", source: "[^]" }, behind: false, negative: true, boundary: true };
      }
      const width = next === "u" ? 6 : next === "x" ? 4 : 2;
      const text = source.slice(at, at + width);
      at += width;
      return { type: "atom", source: text };
    }
    at += 1;
    if (char === "^" || char === "$") return { type: "empty" };
    if (char === "*" || char === "+" || char === "?" || char === "{" || char === ")") fail();
    return { type: "atom", source: char };
  }
  const whole = choice();
  if (at !== source.length) fail();
  return whole;
}
/**
 * What a pattern's attempts read (`Reading`), worked out from its source.
 *
 * @internal test-only
 */
export function readingOf(pattern: RegExp): Reading {
  const tree = parsePattern(pattern.source);
  let back = 0;
  /** What each capture takes, by its number. */
  const taken: number[] = [];
  interface Extent {
    /** Characters taken, and the furthest read, by the parts that do not repeat without bound. */
    taken: number;
    read: number;
  }
  /** All of a part; `repeated` receives the sources of the characters its unbounded repeats take. */
  const all = (node: PatternNode, repeated: string[]): Extent => {
    switch (node.type) {
      case "atom":
        return { taken: 1, read: 1 };
      case "empty":
        return { taken: 0, read: 0 };
      case "again": {
        const again = taken[node.group] ?? 0;
        return { taken: again, read: again };
      }
      case "sequence":
        return inOrder(node.parts, node.parts.length, repeated);
      case "choice": {
        const extents = node.branches.map((branch) => all(branch, repeated));
        return { taken: Math.max(...extents.map((e) => e.taken)), read: Math.max(...extents.map((e) => e.read)) };
      }
      case "repeat": {
        if (node.most === Infinity) {
          atomsOf(node.of, repeated);
          const once = all(node.of, repeated);
          return { taken: 0, read: once.read - once.taken };
        }
        const once = all(node.of, repeated);
        return { taken: once.taken * node.most, read: node.most === 0 ? 0 : once.taken * (node.most - 1) + once.read };
      }
      case "group": {
        const inner = all(node.of, repeated);
        if (node.capture !== undefined) taken[node.capture] = inner.taken;
        return inner;
      }
      case "look": {
        const before = repeated.length;
        const inner = all(node.of, repeated);
        if (node.boundary) back = Math.max(back, 1);
        if (!node.behind) return { taken: 0, read: inner.read };
        if (repeated.length !== before) throw new Error(`A look-behind of /${pattern.source}/ repeats without bound.`);
        back = Math.max(back, inner.read);
        return { taken: 0, read: 0 };
      }
    }
  };
  function inOrder(parts: readonly PatternNode[], count: number, repeated: string[], last?: Extent): Extent {
    const whole: Extent = { taken: 0, read: 0 };
    for (let index = 0; index < count; index += 1) {
      const part = parts[index]!;
      const extent = last && index === count - 1 ? last : all(part, repeated);
      whole.read = Math.max(whole.read, whole.taken + extent.read);
      if (part.type !== "look") whole.taken += extent.taken;
    }
    return whole;
  }
  function atomsOf(node: PatternNode, into: string[]): void {
    if (node.type === "atom") into.push(node.source);
    else if (node.type === "sequence") for (const part of node.parts) atomsOf(part, into);
    else if (node.type === "choice") for (const branch of node.branches) atomsOf(branch, into);
    else if (node.type === "repeat" || node.type === "group" || (node.type === "look" && !node.boundary))
      atomsOf(node.of, into);
  }
  const capturesOf = (node: PatternNode, into: number[]): number[] => {
    if (node.type === "sequence") for (const part of node.parts) capturesOf(part, into);
    else if (node.type === "choice") for (const branch of node.branches) capturesOf(branch, into);
    else if (node.type === "repeat" || node.type === "look") capturesOf(node.of, into);
    else if (node.type === "group") {
      if (node.capture !== undefined) into.push(node.capture);
      capturesOf(node.of, into);
    }
    return into;
  };
  /**
   * Whether a part matches wherever it is tried. `before` are the parts before it in its sequence: a capture taken
   * again right after the positive look-ahead that holds it cannot fail (`(?=(x*))\1`).
   */
  const cannotFail = (node: PatternNode, before: readonly PatternNode[] = []): boolean => {
    switch (node.type) {
      case "atom":
      case "empty":
        return false;
      case "again": {
        let index = before.length - 1;
        while (index >= 0 && before[index]!.type === "again") index -= 1;
        const look = before[index];
        return look?.type === "look" && !look.behind && !look.negative && capturesOf(look.of, []).includes(node.group);
      }
      case "sequence":
        return node.parts.every((part, index) => cannotFail(part, node.parts.slice(0, index)));
      case "choice":
        return node.branches.some((branch) => cannotFail(branch));
      case "repeat":
        return node.least === 0 || cannotFail(node.of);
      case "group":
        return cannotFail(node.of);
      case "look":
        return !node.behind && !node.negative && cannotFail(node.of);
    }
  };
  /** A part up to its last part that can fail. */
  const untilFailing = (node: PatternNode, repeated: string[]): Extent => {
    switch (node.type) {
      case "sequence": {
        let last = node.parts.length - 1;
        while (last >= 0 && cannotFail(node.parts[last]!, node.parts.slice(0, last))) last -= 1;
        if (last < 0) return { taken: 0, read: 0 };
        return inOrder(node.parts, last + 1, repeated, untilFailing(node.parts[last]!, repeated));
      }
      case "choice": {
        const extents = node.branches.map((branch) => untilFailing(branch, repeated));
        return { taken: Math.max(...extents.map((e) => e.taken)), read: Math.max(...extents.map((e) => e.read)) };
      }
      case "group":
        return untilFailing(node.of, repeated);
      case "look":
        return node.behind || node.negative
          ? all(node, repeated)
          : { taken: 0, read: untilFailing(node.of, repeated).read };
      case "repeat":
        // The last part that can fail, repeating one character: it fails only short of its least count.
        if (node.most === Infinity && node.of.type === "atom") return { taken: node.least, read: node.least };
        return all(node, repeated);
      default:
        return all(node, repeated);
    }
  };
  const fixed = all(tree, []).read;
  const repeated: string[] = [];
  const failing = untilFailing(tree, repeated).read;
  if (repeated.length === 0) return { fixed, failing, back };
  const member = new RegExp(`^(?:${[...new Set(repeated)].join("|")})$`, pattern.flags.includes("i") ? "i" : "");
  // Per UTF-16 code unit: 0 not asked yet, 1 taken by a repeat, 2 not.
  const known = new Uint8Array(65536);
  return {
    fixed,
    failing,
    back,
    repeats: (code) => {
      if (known[code] === 0) known[code] = member.test(String.fromCharCode(code)) ? 1 : 2;
      return known[code] === 1;
    },
  };
}
/** What a successful match of a part consumes, and how far past what it consumed it reads. */
interface Extent {
  least: number;
  most: number;
  past: number;
}
/** How many backreferences after `parts[at]` take again all that look-ahead holds: `(?=(x))\1`, an atomic group. */
function takenAgain(parts: readonly PatternNode[], at: number): number {
  const look = parts[at]!;
  if (look.type !== "look" || look.behind || look.negative || look.boundary) return 0;
  const held: number[] = [];
  for (const branch of look.of.type === "choice" ? look.of.branches : [look.of]) {
    const only = branch.type === "sequence" && branch.parts.length === 1 ? branch.parts[0]! : undefined;
    if (only?.type !== "group" || only.capture === undefined) return 0;
    held.push(only.capture);
  }
  const all = held.every((capture, index) => {
    const again = parts[at + 1 + index];
    return again?.type === "again" && again.group === capture;
  });
  return all ? held.length : 0;
}
/** Parts in order: what the later ones consume has been read already, so it takes away from an earlier overshoot. */
function extentInOrder(parts: readonly PatternNode[]): Extent {
  const whole: Extent = { least: 0, most: 0, past: 0 };
  for (let index = 0; index < parts.length; index += 1) {
    const again = takenAgain(parts, index);
    const part = parts[index]!;
    // An atomic group consumes what its look-ahead holds and reads as far as that does.
    const extent = extentOf(again > 0 && part.type === "look" ? part.of : part);
    whole.least += extent.least;
    whole.most += extent.most;
    whole.past = Math.max(extent.past, whole.past - extent.least);
    index += again;
  }
  return whole;
}
function extentOf(node: PatternNode): Extent {
  switch (node.type) {
    case "atom":
      return { least: 1, most: 1, past: 0 };
    case "empty":
      // `$` asks whether a character follows.
      return { least: 0, most: 0, past: 1 };
    case "again":
      return { least: 0, most: Infinity, past: 0 };
    case "sequence":
      return extentInOrder(node.parts);
    case "choice": {
      const extents = node.branches.map(extentOf);
      return {
        least: Math.min(...extents.map((e) => e.least)),
        most: Math.max(...extents.map((e) => e.most)),
        past: Math.max(...extents.map((e) => e.past)),
      };
    }
    case "repeat": {
      const once = extentOf(node.of);
      // A repeat that may go on tries one time more than it takes, and that try reads all the part reads.
      return {
        least: once.least * node.least,
        most: once.most * node.most,
        past: node.most > node.least ? once.most + once.past : once.past,
      };
    }
    case "group":
      return extentOf(node.of);
    case "look": {
      const inner = node.behind ? undefined : extentOf(node.of);
      return { least: 0, most: 0, past: inner ? inner.most + inner.past : 0 };
    }
  }
}
/**
 * Most characters a successful match of a pattern reads past its end. With `p(node)` that number and `least(node)`
 * the fewest characters it consumes: `p(a b) = max(p(b), p(a) − least(b))`, `p(a|b) = max(p(a), p(b))`,
 * `p((?=a)) = most(a) + p(a)`, `p(a{l,m}) = most(a) + p(a)` when `l < m` (a greedy repeat looks at the character
 * that ends it) and `p(a)` when `l = m`. The paths a match gave up are no part of it: `Reading.failing` covers them.
 *
 * @internal test-only
 */
export function readsPast(pattern: RegExp): number {
  return extentOf(parsePattern(pattern.source)).past;
}
/**
 * The text scanner reads behind a separator for the key, and ahead only where a rule's key stands; how far ahead it
 * tells with every match, so nothing is assumed about it here.
 */
const KEYED_READING: Reading = { fixed: 0, failing: 2, back: KEYED_MAX_KEY_LENGTH + 8 };
const READINGS: readonly Reading[] = DETECTORS.map((detector) =>
  detector.pattern ? readingOf(detector.pattern) : KEYED_READING,
);
/** Per detector, how far a match of its pattern reads past its end; the text scanner tells that with every match. */
const READS_PAST: readonly number[] = DETECTORS.map((detector) =>
  detector.pattern ? Math.max(readsPast(detector.pattern), detector.acceptReads ?? 0) : 0,
);
/**
 * M of the cost bound: the most a detector with no unbounded repeat on a failing path reads around the place an
 * attempt starts, derived from the detector table.
 *
 * @internal test-only
 */
export const MAX_BOUNDED_READ =
  Math.max(...READINGS.filter((reading) => !reading.repeats).map((reading) => reading.failing + reading.back)) + 4;

/** Whether some part of a match, look-around aside, can be `char`. */
function takes(node: PatternNode, char: string): boolean {
  switch (node.type) {
    case "atom":
      return new RegExp(`^(?:${node.source})$`).test(char);
    case "sequence":
      return node.parts.some((part) => takes(part, char));
    case "choice":
      return node.branches.some((branch) => takes(branch, char));
    case "repeat":
    case "group":
      return takes(node.of, char);
    case "look":
      // `(?=(x))\1` takes what its look-ahead holds.
      return !node.behind && !node.negative && !node.boundary && takes(node.of, char);
    default:
      return false;
  }
}

/** Whether some repeat of the pattern has no bound, so that an attempt can read as far as the text goes. */
function repeatsWithoutBound(node: PatternNode): boolean {
  switch (node.type) {
    case "sequence":
      return node.parts.some(repeatsWithoutBound);
    case "choice":
      return node.branches.some(repeatsWithoutBound);
    case "repeat":
      return node.most === Infinity || repeatsWithoutBound(node.of);
    case "group":
    case "look":
      return repeatsWithoutBound(node.of);
    default:
      return false;
  }
}

/**
 * What each detector reads, so a test can pin the cost bound to the detector table.
 *
 * @internal test-only
 */
export function detectorReadings(): Array<{
  kind: string;
  pattern?: RegExp;
  literal: string;
  fixed: number;
  failing: number;
  back: number;
  /** An unbounded repeat on a failing path. */
  unbounded: boolean;
  /** An unbounded repeat anywhere: a match, or a failing path, that only the text bounds. */
  open: boolean;
  /** Most characters a match reads past its end. */
  past: number;
  /** A match can take in a quote, and so reach from one string of a document into another. */
  takesQuote: boolean;
}> {
  return DETECTORS.map((detector, index) => ({
    kind: detector.kind,
    ...(detector.pattern && { pattern: detector.pattern }),
    literal: detector.literal.source,
    fixed: READINGS[index]!.fixed,
    failing: READINGS[index]!.failing,
    back: READINGS[index]!.back,
    unbounded: READINGS[index]!.repeats !== undefined,
    // The keyed scanner reads an unquoted value to its end.
    open: detector.pattern ? repeatsWithoutBound(parsePattern(detector.pattern.source)) : true,
    past: READS_PAST[index]!,
    // The keyed scanner looks for a closing quote as far as the next one.
    takesQuote: detector.pattern ? takes(parsePattern(detector.pattern.source), '"') : true,
  }));
}

/**
 * Every match of one detector in `text`, with the place up to which it read to decide it.
 *
 * @internal test-only
 */
export function detectorMatches(
  index: number,
  text: string,
): Array<{ start: number; next: number; seen: number; range: SecretRange | undefined }> {
  const found: Array<{ start: number; next: number; seen: number; range: SecretRange | undefined }> = [];
  eachMatch(DETECTORS[index]!, READS_PAST[index]!, text, 0, (start, next, seen, range) => {
    found.push({ start, next, seen: Math.max(next, seen), range });
    return true;
  });
  return found;
}

/** The first place before `from` a failing path can start at and still read `from`. */
function reachLeft(text: string, from: number, reading: Reading): number {
  const repeats = reading.repeats;
  if (!repeats) return Math.max(0, from - reading.failing - 1);
  let left = reading.failing + 2;
  let index = from;
  for (; index > 0; index -= 1) {
    if (repeats(text.charCodeAt(index - 1))) continue;
    left -= 1;
    if (left === 0) break;
  }
  return index;
}
/** The end of what a failing path starting before `from` can read. */
function reachRight(text: string, from: number, reading: Reading): number {
  const repeats = reading.repeats;
  if (!repeats) return Math.min(text.length, from + reading.failing + 2);
  let left = reading.failing + 2;
  let index = from;
  for (; index < text.length; index += 1) {
    if (repeats(text.charCodeAt(index))) continue;
    left -= 1;
    if (left === 0) return index + 1;
  }
  return index;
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
  /** Per string: whether settling a document past its ceiling leaves it, a name, to the rules (`staysWhenSettled`). */
  stays: readonly boolean[];
  /** Longest a text field may be, for the few that have a limit. */
  limitOf?: ReadonlyArray<number | undefined>;
  /** Receives the blocks read, in the offsets of the strings as given, one after another. */
  blocksOut?: SecretRange[];
  /**
   * Where the write authorises private blocks, per string; when left out every string is one interval of its own,
   * which is how a text one write sent new reads. No stretch for a string: its tags are text.
   */
  authorized?: ReadonlyArray<readonly AuthorizedSpan[] | undefined>;
  /** Filled with the tags of the authorised intervals that pair with no other and that no rule masked. */
  unpaired?: UnpairedTag[];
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

export const ONE_MARKER = /^\[REDACTED:[a-z_]+\]$/;

function lastMarkerKind(value: string): SensitiveDataKind {
  let kind: SensitiveDataKind = "environment_secret";
  for (const span of markerSpans(value)) {
    kind = value.slice(span.start + REDACTED_MARKER_PREFIX.length, span.end - 1) as SensitiveDataKind;
  }
  return kind;
}

/** Where escape sequences start in a segment of JSON text, in order, and how many characters they add up to each. */
interface EscapeIndex {
  at: number[];
  /** `extra[i]`: the characters escapes `0..i` take beyond the one character each stands for. */
  extra: number[];
}
function escapeIndex(body: string): EscapeIndex | undefined {
  let index = body.indexOf("\\");
  if (index === -1) return undefined;
  const at: number[] = [];
  const extra: number[] = [];
  let sum = 0;
  for (; index !== -1; index = body.indexOf("\\", index)) {
    const width = body.charCodeAt(index + 1) === 117 ? 6 : 2;
    at.push(index);
    sum += width - 1;
    extra.push(sum);
    index += width;
  }
  return { at, extra };
}
/** The last escape starting before `offset`, or -1. */
function escapeBefore(escapes: EscapeIndex, offset: number): number {
  let low = 0;
  let high = escapes.at.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (escapes.at[mid]! < offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}
/** An offset of JSON text as an offset of the string it writes; inside an escape, the escape's start or its end. */
function decodedOffset(escapes: EscapeIndex | undefined, offset: number, toEnd: boolean): number {
  if (!escapes) return offset;
  const found = escapeBefore(escapes, offset);
  if (found === -1) return offset;
  const before = found === 0 ? 0 : escapes.extra[found - 1]!;
  const from = escapes.at[found]!;
  if (offset < from + escapes.extra[found]! - before + 1) return from - before + (toEnd ? 1 : 0);
  return offset - escapes.extra[found]!;
}
/** The reverse: where the JSON text writes the character at `offset` of the string. */
function writtenOffset(escapes: EscapeIndex | undefined, offset: number): number {
  if (!escapes) return offset;
  // Escape `i` writes the character at `at[i] - extra[i - 1]`.
  let low = 0;
  let high = escapes.at.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (escapes.at[mid]! - (mid === 0 ? 0 : escapes.extra[mid - 1]!) < offset) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found === -1 ? offset : offset + escapes.extra[found]!;
}

/** How many opening and closing private tags a text holds. */
function countPrivateTags(text: string, counts: { opening: number; closing: number }): void {
  if (!text.includes("<")) return;
  PRIVATE_TAG.lastIndex = 0;
  for (let match = PRIVATE_TAG.exec(text); match; match = PRIVATE_TAG.exec(text)) {
    if (match[1] === "/") counts.closing += 1;
    else counts.opening += 1;
  }
}

/** A range of one string as given that reads as one marker. */
interface Hidden {
  start: number;
  end: number;
  kind: SensitiveDataKind;
}
interface Mark {
  /** Where the marker starts in the view's text. */
  at: number;
  width: number;
  hidden: Hidden;
  /** What the markers of the stretch up to and including this one hide, less what they take to write. */
  gain: number;
}
/**
 * A stretch of the document laid out as text: from one place in a string to a place in the same or a later string,
 * with what is hidden shown as its marker. `doc` lays it out as the JSON text reads, otherwise each string is decoded
 * and closed off from the next by `"\n"`.
 */
interface View {
  doc: boolean;
  from: number;
  to: number;
  text: string;
  /** The first string in the view; the arrays below hold one entry per string from it on. */
  first: number;
  starts: number[];
  lens: number[];
  /** Where each stretch starts and ends in its string as given. */
  offs: number[];
  ends: number[];
  marks: Array<Mark[] | undefined>;
  /** Whether every string reads as it does decoded. */
  same: boolean;
  spans?: SecretRange[];
  escapes: Map<number, EscapeIndex | undefined>;
}
/** What one detector matched when it last read a layout, in order: the places a later reading can resume from. */
interface Matches {
  starts: number[];
  ends: number[];
  /** `top[i]`: the furthest end among matches `0..i`. */
  top: number[];
}

/** A run of changes that lie close together, and the places a reading of them starts from. */
interface Stretch {
  from: number;
  to: number;
  left: number;
  right: number;
  /** The first change after the run. */
  next: number;
}
/** One detector reading one layout again. */
interface Rereading {
  index: number;
  layout: number;
  list: Matches;
  read: Read;
}
/** Reads `v` from `from` until a match starts at or after `until()`; false when the view must be larger first. */
type Read = (v: View, from: number, until: () => number, found: (start: number, seen: number) => boolean) => boolean;

/**
 * How the fixed point is computed, for tests: `scanned` counts the characters handed to detectors and `generations`
 * the passes over the detector table. `everywhere` makes every pass read the whole document again instead of only
 * around what changed; both must give the same result.
 *
 * `spent` adds up the work counted against the ceiling and `settled` the times a document passed it; `allowance`
 * replaces the ceiling (`Infinity`: none).
 *
 * @internal test-only
 */
export const maskingWork = {
  scanned: 0,
  generations: 0,
  everywhere: false,
  spent: 0,
  settled: 0,
  allowance: undefined as number | undefined,
};
/** `W_max = SETTLING_READINGS · |DETECTORS| · layouts · N + SETTLING_FLOOR`, the ceiling on one document's work. */
const SETTLING_READINGS = 8;
const SETTLING_FLOOR = 2 ** 24;

/**
 * Masks one document: the least set of hidden ranges H with H = U ∪ Δ(H), where U is what the writers' blocks hide
 * and Δ(H) is what the detectors find in the document read with H shown as markers. Every hidden range only grows the
 * set, so the fixed point exists and is reached by repeating Δ.
 *
 * The algorithm is incremental lexing with resumption at a synchronisation point (as an editor re-lexes after an
 * edit), over an interval set. The input is never rewritten: H is a sorted list of disjoint ranges per string, and a
 * stretch of the document is laid out as text only where a detector reads it. The first pass reads everything. After
 * it, a detector reads only around the ranges hidden since its last reading: it starts where no attempt can reach
 * the change (`reachLeft`), or at the start of an earlier match that lies across that place, and stops at the first
 * place past the change where its earlier matches resume. Matches before and after are kept as they were.
 *
 * Cost. Write g for the generations of markers (passes that hid something), M for `MAX_BOUNDED_READ` and L for
 * `LONGEST_MARKER`. An attempt of a detector is bounded when neither what it matches nor a path it fails on has a
 * repeat without a bound: such a detector reads at most 2·M + L characters per hidden range, a range hides at least
 * one character of the input, and so its readings after the first pass are at most n·(2·M + L). That holds for 11
 * detectors of the table today. The other 12 can read a stretch R that only the text bounds: 5 have an unbounded
 * repeat on a failing path (the JWT, both connection strings, `aws_secret_access_key`, the named settings) and read
 * it only once their literal has been seen; 7 fail within a bound but match without one (both private keys, the
 * authorization, cookie, query and account-key values, the keyed scanner) and read a match again whenever a marker
 * lands inside it. For those the worst case is one reading of R per generation, g·R, and g can be n/100 (each
 * marker making the next candidate on its right), so it is quadratic in a text made of such a rule's wording followed
 * by thousands of token prefixes. `tests/storage/adv675-p8-worklist.test.ts` pins the bounded part to the table.
 *
 * So the work has a ceiling, and the ceiling is part of the result. W counts what is spent on the document: text
 * handed to detectors after a first reading; hidden ranges and matches copied, on every pass, the first included;
 * and values laid out for the rule on a key or a length limit. The first readings, one per detector and layout and
 * again after settling, are not in it: they are in proportion to N, the longest layout. While
 * W <= W_max = 8·|DETECTORS|·layouts·N + 2^24 the result is the fixed point above. Once W passes W_max every string
 * becomes one marker, but for the names of `staysWhenSettled`, which go too if W passes it again (`settle`). One
 * document therefore costs O(N); W is a function of the document, never of a clock.
 *
 * Every pass lays the strings out twice: each string decoded and closed off from the next by `"\n"`, then the
 * document as its JSON text reads. What a detector finds is cut back to the strings it covers: glue is never
 * changed, a key a range only passes over keeps its name, a marker and an escape are units, and each piece becomes
 * one hidden range. Returns undefined when nothing changed.
 */
function maskStream(input: StreamInput):
  | {
      texts: string[];
      redactions: RedactionSummary;
      made: Map<number, Array<SecretRange | undefined>>;
      /** How often this document, or a reading of it with its blocks, passed the ceiling. */
      settles: number;
    }
  | undefined {
  const { glue, named, stays, keyOf, limitOf, authorized } = input;
  const given = input.texts;
  const count = given.length;
  if (count === 0) return undefined;
  /**
   * Places in the document as numbers that hiding does not move: `base[seg] + offset` for an offset of string `seg`
   * as given, 0 for the start of the document and `END` for its end.
   */
  const base = new Array<number>(count + 1);
  base[0] = 1;
  for (let seg = 0; seg < count; seg += 1) base[seg + 1] = base[seg]! + given[seg]!.length + 1;
  const END = base[count]!;
  const hidden: Array<Hidden[] | undefined> = new Array<Hidden[] | undefined>(count);
  const shownLength = given.map((value) => value.length);
  /** Every range hidden so far, in the order hidden. */
  const log: Array<{ from: number; to: number }> = [];
  let applied = 0;
  /** The layouts built since the last change, by layout and stretch. */
  const views = new Map<string, View>();
  const touched = new Set<number>();
  const keyedTouched = new Set<number>();
  const layouts = glue ? 2 : 1;
  /** W and N of the cost formula, and how often this document has passed W_max. */
  let work = 0;
  let longest = END;
  let level = 0;
  let blockSettles = 0;
  const spend = (units: number): void => {
    work += units;
    maskingWork.spent += units;
  };
  const over = (): boolean =>
    work > (maskingWork.allowance ?? SETTLING_READINGS * DETECTORS.length * layouts * longest + SETTLING_FLOOR);

  const segOf = (place: number): number => {
    let low = 0;
    let high = count - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (base[mid]! <= place) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const offsetOf = (place: number, seg: number): number =>
    Math.min(Math.max(place - base[seg]!, 0), given[seg]!.length);
  /** The first hidden range of the list ending after `offset`. */
  const firstEndingAfter = (list: readonly Hidden[], offset: number): number => {
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (list[mid]!.end <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  /** A stretch of one string as the layout shows it; `marks` receives its markers when given. */
  const shown = (doc: boolean, seg: number, from: number, to: number, at: number, marks?: Mark[]): string => {
    const value = given[seg]!;
    const list = hidden[seg];
    if (!list || list.length === 0) {
      const plain = from === 0 && to === value.length ? value : value.slice(from, to);
      return doc ? escaped(plain) : plain;
    }
    let body = "";
    let cursor = from;
    let gain = 0;
    for (let index = firstEndingAfter(list, from); index < list.length && list[index]!.start < to; index += 1) {
      const range = list[index]!;
      if (range.start > cursor) {
        const plain = value.slice(cursor, range.start);
        body += doc ? escaped(plain) : plain;
      }
      const width = range.kind.length + MARKER_FRAME;
      gain += range.end - range.start - width;
      marks?.push({ at: at + body.length, width, hidden: range, gain });
      body += `[REDACTED:${range.kind}]`;
      cursor = range.end;
    }
    if (cursor < to) {
      const plain = value.slice(cursor, to);
      body += doc ? escaped(plain) : plain;
    }
    return body;
  };
  /** The layout from one place to another; neither lies inside a hidden range. */
  const view = (doc: boolean, from: number, to: number): View => {
    const name = `${doc ? 1 : 0}:${from}:${to}`;
    const known = views.get(name);
    if (known) return known;
    const first = segOf(from);
    const last = segOf(to);
    const made: View = {
      doc,
      from,
      to,
      text: "",
      first,
      starts: [],
      lens: [],
      offs: [],
      ends: [],
      marks: [],
      same: true,
      escapes: new Map(),
    };
    let text = from === 0 ? (doc ? glue![0]! : glue ? '"' : "") : "";
    for (let seg = first; seg <= last; seg += 1) {
      const start = seg === first ? offsetOf(from, seg) : 0;
      const end = seg === last ? offsetOf(to, seg) : given[seg]!.length;
      const marks: Mark[] | undefined = hidden[seg]?.length ? [] : undefined;
      const body = shown(doc, seg, start, end, text.length, marks);
      const decoded = end - start - (marks && marks.length > 0 ? marks[marks.length - 1]!.gain : 0);
      if (body.length !== decoded) made.same = false;
      made.starts.push(text.length);
      made.lens.push(body.length);
      made.offs.push(start);
      made.ends.push(end);
      made.marks.push(marks && marks.length > 0 ? marks : undefined);
      text += body;
      if (seg < last) text += doc ? glue![seg + 1]! : '"\n"';
    }
    if (to === END) text += doc ? glue![count]! : glue ? '"' : "";
    made.text = text;
    longest = Math.max(longest, text.length);
    views.set(name, made);
    return made;
  };
  const markersOf = (v: View): SecretRange[] => (v.spans ??= markerSpans(v.text));
  /** The string of the view an offset of its text lies in or after. */
  const stringAt = (v: View, offset: number): number => {
    let low = 0;
    let high = v.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (v.starts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return low;
  };
  const escapesOf = (v: View, at: number): EscapeIndex | undefined => {
    if (!v.doc) return undefined;
    if (!v.escapes.has(at)) v.escapes.set(at, escapeIndex(v.text.slice(v.starts[at]!, v.starts[at]! + v.lens[at]!)));
    return v.escapes.get(at);
  };
  /** The last marker of the stretch starting at or before `offset`, or -1. */
  const markBefore = (marks: readonly Mark[], offset: number): number => {
    let low = 0;
    let high = marks.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (marks[mid]!.at <= offset) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return found;
  };
  /**
   * An offset inside string `at` of the view as an offset of the string as given. Inside a marker or an escape it is
   * the start of what that stands for, or its end when `toEnd`.
   */
  const givenOffset = (v: View, at: number, offset: number, toEnd: boolean): number => {
    const marks = v.marks[at];
    const found = marks ? markBefore(marks, offset) : -1;
    if (found !== -1) {
      const mark = marks![found]!;
      if (offset < mark.at + mark.width) return offset === mark.at || !toEnd ? mark.hidden.start : mark.hidden.end;
    }
    const decoded = decodedOffset(escapesOf(v, at), offset - v.starts[at]!, toEnd);
    return v.offs[at]! + decoded + (found === -1 ? 0 : marks![found]!.gain);
  };
  /** A place as an offset of the view's text; the place lies in the view and inside no hidden range. */
  const offsetIn = (v: View, place: number): number => {
    if (place <= v.from) return place === 0 || v.from !== 0 ? 0 : v.starts[0]!;
    if (place >= v.to)
      return place === END || v.to !== END
        ? v.text.length
        : v.starts[v.starts.length - 1]! + v.lens[v.lens.length - 1]!;
    const seg = segOf(place);
    const at = seg - v.first;
    const offset = offsetOf(place, seg);
    const marks = v.marks[at];
    let gain = 0;
    if (marks) {
      // The last marker whose range ends at or before the offset.
      let low = 0;
      let high = marks.length - 1;
      let found = -1;
      while (low <= high) {
        const mid = (low + high) >> 1;
        if (marks[mid]!.hidden.end <= offset) {
          found = mid;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }
      if (found !== -1) gain = marks[found]!.gain;
    }
    return v.starts[at]! + writtenOffset(escapesOf(v, at), offset - v.offs[at]! - gain);
  };
  /** An offset of the view's text as a place: rounded down, or up when `toEnd`, where it lies inside a unit. */
  const placeOf = (v: View, offset: number, toEnd: boolean): number => {
    if (offset <= 0) return v.from;
    if (offset >= v.text.length) return v.to;
    if (offset < v.starts[0]!) return toEnd ? base[v.first]! + v.offs[0]! : v.from;
    const at = stringAt(v, offset);
    const seg = v.first + at;
    if (offset > v.starts[at]! + v.lens[at]!) {
      if (!toEnd) return base[seg]! + v.ends[at]!;
      return at + 1 < v.starts.length ? base[seg + 1]! + v.offs[at + 1]! : v.to;
    }
    return base[seg]! + givenOffset(v, at, offset, toEnd);
  };
  /** A place at least `need` characters of either layout before `place`, at the edge of what is hidden there. */
  const walkLeft = (place: number, need: number): number => {
    if (place <= 0) return 0;
    let seg = segOf(place);
    let offset = offsetOf(place, seg);
    for (;;) {
      const list = hidden[seg];
      let index = list ? firstEndingAfter(list, offset) - 1 : -1;
      if (list && index + 1 < list.length && list[index + 1]!.start < offset) offset = list[index + 1]!.start;
      for (;;) {
        const floor = index >= 0 ? list![index]!.end : 0;
        const take = Math.min(need, offset - floor);
        offset -= take;
        need -= take;
        if (need <= 0) {
          const code = given[seg]!.charCodeAt(offset);
          if (offset > floor && code >= 0xdc00 && code <= 0xdfff) offset -= 1;
          return base[seg]! + offset;
        }
        if (index < 0) break;
        offset = list![index]!.start;
        need -= list![index]!.kind.length + MARKER_FRAME;
        index -= 1;
        if (need <= 0) return base[seg]! + offset;
      }
      if (seg === 0) return 0;
      seg -= 1;
      need -= 1;
      offset = given[seg]!.length;
      if (need <= 0) return base[seg]! + offset;
    }
  };
  const walkRight = (place: number, need: number): number => {
    if (place >= END) return END;
    let seg = segOf(place);
    let offset = offsetOf(place, seg);
    for (;;) {
      const list = hidden[seg];
      let index = list ? firstEndingAfter(list, offset) : 0;
      if (list && index < list.length && list[index]!.start < offset) {
        offset = list[index]!.end;
        index += 1;
      }
      const length = given[seg]!.length;
      for (;;) {
        const ceiling = list && index < list.length ? list[index]!.start : length;
        const take = Math.min(need, ceiling - offset);
        offset += take;
        need -= take;
        if (need <= 0) {
          const code = given[seg]!.charCodeAt(offset);
          if (offset < ceiling && code >= 0xdc00 && code <= 0xdfff) offset += 1;
          return base[seg]! + offset;
        }
        if (!list || index >= list.length) break;
        offset = list[index]!.end;
        need -= list[index]!.kind.length + MARKER_FRAME;
        index += 1;
        if (need <= 0) return base[seg]! + offset;
      }
      if (seg === count - 1) return END;
      seg += 1;
      need -= 1;
      offset = 0;
      if (need <= 0) return base[seg]! + offset;
    }
  };

  /**
   * Cuts ranges of a view's text back to the strings they cover, each under its own kind and unmerged. One cursor
   * over the markers serves every range, so ranges given in order cost the markers they pass once.
   */
  const cutEach = (v: View, ranges: Piece[]): Piece[] => {
    const pieces: Piece[] = [];
    if (ranges.length === 0) return pieces;
    const all = markersOf(v);
    let span = 0;
    for (const range of ranges) {
      const kind = range.kind;
      for (let at = stringAt(v, range.start); at < v.starts.length && v.starts[at]! < range.end; at += 1) {
        const segStart = v.starts[at]!;
        const segEnd = segStart + v.lens[at]!;
        let start = Math.max(range.start, segStart);
        let end = Math.min(range.end, segEnd);
        if (end <= start) continue;
        // A name the range only passes over is left as it is.
        if (named[v.first + at] && range.start < segStart && range.end > segEnd) continue;
        const escapes = escapesOf(v, at);
        if (escapes) {
          // An escape is a unit: the piece takes all of one it reaches into.
          const first = escapeBefore(escapes, start - segStart);
          if (first !== -1) {
            const from = escapes.at[first]!;
            const width = escapes.extra[first]! - (first === 0 ? 0 : escapes.extra[first - 1]!) + 1;
            if (start - segStart < from + width) start = segStart + from;
          }
          const last = escapeBefore(escapes, end - segStart);
          if (last !== -1) {
            const from = escapes.at[last]!;
            const width = escapes.extra[last]! - (last === 0 ? 0 : escapes.extra[last - 1]!) + 1;
            if (end - segStart < from + width) end = segStart + from + width;
          }
        }
        while (span > 0 && all[span - 1]!.end > start) span -= 1;
        while (span < all.length && all[span]!.end <= start) span += 1;
        let covered = 0;
        for (let index = span; index < all.length && all[index]!.start < end; index += 1) {
          const marker = all[index]!;
          if (marker.start < start) start = marker.start;
          if (marker.end > end) end = marker.end;
          covered += marker.end - marker.start;
        }
        // A piece of nothing but markers hides nothing new.
        if (end - start > covered) pieces.push({ start, end, kind });
      }
    }
    return pieces;
  };
  /** The same for ranges of one kind, merged into pieces in order. */
  const cut = (v: View, ranges: SecretRange[], kind: SensitiveDataKind): Piece[] =>
    mergePieces(
      cutEach(
        v,
        ranges.map((range) => ({ start: range.start, end: range.end, kind })),
      ),
    );
  /** Pieces of a view's text as ranges of the strings as given. */
  const rangesOf = (v: View, pieces: readonly Piece[], into: Array<Hidden & { seg: number }>): void => {
    for (const piece of pieces) {
      const at = stringAt(v, piece.start);
      into.push({
        seg: v.first + at,
        start: givenOffset(v, at, piece.start, false),
        end: givenOffset(v, at, piece.end, true),
        kind: piece.kind,
      });
    }
  };
  /**
   * Hides ranges: interval insertion with merge. Ranges that overlap become one under the kind of the first, and a
   * range takes the place of the hidden ranges it covers.
   */
  const hide = (ranges: Array<Hidden & { seg: number }>): void => {
    if (ranges.length === 0) return;
    for (let index = 1; index < ranges.length; index += 1) {
      const before = ranges[index - 1]!;
      const here = ranges[index]!;
      if (here.seg < before.seg || (here.seg === before.seg && here.start < before.start)) {
        ranges.sort((a, b) => a.seg - b.seg || a.start - b.start);
        break;
      }
    }
    for (let index = 0; index < ranges.length;) {
      const seg = ranges[index]!.seg;
      const fresh: Hidden[] = [];
      for (; index < ranges.length && ranges[index]!.seg === seg; index += 1) {
        const range = ranges[index]!;
        const last = fresh[fresh.length - 1];
        if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
        else fresh.push({ start: range.start, end: range.end, kind: range.kind });
      }
      const old = hidden[seg] ?? [];
      spend(old.length);
      const next: Hidden[] = [];
      let at = 0;
      let length = shownLength[seg]!;
      for (const range of fresh) {
        while (at < old.length && old[at]!.end <= range.start) next.push(old[at++]!);
        for (; at < old.length && old[at]!.start < range.end; at += 1) {
          const gone = old[at]!;
          range.start = Math.min(range.start, gone.start);
          range.end = Math.max(range.end, gone.end);
          length += gone.end - gone.start - (gone.kind.length + MARKER_FRAME);
        }
        length += range.kind.length + MARKER_FRAME - (range.end - range.start);
        next.push(range);
        log.push({ from: base[seg]! + range.start, to: base[seg]! + range.end });
      }
      while (at < old.length) next.push(old[at++]!);
      hidden[seg] = next;
      shownLength[seg] = length;
      applied += fresh.length;
      touched.add(seg);
      keyedTouched.add(seg);
    }
    views.clear();
  };

  /**
   * Replaces the writers' blocks, once, before any detector changes the text.
   *
   * A block is two tags paired as brackets inside one interval the write authorises: both tags and all that lies
   * between them are in the interval. A tag outside every interval is text, whoever wrote it.
   *
   * Hiding a block must not uncover or cut short a secret. The content rules read the strings twice, each time whole
   * and on their own: as written, and as they read with the blocks hidden. What either reading hides joins the
   * blocks, and the union of all those intervals (sorted and merged) is replaced in one step, so no reading sees
   * what another replaced. The result hides whatever the content rules hide without the blocks, and whatever they
   * hide after the blocks.
   */
  const applyBlocks = (): void => {
    const v = view(false, 0, END);
    const blocks: SecretRange[] = [];
    const loose: Array<{ at: number; seg: number; closing: boolean }> = [];
    let opens: Array<{ at: number; seg: number }> = [];
    let group: number | undefined;
    const leave = (): void => {
      for (const open of opens) loose.push({ at: open.at, seg: open.seg, closing: false });
      opens = [];
    };
    for (let seg = 0; seg < count; seg += 1) {
      const value = given[seg]!;
      const spans = authorized ? authorized[seg] : [{ group: -1 - seg, start: 0, end: value.length }];
      if (!spans) continue;
      for (const span of spans) {
        if (span.group !== group) leave();
        group = span.group;
        if (span.whole) {
          blocks.push({ start: v.starts[seg]! + span.start, end: v.starts[seg]! + span.end });
          continue;
        }
        PRIVATE_TAG.lastIndex = span.start;
        if (value.indexOf("<", span.start) === -1) continue;
        for (let match = PRIVATE_TAG.exec(value); match; match = PRIVATE_TAG.exec(value)) {
          const end = match.index + match[0].length;
          if (end > span.end) break;
          const at = v.starts[seg]! + match.index;
          if (match[1] !== "/") {
            opens.push({ at, seg });
            continue;
          }
          const open = opens.pop();
          if (!open) {
            loose.push({ at, seg, closing: true });
            continue;
          }
          while (blocks.length > 0 && blocks[blocks.length - 1]!.start > open.at) blocks.pop();
          blocks.push({ start: open.at, end: v.starts[seg]! + end });
        }
      }
    }
    leave();
    if (input.blocksOut) for (const block of blocks) input.blocksOut.push(block);
    if (blocks.length === 0 && (loose.length === 0 || !input.unpaired)) return;
    // Private blocks go first, so where a block and a credential start together the piece is a private block.
    const blockPieces = cut(v, blocks, "private_block");
    let pieces = blockPieces.slice();
    /** What the content rules alone hide in `texts`, as pieces of this text; `at` maps an offset of a string back. */
    const read = (texts: string[], at: (seg: number, offset: number, end: boolean) => number): void => {
      const result = maskStream({
        texts,
        keyOf,
        named,
        stays,
        authorized: texts.map(() => undefined),
        // The same field under the same length limit: what the limit cuts is part of what the reading hides.
        ...(limitOf ? { limitOf } : {}),
        ...(glue ? { glue } : {}),
      });
      if (!result) return;
      blockSettles += result.settles;
      const hits: Piece[] = [];
      for (let seg = 0; seg < count; seg += 1) {
        if (result.texts[seg] === texts[seg]) continue;
        const origins = result.made.get(seg);
        if (!origins) continue;
        const found = markerSpans(result.texts[seg]!);
        origins.forEach((origin, ordinal) => {
          if (!origin) return;
          const marker = found[ordinal]!;
          const kind = result.texts[seg]!.slice(marker.start + REDACTED_MARKER_PREFIX.length, marker.end - 1);
          const range = {
            start: v.starts[seg]! + at(seg, origin.start, false),
            end: v.starts[seg]! + at(seg, origin.end, true),
          };
          hits.push({ ...range, kind: kind as SensitiveDataKind });
        });
      }
      for (const part of cutEach(v, hits)) pieces.push(part);
    };
    read(given.slice(), (_seg, offset) => offset);
    if (blockPieces.length > 0) {
      // The same strings with the blocks hidden; per string, which stretch stands for which block.
      const marker = "[REDACTED:private_block]";
      const hiddenTexts = given.slice();
      const stands = new Map<number, Array<{ start: number; end: number; from: number; to: number }>>();
      for (let index = 0; index < blockPieces.length;) {
        const seg = stringAt(v, blockPieces[index]!.start);
        const value = given[seg]!;
        const list: Array<{ start: number; end: number; from: number; to: number }> = [];
        let output = "";
        let cursor = 0;
        for (; index < blockPieces.length && blockPieces[index]!.start < v.starts[seg]! + v.lens[seg]!; index += 1) {
          const from = blockPieces[index]!.start - v.starts[seg]!;
          const to = blockPieces[index]!.end - v.starts[seg]!;
          output += value.slice(cursor, from);
          list.push({ start: output.length, end: output.length + marker.length, from, to });
          output += marker;
          cursor = to;
        }
        hiddenTexts[seg] = output + value.slice(cursor);
        stands.set(seg, list);
      }
      read(hiddenTexts, (seg, offset, end) => {
        const list = stands.get(seg);
        if (!list) return offset;
        let low = 0;
        let high = list.length - 1;
        let found = -1;
        while (low <= high) {
          const mid = (low + high) >> 1;
          if (end ? list[mid]!.start < offset : list[mid]!.start <= offset) {
            found = mid;
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        if (found === -1) return offset;
        const stand = list[found]!;
        if (end ? offset <= stand.end : offset < stand.end) return end ? stand.to : stand.from;
        return stand.to + (offset - stand.end);
      });
    }
    pieces = mergePieces(pieces);
    if (input.unpaired) {
      loose.sort((a, b) => a.at - b.at);
      let at = 0;
      for (const tag of loose) {
        while (at < pieces.length && pieces[at]!.end <= tag.at) at += 1;
        if (at < pieces.length && pieces[at]!.start <= tag.at) continue;
        input.unpaired.push({ seg: tag.seg, closing: tag.closing });
      }
    }
    if (blockPieces.length > 0) {
      const ranges: Array<Hidden & { seg: number }> = [];
      rangesOf(v, pieces, ranges);
      hide(ranges);
    }
  };

  /** Per layout and detector: how much of `log` it has read, what it matched, and whether its literal was seen. */
  const readTo: number[][] = [];
  const matched: Array<Array<Matches | undefined>> = [];
  const armed: boolean[][] = [];
  for (let layout = 0; layout < layouts; layout += 1) {
    readTo.push(new Array<number>(DETECTORS.length).fill(0));
    matched.push(new Array<Matches | undefined>(DETECTORS.length).fill(undefined));
    armed.push(new Array<boolean>(DETECTORS.length).fill(false));
  }
  /** The start of the leftmost earlier match lying across `place`, and so on from there; `place` when none does. */
  const resumeAt = (list: Matches, place: number): number => {
    for (;;) {
      let low = 0;
      let high = list.starts.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (list.starts[mid]! < place) low = mid + 1;
        else high = mid;
      }
      if (low === 0 || list.top[low - 1]! <= place) return place;
      let first = 0;
      high = low - 1;
      while (first < high) {
        const mid = (first + high) >> 1;
        if (list.top[mid]! > place) high = mid;
        else first = mid + 1;
      }
      place = list.starts[first]!;
    }
  };
  /** The first place at or after `place` that no earlier match lies across. */
  const settledAt = (list: Matches, place: number): number => {
    for (;;) {
      let low = 0;
      let high = list.starts.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (list.starts[mid]! < place) low = mid + 1;
        else high = mid;
      }
      if (low === 0 || list.top[low - 1]! <= place) return place;
      place = list.top[low - 1]!;
    }
  };
  const replaceMatches = (list: Matches, from: number, to: number, starts: number[], ends: number[]): void => {
    let first = 0;
    let high = list.starts.length;
    while (first < high) {
      const mid = (first + high) >> 1;
      if (list.starts[mid]! < from) first = mid + 1;
      else high = mid;
    }
    let last = first;
    high = list.starts.length;
    while (last < high) {
      const mid = (last + high) >> 1;
      if (list.starts[mid]! < to) last = mid + 1;
      else high = mid;
    }
    // Not `splice(…, ...starts)`: one reading of a long text finds more matches than a call takes arguments.
    list.starts = list.starts.slice(0, first).concat(starts, list.starts.slice(last));
    list.ends = list.ends.slice(0, first).concat(ends, list.ends.slice(last));
    spend(list.starts.length);
    list.top.length = first;
    let top = first === 0 ? 0 : list.top[first - 1]!;
    for (let index = first; index < list.ends.length; index += 1) {
      top = Math.max(top, list.ends[index]!);
      list.top.push(top);
    }
  };
  /** One detector's reader, which puts what it finds into `pieces`. */
  const readerOf = (index: number, pieces: Array<Hidden & { seg: number }>): Read => {
    const detector = DETECTORS[index]!;
    return (v, from, until, found) => {
      const ranges: SecretRange[] = [];
      let enough = true;
      eachMatch(detector, READS_PAST[index]!, v.text, from, (start, next, seen, range) => {
        if (start >= until()) return false;
        if (range) ranges.push(range);
        if (!found(start, Math.max(next, seen))) {
          enough = false;
          return false;
        }
        return true;
      });
      if (enough) rangesOf(v, cut(v, ranges, detector.kind), pieces);
      return enough;
    };
  };
  /** What was hidden since `since`, as places in order; a range hidden inside a wider one is read as the wider one. */
  const changedSince = (since: number): Array<{ from: number; to: number }> => {
    const changes: Array<{ from: number; to: number }> = [];
    for (let at = since; at < log.length; at += 1) {
      const entry = log[at]!;
      const seg = segOf(entry.from);
      const ranges = hidden[seg]!;
      const range = ranges[firstEndingAfter(ranges, entry.from - base[seg]!)];
      changes.push(
        range && base[seg]! + range.start <= entry.from
          ? { from: base[seg]! + range.start, to: base[seg]! + range.end }
          : { from: entry.from, to: entry.to },
      );
    }
    return changes.sort((a, b) => a.from - b.from);
  };
  /** The changes from `at` on that one stretch of text covers, and that stretch; `next` is the first change left out. */
  const joinedStretch = (changes: ReadonlyArray<{ from: number; to: number }>, at: number): Stretch => {
    const margin = MAX_BOUNDED_READ + LONGEST_MARKER;
    const changed = { from: changes[at]!.from, to: changes[at]!.to };
    let left = walkLeft(changed.from, margin);
    let right = walkRight(changed.to, margin);
    // Joins the changes whose left reach lies inside the stretch. The left reach grows with where a change starts
    // and the changes are in order, so the ones that join are a prefix: galloping then bisecting finds its end in
    // O(log run) walks, where one pair of walks per change cost O(changes) walks for each detector (#675 import).
    const reaches = (index: number): boolean => walkLeft(changes[index]!.from, margin) <= right;
    at += 1;
    while (at < changes.length && reaches(at)) {
      let low = at;
      let step = 1;
      while (low + step < changes.length && reaches(low + step)) {
        low += step;
        step *= 2;
      }
      let high = Math.min(low + step, changes.length);
      while (high - low > 1) {
        const mid = (low + high) >> 1;
        if (reaches(mid)) low = mid;
        else high = mid;
      }
      for (; at <= low; at += 1) changed.to = Math.max(changed.to, changes[at]!.to);
      right = walkRight(changed.to, margin);
    }
    return { from: changed.from, to: changed.to, left, right, next: at };
  };
  /** One detector reads again around one stretch of changes, growing the view until its earlier matches resume. */
  const reread = ({ index, layout, list, read }: Rereading, stretch: Stretch): void => {
    const detector = DETECTORS[index]!;
    const reading = READINGS[index]!;
    const doc = layout === 1;
    const margin = MAX_BOUNDED_READ + LONGEST_MARKER;
    const changed = { from: stretch.from, to: stretch.to };
    let { left, right } = stretch;
    for (;;) {
      const v = view(doc, left, right);
      maskingWork.scanned += v.text.length;
      spend(v.text.length);
      if (over()) return;
      // No literal anywhere in the first reading, and hiding only puts markers where text was: a marker completes
      // none of these detectors' wordings (`tests/storage/adv675-p10-written-form.test.ts` pins that to the table).
      if (reading.repeats && !armed[layout]![index]) return;
      const text = v.text;
      // Where no attempt can reach the change from, then back to the start of a match lying across that place.
      const reach = reachLeft(text, offsetIn(v, changed.from), reading);
      if (reach < LONGEST_MARKER && left > 0) {
        left = walkLeft(left, 2 * (changed.from - left) + margin);
        continue;
      }
      const from = resumeAt(list, placeOf(v, reach, false));
      if (from < left || (left > 0 && offsetIn(v, from) < reading.back + LONGEST_MARKER)) {
        left = walkLeft(Math.min(from, left), 2 * reading.back + 2 * LONGEST_MARKER);
        continue;
      }
      // Past the change by what an attempt reads behind it, at a place the earlier matches resume from.
      let until = settledAt(list, placeOf(v, Math.min(text.length, offsetIn(v, changed.to) + reading.back + 1), true));
      const covers = (): boolean => {
        if (right === END) return true;
        if (until > right) return false;
        return reachRight(text, offsetIn(v, until), reading) + LONGEST_MARKER < text.length;
      };
      const grow = (): void => {
        right = walkRight(Math.max(right, until), 2 * (right - changed.to) + margin);
      };
      if (!covers()) {
        grow();
        continue;
      }
      const starts: number[] = [];
      const ends: number[] = [];
      let untilOffset = offsetIn(v, until);
      const whole =
        !detector.literal.test(text) ||
        read(
          v,
          offsetIn(v, from),
          () => untilOffset,
          (start, seen) => {
            if (seen >= text.length && right !== END) return false;
            starts.push(placeOf(v, start, false));
            ends.push(placeOf(v, seen, true));
            if (seen > untilOffset) {
              until = settledAt(list!, placeOf(v, seen, true));
              if (!covers()) return false;
              untilOffset = offsetIn(v, until);
            }
            return true;
          },
        );
      if (!whole) {
        grow();
        continue;
      }
      replaceMatches(list, from, until, starts, ends);
      return;
    }
  };
  /**
   * One detector reads one layout: all of it the first time, afterwards around what was hidden since it last read.
   * `known` is whether its literal is in the text, when an earlier layout of the same strings already told.
   */
  const detect = (index: number, layout: number, pieces: Array<Hidden & { seg: number }>, known?: boolean): boolean => {
    const detector = DETECTORS[index]!;
    const doc = layout === 1;
    const since = readTo[layout]![index]!;
    readTo[layout]![index] = log.length;
    let list = matched[layout]![index];
    const read = readerOf(index, pieces);
    if (!list || maskingWork.everywhere) {
      if (list && since === log.length) return armed[layout]![index]!;
      const v = view(doc, 0, END);
      const literal = known ?? detector.literal.test(v.text);
      if (known === undefined) maskingWork.scanned += v.text.length;
      armed[layout]![index] = literal;
      list = { starts: [], ends: [], top: [] };
      matched[layout]![index] = list;
      if (!literal) return false;
      const starts = list.starts;
      const ends = list.ends;
      read(
        v,
        0,
        () => Infinity,
        (start, seen) => {
          starts.push(placeOf(v, start, false));
          ends.push(placeOf(v, seen, true));
          return true;
        },
      );
      replaceMatches(list, 0, 0, [], []);
      return true;
    }
    const changes = changedSince(since);
    for (let at = 0; at < changes.length && !over();) {
      const stretch = joinedStretch(changes, at);
      reread({ index, layout, list, read }, stretch);
      at = stretch.next;
    }
    return armed[layout]![index]!;
  };
  /**
   * Runs every detector over one layout, in table order: a later detector reads what an earlier one hid (an AWS
   * secret is known by the access key marker before it).
   */
  const sweep = (layout: number, known?: readonly boolean[]): boolean[] =>
    DETECTORS.map((_detector, index) => {
      const pieces: Array<Hidden & { seg: number }> = [];
      const literal = detect(index, layout, pieces, known?.[index]);
      hide(pieces);
      return literal;
    });

  /** The values whose key's rule may read them: a question about the key alone, asked once. */
  const keyed = new Set<number>();
  for (let seg = 0; seg < count; seg += 1) {
    const key = keyOf[seg];
    if (key !== undefined && mayBeKeyed(key)) keyed.add(seg);
  }
  for (const seg of keyed) keyedTouched.add(seg);
  const limited: number[] = [];
  if (limitOf) for (let seg = 0; seg < count; seg += 1) if (limitOf[seg] !== undefined) limited.push(seg);
  /** The strings the key's rule takes whole, judged on the values as they stand. */
  const keyedWholes = (): Set<number> => {
    const whole = new Set<number>();
    for (const seg of keyedTouched) {
      if (!keyed.has(seg)) continue;
      spend(shownLength[seg]!);
      if (keyedWhole(keyOf[seg]!, shown(false, seg, 0, given[seg]!.length, 0))) whole.add(seg);
    }
    keyedTouched.clear();
    return whole;
  };
  /** Puts one marker over the tail of a value longer than its limit, so it fits; the next pass sees what is left. */
  const cutTail = (seg: number, value: string, limit: number, pieces: Array<Hidden & { seg: number }>): void => {
    const kind = lastMarkerKind(value);
    let from = Math.max(0, limit - `[REDACTED:${kind}]`.length);
    for (const span of markerSpans(value)) if (span.start < from && span.end > from) from = span.start;
    // A surrogate pair is one character: the cut never leaves half of one before the marker.
    const code = value.charCodeAt(from - 1);
    if (code >= 0xd800 && code <= 0xdbff) from -= 1;
    const v = view(false, base[seg]!, base[seg]! + given[seg]!.length);
    rangesOf(v, [{ start: from, end: value.length, kind }], pieces);
  };
  /** What the rules on a whole value hide at the end of a pass: the key's rule, else the length limit. */
  const valueRules = (ends: Iterable<number>, whole: ReadonlySet<number>): Array<Hidden & { seg: number }> => {
    const pieces: Array<Hidden & { seg: number }> = [];
    for (const seg of ends) {
      const length = given[seg]!.length;
      if (shownLength[seg] === 0) continue;
      const ranges = hidden[seg];
      if (ranges?.length === 1 && ranges[0]!.start === 0 && ranges[0]!.end === length) continue;
      const limit = limitOf?.[seg];
      const isWhole = whole.has(seg);
      if (!isWhole && (limit === undefined || shownLength[seg]! <= limit)) continue;
      spend(shownLength[seg]!);
      const value = shown(false, seg, 0, length, 0);
      if (ONE_MARKER.test(value)) continue;
      if (isWhole) {
        pieces.push({ seg, start: 0, end: length, kind: "environment_secret" });
        continue;
      }
      cutTail(seg, value, limit!, pieces);
    }
    return pieces;
  };
  /**
   * For a document whose work passed W_max: one range over all of it, cut to its strings, so each becomes a single
   * marker. A string that `stays` is only passed over the first time. False when none was left: nothing remains to be
   * found.
   */
  const settle = (): boolean => {
    level += 1;
    maskingWork.settled += 1;
    const all: Array<Hidden & { seg: number }> = [];
    let namesLeft = false;
    for (let seg = 0; seg < count; seg += 1) {
      const length = given[seg]!.length;
      const value = shown(false, seg, 0, length, 0);
      if (length === 0 || ONE_MARKER.test(value)) continue;
      if (level === 1 && stays[seg] && !TEXT_AFTER_MARKER.test(value)) namesLeft = true;
      else all.push({ seg, start: 0, end: length, kind: "environment_secret" });
    }
    hide(all);
    work = 0;
    // The detectors start over: a change one of them had not reached when the work ran out is still read.
    for (const layout of matched) layout.fill(undefined);
    return namesLeft;
  };
  /** Whether the pass that began at `appliedBefore` was the last; a document past W_max is settled first. */
  const isDone = (appliedBefore: number): boolean => (over() ? !settle() : applied === appliedBefore);
  for (let pass = 1; ; pass += 1) {
    maskingWork.generations += 1;
    const appliedBefore = applied;
    // The key's rule judges the value as the pass found it, and is applied after the content rules, so a value that
    // is one known secret keeps that secret's kind.
    const whole = keyedWholes();
    // The authorised intervals are in the offsets of the strings as given, so the blocks are read in the first pass only.
    if (pass === 1) applyBlocks();
    const appliedBeforeSweep = applied;
    const literals = sweep(0);
    if (glue) {
      const same = pass === 1 && applied === appliedBeforeSweep && view(true, 0, END).same;
      // No literal spans a quote, so the glue cannot hold or join one: the same strings hold the same literals.
      sweep(1, same ? literals : undefined);
    }
    const ends = new Set<number>(pass === 1 ? limited : []);
    for (const seg of touched) ends.add(seg);
    for (const seg of whole) ends.add(seg);
    touched.clear();
    hide(valueRules(ends, whole));
    if (isDone(appliedBefore)) break;
  }
  if (applied === 0) return undefined;
  const texts = given.slice();
  const redactions = emptyRedactions();
  /**
   * Per string and per marker in it, the range of the string as given that this run put the marker in place of; none
   * for a marker that came with the input. A string not listed holds only markers that came with the input.
   */
  const made = new Map<number, Array<SecretRange | undefined>>();
  for (let seg = 0; seg < count; seg += 1) {
    const ranges = hidden[seg];
    if (!ranges || ranges.length === 0) continue;
    const marks: Mark[] = [];
    const value = shown(false, seg, 0, given[seg]!.length, 0, marks);
    texts[seg] = value;
    const origins: Array<SecretRange | undefined> = [];
    let at = 0;
    for (const span of markerSpans(value)) {
      if (at < marks.length && marks[at]!.at === span.start) {
        const range = marks[at]!.hidden;
        origins.push({ start: range.start, end: range.end });
        addRedaction(redactions, range.kind);
        at += 1;
      } else {
        origins.push(undefined);
      }
    }
    made.set(seg, origins);
  }
  return { texts, redactions, made, settles: level + blockSettles };
}

/**
 * What one text is masked to, and for each marker the masking made, the range of `input` the marker stands for, in
 * order. `spans` are the intervals the write authorises; none reads the text by the content rules alone.
 *
 * @internal test-only
 */
export function maskedRanges(
  input: string,
  spans: readonly AuthorizedSpan[] | undefined,
  limit?: number,
): { value: string; ranges: Array<SecretRange & { kind?: SensitiveDataKind }>; blocks: SecretRange[] } {
  const blocks: SecretRange[] = [];
  const result = maskStream({
    blocksOut: blocks,
    texts: [input],
    keyOf: [undefined],
    named: [false],
    stays: [false],
    authorized: [spans],
    ...(limit === undefined ? {} : { limitOf: [limit] }),
  });
  if (!result) return { value: input, ranges: [], blocks };
  const value = result.texts[0]!;
  const markers = markerSpans(value);
  // Each marker the masking made, with the range of `input` it stands for and the kind it carries.
  const ranges: Array<SecretRange & { kind?: SensitiveDataKind }> = [];
  (result.made.get(0) ?? []).forEach((range, ordinal) => {
    const marker = markers[ordinal];
    if (!range || !marker) return;
    ranges.push({
      ...range,
      kind: value.slice(marker.start + REDACTED_MARKER_PREFIX.length, marker.end - 1) as SensitiveDataKind,
    });
  });
  return { value, blocks, ranges };
}

/** A masked text one write made, with the private tags the write wrote that pair with no other tag it wrote. */
export interface WrittenText extends RedactedText {
  unclosed: number;
  stray: number;
}

function maskText(input: string, spans: readonly AuthorizedSpan[] | undefined, limit?: number): WrittenText {
  if (!mayContainSecret(input) && !spans?.some((span) => span.whole || PRIVATE_TAG_TEST.test(input))) {
    return { value: input, redactions: emptyRedactions(), unclosed: 0, stray: 0 };
  }
  const unpaired: UnpairedTag[] = [];
  const result = maskStream({
    texts: [input],
    keyOf: [undefined],
    named: [false],
    stays: [false],
    authorized: [spans],
    unpaired,
    ...(limit === undefined ? {} : { limitOf: [limit] }),
  });
  const stray = unpaired.filter((tag) => tag.closing).length;
  const tags = { unclosed: unpaired.length - stray, stray };
  return result
    ? {
        value: result.texts[0]!,
        redactions: result.redactions,
        ...tags,
        ...(result.settles > 0 && { maskedWhole: true as const }),
      }
    : { value: input, redactions: emptyRedactions(), ...tags };
}

/**
 * The items of one field as the content rules alone store them, and where an offset of an item lies there. A field
 * stored in a document reads its list as one (`document`), a title or a summary is one text of its own. An offset
 * inside what a marker stands for moves to that marker's edge: its start for a block's start, its end for a block's
 * end (`end`); any other offset shifts by what the markers before it saved. Masking once, then O(markers) per offset.
 */
export function ruledItems(items: readonly string[], document: boolean) {
  const result = maskStream({
    ...(document ? { glue: ['["', ...items.slice(1).map(() => '","'), '"]'] } : {}),
    texts: items,
    keyOf: items.map(() => undefined),
    named: items.map(() => false),
    stays: items.map(() => false),
    authorized: items.map(() => []),
  });
  return items.map((item, seg) => {
    const value = result?.texts[seg] ?? item;
    const markers = markerSpans(value);
    const made = (result?.made.get(seg) ?? []).flatMap((range, i) => (range ? [{ range, marker: markers[i]! }] : []));
    const place = (offset: number, end: boolean): number => {
      let shift = 0;
      for (const { range, marker } of made) {
        if (end ? offset <= range.start : offset < range.start) break;
        if (end ? offset <= range.end : offset < range.end) return end ? marker.end : marker.start;
        shift = marker.end - range.end;
      }
      return offset + shift;
    };
    return { value, place };
  });
}

/** Blocks the writer selected, each one whole (`isPrivateBlock`), in order and apart: one interval each. */
export type SelectedBlocks = ReadonlyArray<readonly [number, number]>;

const selectedSpans = (selected: SelectedBlocks | undefined): AuthorizedSpan[] =>
  (selected ?? []).map(([start, end], index) => ({ group: index + 1, start, end }));

/**
 * The private tags a field sent whole holds once it is masked. A selected block is a marker by then, and so is a tag
 * a content rule hid: every tag still there is stored as text, so the count is read off the result and nothing else.
 */
function storedTags(masked: readonly string[]): { unclosed: number; stray: number } {
  const counts = { opening: 0, closing: 0 };
  for (const text of masked) countPrivateTags(text, counts);
  return { unclosed: counts.opening, stray: counts.closing };
}

/** Longest name a client, or the model behind it, may give itself. */
const CALLER_NAME_LIMIT = 100;

/**
 * The name a caller gives itself or its model, as stored. It is masked before it is cut, so the cut never leaves part
 * of a match behind.
 */
export function redactCallerName(name: string | null | undefined): RedactedText | undefined {
  const given = name?.trim();
  if (!given) return undefined;
  const masked = redactText(given, CALLER_NAME_LIMIT);
  return { value: sliceWholeCharacters(masked.value, 0, CALLER_NAME_LIMIT), redactions: masked.redactions };
}

/** What a lookup by a caller's name matches: the name as stored now, and as given, for a row stored before it was masked. */
export function storedCallerNames(name: string): string[] {
  return [...new Set([redactCallerName(name)?.value ?? name, name])];
}

/** Masks a text one write sent whole and new. */
export function redactText(input: string, limit?: number): RedactedText {
  const { value, redactions, maskedWhole } = maskText(input, [{ group: 0, start: 0, end: input.length }], limit);
  return { value, redactions, ...(maskedWhole && { maskedWhole }) };
}

/** As `redactText`, also counting the private tags the write wrote that pair with no other. */
export function redactNewText(input: string): WrittenText {
  return maskText(input, [{ group: 0, start: 0, end: input.length }]);
}

/**
 * Masks `stored + sent`, where one write sent only `sent`: the content rules read the whole string; the write
 * authorises blocks in `sent`, and in each block it selected, which may begin in `stored`.
 */
export function redactAppendedText(stored: string, sent: string, selected?: SelectedBlocks): WrittenText {
  const text = stored + sent;
  // A selected block that begins in the stored text takes what it covers; the rest of the sent text is one interval.
  // A selected block inside the sent text adds nothing to that interval.
  const spans = selectedSpans(selected).filter((span) => span.start < stored.length);
  let from = stored.length;
  for (const span of spans) from = Math.max(from, span.end);
  spans.push({ group: 0, start: from, end: text.length });
  return maskText(text, spans);
}

/**
 * Masks `next`, which one write sent whole in place of the stored text. A tag of `next` may be one the write only
 * sent back, and nothing tells which: every tag is text, except in the blocks the writer selected. Every tag the
 * result holds is reported: it is stored as text.
 */
export function redactUpdatedText(next: string, selected?: SelectedBlocks): WrittenText {
  const result = maskText(next, selectedSpans(selected));
  return { value: result.value, redactions: result.redactions, ...storedTags([result.value]) };
}

/**
 * Where the items of a list hold a copy of a block a write hid in the Session's own text (`hideSessionCopies`): the
 * same authority as the write's selection, for the same text, in another cell. A string is a list of one. One list of
 * stretches per item, in the order of `items`, apart and in order, each `[start, end]`: each is hidden whole. No
 * stretch is no authority.
 */
export type CopiedBlocks = (
  items: readonly string[],
) => ReadonlyArray<ReadonlyArray<readonly [start: number, end: number, ...rest: unknown[]]>>;

const wholeSpans = (stretches: ReturnType<CopiedBlocks>[number]): AuthorizedSpan[] =>
  stretches.map(([start, end]) => ({ group: 0, start, end, whole: true }));

/**
 * Masks a stored text read back later: content rules only. No write is being made, so nothing is authorised.
 * `blocks` is the explicit cleanup of old records (`db:redact --private-blocks`): the user authorises the text whole,
 * as the write that stored it would have been read before 1.8.
 */
export function redactStoredText(stored: string, limit?: number, blocks: boolean | CopiedBlocks = false): RedactedText {
  if (typeof blocks === "function") {
    const spans = wholeSpans(blocks([stored])[0]!);
    // No stretch is no authority to rewrite the cell, not even by the content rules.
    if (spans.length === 0) return { value: stored, redactions: emptyRedactions() };
    const { value, redactions } = maskText(stored, spans, limit);
    return { value, redactions };
  }
  const spans = blocks ? [{ group: 0, start: 0, end: stored.length }] : undefined;
  const { value, redactions } = maskText(stored, spans, limit);
  return { value, redactions };
}

export interface StoredShape {
  readonly props?: ReadonlyMap<string, StoredShape>;
  readonly item?: StoredShape;
  readonly names?: (value: string) => boolean;
  /** The names are of a closed form (an enum value, a time), not words a writer chose. */
  readonly closed?: boolean;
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
  return maskValue(input, shape, "new");
}

/** Masks a stored value read back later: content rules only. No write is being made, so nothing is authorised. */
export function redactStoredValue<T>(input: T, shape?: StoredShape): RedactedValue<T> {
  return maskValue(input, shape, "stored");
}

function maskValue<T>(input: T, shape: StoredShape | undefined, kind: "new" | "stored"): RedactedValue<T> {
  const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;
  if (typeof input === "string") {
    if (!mayHoldSecret(input)) return { value: input, redactions: emptyRedactions() };
    const result = maskStream({
      glue: ['"', '"'],
      texts: [input],
      keyOf: [undefined],
      named: [false],
      stays: [false],
      ...(kind === "stored" ? { authorized: [undefined] } : {}),
    });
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
  const context = (): WriteContext => ({ kind, tags: [] });
  return walkValue(input, literal, shape, context()) ?? walkValue(input, true, shape, context())!;
}

/** The private tags of one string, or of one list, that the write left unpaired. */
export interface UnpairedTags {
  path: string;
  unclosed: number;
  stray: number;
}

/**
 * A write being masked, and where its loose tags go. A `new` value is text the operation itself makes: every string,
 * and every list of strings as one text, is authorised whole. An `update` sends a whole field in place of the one
 * stored: nothing in it is authorised but the blocks the writer selected, and every tag the result holds is reported.
 * A `stored` value is read back with no write being made: nothing is authorised.
 */
interface WriteContext {
  kind: "new" | "update" | "stored";
  /** Per path of a string or of a list of strings, the blocks the writer selected in its text. */
  selected?: ReadonlyMap<string, SelectedBlocks>;
  tags: UnpairedTags[];
}

/**
 * Masks a document one write makes new. A list of strings is one text split into items, joined by a line break, so a
 * private block pairs across the items of one list.
 */
export function redactNewValue<T extends object>(
  input: T,
  shape?: StoredShape,
): RedactedValue<T> & { tags: UnpairedTags[] } {
  const tags: UnpairedTags[] = [];
  const result = walkValue(input, true, shape, { kind: "new", tags })!;
  return { ...result, tags };
}

/**
 * Masks a document one write sends whole in place of the stored one. A tag of it may be one the write only sent back,
 * and nothing tells which: every tag is text, except in the blocks of `selected` (per path of a string or of a list of
 * strings, offsets in its text). Every tag the result holds is reported, under its string's or its list's path.
 */
export function redactUpdatedValue<T extends object>(
  input: T,
  shape?: StoredShape,
  selected?: ReadonlyMap<string, SelectedBlocks>,
): RedactedValue<T> & { tags: UnpairedTags[] } {
  const tags: UnpairedTags[] = [];
  const result = walkValue(input, true, shape, {
    kind: "update",
    tags,
    ...(selected ? { selected } : {}),
  })!;
  return { ...result, tags };
}

/**
 * Copies a value and, when `lay` is set, lays its strings out as one document and masks it. Without `lay`, returns
 * undefined on meeting a `toJSON` method, whose JSON text is not what the copy holds.
 */
function walkValue<T>(
  input: T & object,
  lay: boolean,
  shape: StoredShape | undefined,
  written: WriteContext,
): RedactedValue<T> | undefined {
  const isContainer = (value: unknown): value is object => typeof value === "object" && value !== null;
  const glue: string[] = [];
  const texts: string[] = [];
  const keyOf: Array<string | undefined> = [];
  const isKey: boolean[] = [];
  const named: boolean[] = [];
  const stays: boolean[] = [];
  /** Where each string was copied to, so a masked one can be put in its place. */
  const slotOf: object[] = [];
  const slotKey: Array<string | number> = [];
  const authorized: Array<readonly AuthorizedSpan[] | undefined> = [];
  const paths: string[] = [];
  /** Per string that is a value, the path of the field it belongs to: its own, or its list's. */
  const fields: Array<string | undefined> = [];
  let groups = 0;
  let buffer = "";
  const segment = (
    value: string,
    target: object,
    key: string | number,
    under: string | undefined,
    asKey: boolean,
    at?: StoredShape,
    spans?: readonly AuthorizedSpan[],
    path = "",
    field = path,
  ) => {
    if (!lay) return;
    authorized.push(spans);
    paths.push(path);
    fields.push(asKey ? undefined : field);
    glue.push(buffer + '"');
    buffer = '"';
    texts.push(value);
    keyOf.push(under);
    isKey.push(asKey);
    const isName = asKey || at?.names?.(value) === true;
    named.push(isName);
    stays.push(staysWhenSettled(value, isName, at?.closed));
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
    path: string;
    /** For a list of strings one write is storing: per item, where the write authorises blocks. */
    spans?: Array<readonly AuthorizedSpan[]>;
  }
  const allStrings = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === "string");
  const write = (text: string) => {
    if (lay) buffer += text;
  };
  const open = (source: object, at: StoredShape | undefined, path: string): Frame => {
    const array = Array.isArray(source);
    write(array ? "[" : "{");
    let spans: Array<readonly AuthorizedSpan[]> | undefined;
    if (written.kind !== "stored" && allStrings(source)) {
      const blocks = written.selected?.get(path);
      if (written.kind === "new") {
        const group = (groups += 1);
        spans = source.map((item) => [{ group, start: 0, end: item.length }]);
      } else {
        // The selected blocks, cut to the items they cover; each block is one group across them.
        const before = groups;
        groups += blocks?.length ?? 0;
        spans = cutToItems(source, blocks ?? []).map((fragments) =>
          fragments.map(([start, end, block]) => ({ group: before + block + 1, start, end })),
        );
      }
    }
    return {
      path,
      ...(spans ? { spans } : {}),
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
  const root = open(input, shape, "");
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
    const path = frame.array ? `${frame.path}[${key}]` : frame.path ? `${frame.path}.${key}` : `${key}`;
    if (typeof child === "string") {
      assignChild(frame.target, key, child);
      let spans: readonly AuthorizedSpan[] | undefined;
      if (frame.spans) {
        spans = frame.spans[key as number]!;
      } else if (written.kind !== "stored") {
        const blocks = written.selected?.get(path);
        if (written.kind === "update") {
          spans = (blocks ?? []).map(([start, end]) => ({ group: (groups += 1), start, end }));
        } else {
          spans = [{ group: (groups += 1), start: 0, end: child.length }];
        }
      }
      segment(
        child,
        frame.target,
        key,
        frame.array ? undefined : (key as string),
        false,
        at,
        spans,
        path,
        frame.spans ? frame.path : path,
      );
    } else if (isContainer(child)) {
      if (ancestors.has(child)) throw new TypeError("Cannot redact a circular value.");
      if (!lay && hasToJson(child)) return undefined;
      ancestors.add(child);
      const created = open(child, at, path);
      assignChild(frame.target, key, created.target);
      frames.push(created);
    } else {
      write(omitted(child) || (typeof child === "number" && !Number.isFinite(child)) ? "null" : String(child));
      assignChild(frame.target, key, child);
    }
  }
  glue.push(buffer);
  const value = root.target as T;
  const unpaired: UnpairedTag[] = [];
  const result = lay ? maskStream({ glue, texts, keyOf, named, stays, authorized, unpaired }) : undefined;
  {
    const bySeg = new Map<number, UnpairedTags>();
    for (const tag of unpaired) {
      let entry = bySeg.get(tag.seg);
      if (!entry) bySeg.set(tag.seg, (entry = { path: paths[tag.seg]!, unclosed: 0, stray: 0 }));
      if (tag.closing) entry.stray += 1;
      else entry.unclosed += 1;
    }
    for (const entry of bySeg.values()) written.tags.push(entry);
  }
  if (written.kind === "update") {
    // A field sent whole: every tag its masked text holds is stored as text (`storedTags`), counted per field.
    const byField = new Map<string, string[]>();
    for (let seg = 0; seg < texts.length; seg += 1) {
      const field = fields[seg];
      if (field === undefined) continue;
      const held = byField.get(field);
      const masked = result?.texts[seg] ?? texts[seg]!;
      if (held) held.push(masked);
      else byField.set(field, [masked]);
    }
    written.tags.length = 0;
    for (const [path, masked] of byField) {
      const stored = storedTags(masked);
      if (stored.unclosed + stored.stray > 0) written.tags.push({ path, ...stored });
    }
  }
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
 * Per string of a document, the stretches a copy authorises. `lists` are the strings
 * a block can be copied across: the items of one array, or one value; a name or a key is in none, so it is never read.
 */
function copiedSpans(
  texts: readonly string[],
  lists: ReadonlyArray<readonly number[]>,
  blocks: CopiedBlocks,
): Array<AuthorizedSpan[] | undefined> {
  const spans: Array<AuthorizedSpan[] | undefined> = texts.map(() => undefined);
  for (const list of lists) {
    const found = blocks(list.map((seg) => texts[seg]!));
    list.forEach((seg, item) => {
      if (found[item]!.length > 0) spans[seg] = wholeSpans(found[item]!);
    });
  }
  return spans;
}

/** The explicit cleanup authorises each string whole; the strings of one list are one interval. */
function listSpans(texts: readonly string[], lists: ReadonlyArray<readonly number[]>): AuthorizedSpan[][] {
  const groups = texts.map((_text, seg) => -1 - seg);
  lists.forEach((list, index) => {
    for (const seg of list) groups[seg] = index + 1;
  });
  return texts.map((text, seg) => [{ group: groups[seg]!, start: 0, end: text.length }]);
}

const JSON_SPACING = /[ \t\n\r]+/g;
/** The text between two strings of a JSON document without the spacing JSON ignores; it holds no string, so all of it. */
function unspaced(between: string): string {
  return between.replace(JSON_SPACING, "");
}

/**
 * Stored JSON text is one document, masked with the same stream a value is masked with when it is written. What is
 * hidden depends on the document's value, not on how the text spells it: the detectors read every string as
 * `JSON.stringify` writes it and the text between strings without its spacing, so `\/`, `\u0041` and an indented
 * document are read as their plain forms. Only a string that changes is rewritten; every other character (numbers
 * beyond double precision, a repeated key, spacing, the escapes of an unchanged string) is copied as written. A
 * document none of the detectors' literals appear in is returned as is; an escape could hide a literal. `shape` is
 * the stored field's, as for `redactValue`.
 */
export function redactJsonText(
  input: string,
  shape?: StoredShape,
  blocks: boolean | CopiedBlocks = false,
): RedactedText {
  if (
    typeof blocks !== "function" &&
    !input.includes("\\") &&
    !mayContainSecret(input) &&
    !(blocks && PRIVATE_TAG_TEST.test(input))
  ) {
    return { value: input, redactions: emptyRedactions() };
  }
  try {
    JSON.parse(input);
  } catch {
    return redactStoredText(input, undefined, blocks);
  }
  const glue: string[] = [];
  const texts: string[] = [];
  /** The strings a block can be copied across (`CopiedBlocks`): each array's own strings, each object's value alone. */
  const lists: number[][] = [];
  const copies = typeof blocks === "function";
  // The explicit cleanup reads each array as one interval, as the write that stored a list did (`walkValue`).
  const listed = copies || blocks;
  const keyOf: Array<string | undefined> = [];
  const named: boolean[] = [];
  const stays: boolean[] = [];
  const bounds: number[] = [];
  const ARRAY = 1;
  const EXPECTS_KEY = 2;
  const EXPECTS_VALUE = 3;
  const frames: number[] = [ARRAY];
  const keys: Array<string | undefined> = [undefined];
  /** The list an array frame's strings join, none for an object's. */
  const listOf: Array<number[] | undefined> = [listed ? (lists[0] = []) : undefined];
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
      glue.push(unspaced(input.slice(cursor, index + 1)));
      cursor = end;
      bounds.push(index + 1, end);
      texts.push(value);
      if (frames[top] === EXPECTS_KEY) {
        keys[top] = value;
        frames[top] = EXPECTS_VALUE;
        keyOf.push(undefined);
        named.push(true);
        stays.push(staysWhenSettled(value, true, false));
      } else {
        keyOf.push(frames[top] === EXPECTS_VALUE ? keys[top] : undefined);
        const at = child(top);
        const isName = at?.names?.(value) === true;
        named.push(isName);
        stays.push(staysWhenSettled(value, isName, at?.closed));
        if (listed && !isName) (listOf[top] ?? lists[lists.push([]) - 1]!).push(texts.length - 1);
      }
      index = end;
    } else if (code === 123 || code === 91) {
      shapes.push(child(frames.length - 1));
      frames.push(code === 123 ? EXPECTS_KEY : ARRAY);
      keys.push(undefined);
      listOf.push(listed && code === 91 ? lists[lists.push([]) - 1] : undefined);
    } else if (code === 125 || code === 93) {
      frames.pop();
      keys.pop();
      shapes.pop();
      listOf.pop();
    } else if (code === 44 && frames[frames.length - 1] === EXPECTS_VALUE) {
      frames[frames.length - 1] = EXPECTS_KEY;
    }
  }
  glue.push(unspaced(input.slice(cursor)));
  const copied = copies ? copiedSpans(texts, lists, blocks) : undefined;
  if (copied && !copied.some(Boolean)) return { value: input, redactions: emptyRedactions() };
  const result = maskStream({
    glue,
    texts,
    keyOf,
    named,
    stays,
    ...(copied
      ? { authorized: copied }
      : blocks
        ? { authorized: listSpans(texts, lists) }
        : { authorized: texts.map(() => undefined) }),
  });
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
