import { describe, expect, it } from "vitest";
import {
  decode,
  eitherCell,
  integerCell,
  listCell,
  nullableCell,
  objectCell,
  textCell,
} from "../../packages/core/src/index.js";

const list = listCell(textCell());

describe("decode", () => {
  it.each([null, undefined, ""])("reads %j as absent", (text) => {
    expect(decode(list, text)).toEqual({ kind: "absent" });
  });

  it("reads JSON null as absent only where the cell takes null", () => {
    expect(decode(nullableCell(list), " null ")).toEqual({ kind: "absent" });
    expect(decode(list, "null")).toEqual({ kind: "unreadable", text: "null" });
  });

  it.each(["{", " ", "7", '"a"', "{}", "[1]", '["a",null]', "[", '["a"] x'])("keeps the text of %j", (text) => {
    expect(decode(list, text)).toEqual({ kind: "unreadable", text });
  });

  it("reads a value in the cell, an empty one included", () => {
    expect(decode(list, "[]")).toEqual({ kind: "value", value: [] });
    expect(decode(list, '["a"]')).toEqual({ kind: "value", value: ["a"] });
  });

  it("lets a further part of an object be, and an optional part be null or missing", () => {
    const cell = objectCell({ path: textCell() }, { count: integerCell });
    for (const text of ['{"path":"a"}', '{"path":"a","count":null}', '{"path":"a","count":2,"more":[1]}'])
      expect(decode(cell, text), text).toEqual({ kind: "value", value: JSON.parse(text) });
    for (const text of [
      "{}",
      '{"path":null}',
      '{"path":"a","count":"2"}',
      '{"path":"a","count":1.5}',
      '[{"path":"a"}]',
    ])
      expect(decode(cell, text), text).toEqual({ kind: "unreadable", text });
  });

  it("does not take a part of the prototype for a part of the value", () => {
    expect(decode(objectCell({ constructor: listCell(textCell()) }), "{}").kind).toBe("unreadable");
  });

  it("reads either of two cells", () => {
    const cell = eitherCell(list, objectCell({ items: list }));
    expect(decode(cell, '["a"]').kind).toBe("value");
    expect(decode(cell, '{"items":["a"]}').kind).toBe("value");
    expect(decode(cell, '{"items":7}').kind).toBe("unreadable");
  });
});
