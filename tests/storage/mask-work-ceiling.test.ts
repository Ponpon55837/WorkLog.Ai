// The work of masking one document has a ceiling (`maskingWork.spent`); under it the result is the fixed point, over it
// every string is one marker. Synthetic data only; credential shapes are put together at run time.
//
// Larger sample: MASK_CEILING_N=20000 pnpm exec vitest run --root . --config packages/storage/vitest.config.ts tests/storage/mask-work-ceiling.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ONE_MARKER,
  detectorReadings,
  maskingWork,
  redactJsonText,
  redactNewText,
  redactText,
} from "../../packages/storage/src/secret-redaction.js";
import { glueFragments, randomJsonValue, seededRandom } from "./fixtures/redaction-fragments.js";

const N = Number(process.env.MASK_CEILING_N ?? 1200);
const PREFIX = ["AI", "za-"].join("");
const KEY = ["AI", "za", "Zx9Kq7Lm2Pv4Rt8Wb3Nd6Hs1Jf5Gc0Ye7Ua9"].join("").slice(0, 39);
const CLOSED = "[REDACTED:environment_secret]";
const CONNECTION = ["x://", "u:"].join("");
const OPENERS = [CONNECTION, "eyJ", "token=$", "cookie: ", ["-----BEGIN ", "PRIVATE KEY-----"].join(""), ""];

/** A text whose masking takes one pass per prefix. */
const chain = (opener: string, length: number): string => opener + PREFIX.repeat(Math.ceil(length / PREFIX.length));
const ceiling = (length: number, layouts: number): number => 8 * detectorReadings().length * layouts * length + 2 ** 24;

/** `run` with the counters at zero, under `allowance` instead of the ceiling when one is given. */
function measured<T>(run: () => T, allowance?: number): { result: T; spent: number; settled: number } {
  maskingWork.spent = 0;
  maskingWork.settled = 0;
  maskingWork.allowance = allowance;
  try {
    const result = run();
    return { result, spent: maskingWork.spent, settled: maskingWork.settled };
  } finally {
    maskingWork.allowance = undefined;
  }
}
const unbounded = <T>(run: () => T) => measured(run, Infinity);

afterEach(() => {
  maskingWork.allowance = undefined;
});

describe("under the ceiling", () => {
  it(`gives what masking without a ceiling gives, and never reaches it, for ${N} random inputs`, () => {
    const random = seededRandom(675);
    for (let i = 0; i < N; i += 1) {
      const text = i % 2 ? JSON.stringify(randomJsonValue(random)) : glueFragments(random, 30);
      const run = () => (i % 2 ? redactJsonText(text) : redactText(text));
      const bounded = measured(run);
      expect(bounded.settled).toBe(0);
      expect(bounded.result).toEqual(unbounded(run).result);
    }
  });

  it("holds for work equal to the ceiling and not for one unit more", () => {
    const text = chain(CONNECTION, 2000);
    const exact = unbounded(() => redactText(text));
    const at = measured(() => redactText(text), exact.spent);
    expect([at.settled, at.result]).toEqual([0, exact.result]);
    const past = measured(() => redactText(text), exact.spent - 1);
    expect([past.settled, past.result.value]).toEqual([1, CLOSED]);
  });
});

describe("a match the view ends inside", () => {
  // The first re-read ends before the `>` that the whole value is turned down for.
  const awsName = ["aws_secret_", "access_key"].join("");
  const sent = `db_password=y://u:p"${awsName}=${"Ab/".repeat(13)}+${PREFIX.repeat(40)}"zz@h${"aB3".repeat(400)}>x`;

  it("is judged on the whole of it, not on the part that was in the view", () => {
    const { result, settled } = measured(() => redactText(sent));
    expect(settled).toBe(0);
    expect(result.value).toBe(`db_password=y://u:[REDACTED:connection_string_password]@h${"aB3".repeat(400)}>x`);
    maskingWork.everywhere = true;
    expect(redactText(sent)).toEqual(result);
    maskingWork.everywhere = false;
  });
});

describe("over the ceiling", () => {
  it.each(OPENERS)("masks a long text opened by %j to one marker, which stays as it is", (opener) => {
    const { result, settled } = measured(() => redactText(chain(opener, 128_000)));
    expect([settled, result.value, result.redactions.total]).toEqual([1, CLOSED, 1]);
    expect(redactText(result.value).value).toBe(CLOSED);
    expect(unbounded(() => redactText(result.value)).result.value).toBe(CLOSED);
  });

  it("keeps the names, containers and types of a document and masks each other string to one marker", () => {
    const sent = { notes: Array<string>(50).fill(chain(CONNECTION, 4000)), count: 3, done: true, empty: "" };
    const { result, settled } = measured(() => redactJsonText(JSON.stringify(sent)));
    expect(settled).toBe(1);
    expect(JSON.parse(result.value)).toEqual({ ...sent, notes: Array<string>(50).fill(CLOSED) });
    expect(redactJsonText(result.value).value).toBe(result.value);
    expect(unbounded(() => redactJsonText(result.value)).result.value).toBe(result.value);
  });

  it("masks every string, not only the one the work was spent on", () => {
    const list = [`${CONNECTION}aa,password:"p4ss w0rd`, "pppppppp@host.example"];
    const { result } = measured(() => redactJsonText(JSON.stringify(list)), -1);
    expect((JSON.parse(result.value) as string[]).every((item) => ONE_MARKER.test(item))).toBe(true);
  });

  it("masks names too when the work passes the ceiling again", () => {
    const { result, settled } = measured(() => redactJsonText(JSON.stringify({ heading: chain("", 500) })), -1);
    expect(settled).toBe(2);
    expect(JSON.parse(result.value)).toEqual({ [CLOSED]: CLOSED });
    expect(redactJsonText(result.value).value).toBe(result.value);
  });

  it("leaves an empty string and a marker alone, and may pass a length limit shorter than the marker", () => {
    expect(measured(() => redactText(""), -1).result.value).toBe("");
    expect(measured(() => redactText("[REDACTED:jwt]"), -1).result.value).toBe("[REDACTED:jwt]");
    const limited = measured(() => redactText(chain("", 500), 10), -1).result.value;
    expect(limited).toMatch(ONE_MARKER);
    expect(redactText(limited, 10).value).toBe(limited);
  });

  it("holds for a write with a private block", () => {
    const sent = `<private>${chain("", 100)}</private> ${chain(CONNECTION, 128_000)}`;
    const { result } = measured(() => redactNewText(sent));
    expect(result.value).toBe("[REDACTED:private_block]");
    expect(redactNewText(result.value).value).toBe(result.value);
  });
});

describe("the work of one document", () => {
  // 2,000,000 characters is the longest value taken. An opener costs five times as much time there as none, for the same
  // part of the ceiling as at 500,000.
  it.each([
    [CONNECTION, 128_000],
    [CONNECTION, 500_000],
    ["", 128_000],
    ["", 1_000_000],
    ["", 2_000_000],
  ])("is at most twice the ceiling for a text opened by %j of %i characters", (opener, length) => {
    const text = chain(opener, length);
    const { spent, settled } = measured(() => redactText(text));
    expect(settled).toBe(1);
    expect(spent).toBeLessThanOrEqual(2 * ceiling(text.length, 1) + 2 * text.length);
  });

  it("lays a value out for its key's rule when it changed, not again on every later pass", () => {
    const values = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`token${index}`, `${KEY} ${"plain words ".repeat(200)}`]),
    );
    const read = (extra: object, length: number) => {
      maskingWork.generations = 0;
      const written = JSON.stringify({ ...extra, z: chain("", length) });
      const { spent } = unbounded(() => redactJsonText(written));
      return { spent, passes: maskingWork.generations };
    };
    /** The work and the passes a chain twice as long adds. */
    const added = (extra: object) => {
      const [short, long] = [read(extra, 5000), read(extra, 10_000)];
      return { spent: long.spent - short.spent, passes: long.passes - short.passes };
    };
    const [alone, among] = [added({}), added(values)];
    expect(among.passes).toBe(alone.passes);
    expect(among.passes).toBeGreaterThan(20);
    // The twenty values are 48,000 characters; only the lists of what was found in them are copied again.
    expect(among.spent - alone.spent).toBeLessThan(among.passes * 4000);
  });

  it("counts the hidden ranges and the matches that each pass copies", () => {
    const keys = 5000;
    const read = (matches: number, length: number) => {
      maskingWork.generations = 0;
      // Keys stay hidden ranges; the placeholders stay matches that hide nothing.
      const head = `${`${KEY} `.repeat(matches)}${"token=changeme ".repeat(matches)}`;
      const { spent } = unbounded(() => redactText(`${head}\n${chain("", length)}`));
      return { spent, passes: maskingWork.generations };
    };
    /** The work and the passes a chain twice as long adds. */
    const added = (matches: number) => {
      const [short, long] = [read(matches, 5000), read(matches, 10_000)];
      return { spent: long.spent - short.spent, passes: long.passes - short.passes };
    };
    const alone = added(0);
    const among = added(keys);
    expect(among.passes).toBe(alone.passes);
    // Each further pass copies the list of hidden ranges (one per key) and two lists of matches as long.
    expect(among.spent - alone.spent).toBeGreaterThan(2.5 * keys * among.passes);
  });
});

describe("a long log with credentials here and there", () => {
  const bearer = `  authorization: Bearer ${"a1B2c3D4".repeat(5)}\n`;
  it.each([
    "GET http://localhost:5173/node_modules/@vue/shared/dist/index.mjs?v=1a2b3c4d 200 12ms\n",
    "GET http://localhost:3000/api/users/x@example.com/profile 200\n",
  ])("takes a small part of the ceiling: %j", (line) => {
    const block = line.repeat(Math.ceil(1300 / line.length)) + bearer;
    const text = block.repeat(Math.ceil(1_000_000 / block.length));
    const { result, spent, settled } = measured(() => redactText(text));
    expect(settled).toBe(0);
    expect(spent).toBeLessThan(ceiling(text.length, 1) / 4);
    expect(result.redactions.total).toBe(text.split("authorization").length - 1);
  });
});

describe("work that is not counted does not repeat with the passes", () => {
  it("asks about a key as often for many passes as for few", () => {
    const key = "pa ".repeat(2000);
    /** How often some pattern is run over the whole key, and the passes taken. */
    const read = (length: number) => {
      const written = JSON.stringify({ [key]: chain("", length) });
      const asked = vi.spyOn(RegExp.prototype, "test");
      maskingWork.generations = 0;
      redactJsonText(written);
      const times = asked.mock.calls.filter(([text]) => text === key).length;
      asked.mockRestore();
      return { times, passes: maskingWork.generations };
    };
    const [few, many] = [read(500), read(4000)];
    expect(many.passes).toBeGreaterThan(2 * few.passes);
    expect(many.times).toBe(few.times);
  });
});
