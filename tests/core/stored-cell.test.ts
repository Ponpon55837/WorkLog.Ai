import { describe, expect, it } from "vitest";
import {
  anyCell,
  decode,
  eitherCell,
  enumCell,
  integerCell,
  listCell,
  nullableCell,
  objectCell,
  recordCell,
  textCell,
  trueCell,
  whereCell,
} from "../../packages/core/src/index.js";

const list = listCell(textCell());

describe("decode", () => {
  it.each([null, undefined, ""])("reads %j as absent", (text) => {
    expect(decode(list, text)).toEqual({ kind: "absent" });
  });

  it("reads JSON null as absent only where the cell takes null", () => {
    expect(decode(nullableCell(list), " null ")).toEqual({ kind: "absent" });
    expect(decode(nullableCell(list), "[]")).toEqual({ kind: "value", value: [] });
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

  it("takes any JSON where a cell asks nothing of it, and no text that is not JSON", () => {
    for (const value of [true, 0, "a", [null], { a: 1 }])
      expect(decode(anyCell(), JSON.stringify(value))).toEqual({ kind: "value", value });
    expect(decode(anyCell(), "{").kind).toBe("unreadable");
    expect(anyCell({ oneOf: ["a"] }).names).toEqual({ names: { oneOf: ["a"] } });
  });

  it("says which of its texts are names, in each shape that holds one", () => {
    const names = { oneOf: ["a"] };
    const named = textCell(names);
    expect(named.names).toEqual({ names });
    expect(textCell().names).toBeNull();
    expect(listCell(named).names).toEqual({ item: { names } });
    expect(objectCell({ a: named }, { b: textCell() }).names).toEqual({ props: { a: { names } } });
    expect(eitherCell(named, textCell()).names).toEqual({ names });
    expect(eitherCell(textCell(), listCell(named)).names).toEqual({ item: { names } });
    expect(eitherCell(textCell(), list).names).toBeNull();
  });

  it("reads one of the texts a cell names, and no other", () => {
    const cell = enumCell(["open", "done"]);
    expect(decode(cell, '"done"')).toEqual({ kind: "value", value: "done" });
    for (const text of ['"Done"', "1", "[]"]) expect(decode(cell, text).kind, text).toBe("unreadable");
  });

  it("reads true, and false as no answer", () => {
    expect(decode(trueCell, "true")).toEqual({ kind: "value", value: true });
    expect(decode(trueCell, "false").kind).toBe("unreadable");
  });

  it("reads a record whole or not at all", () => {
    const cell = recordCell(integerCell);
    expect(decode(cell, '{"a":1,"b":2}')).toEqual({ kind: "value", value: { a: 1, b: 2 } });
    for (const text of ['{"a":1,"b":"2"}', "[1]"]) expect(decode(cell, text).kind, text).toBe("unreadable");
  });

  it("asks a condition of a value only after its shape", () => {
    const cell = whereCell(listCell(integerCell), (value) => value.length === 1);
    expect(decode(cell, "[1]").kind).toBe("value");
    for (const text of ["[1,2]", "7"]) expect(decode(cell, text).kind, text).toBe("unreadable");
  });
});
