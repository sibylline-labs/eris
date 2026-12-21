/**
 * The monotone bar's ratchet dimension: `classifyRatchets` per JSON shape. The git reader and the
 * verbs are exercised over real repos in tests/gate-ci.test.ts and by the distribution's verb tests.
 */

import { describe, expect, it } from "bun:test";
import { classifyMonotone, classifyRatchets, rowLine, type RatchetFile, type RatchetSide } from "eris/gates-contract";

const F = "r.json";
const side = (value: unknown, declared: string[] = [F]): RatchetSide => ({
  declared,
  files: new Map<string, RatchetFile>([[F, value === undefined ? { kind: "absent" } : { kind: "json", value }]]),
});
const rows = (b: unknown, h: unknown) => classifyRatchets(side(b), side(h)).map(rowLine);

describe("classifyRatchets", () => {
  // admits: algorithmic: the verdict per JSON shape is branching no type holds; a wrong arm lets a widening read tighter or vanish.
  it("reads each shape's verdict, with an RFC 6901 pointer per leaf", () => {
    const table: Array<[string, unknown, unknown, string[]]> = [
      ["number down", { n: 5 }, { n: 4 }, ["ratchet\tr.json#/n\tvalue\ttighter\t5 -> 4"]],
      ["number up", { n: 5 }, { n: 6 }, ["ratchet\tr.json#/n\tvalue\twider\t5 -> 6"]],
      ["unchanged", { n: 5, a: ["x"] }, { a: ["x"], n: 5 }, []],
      ["number key added", { b: {} }, { b: { "a/b~c": 9 } }, ["ratchet\tr.json#/b/a~1b~0c\tkey\twider\tadded 9"]],
      ["number key removed", { b: { k: 9 } }, { b: {} }, ["ratchet\tr.json#/b/k\tkey\ttighter\tremoved 9"]],
      ["nested object added", {}, { b: { k: { lines: 1 } } }, ["ratchet\tr.json#/b/k/lines\tkey\twider\tadded 1"]],
      ["nested object removed", { b: { k: { lines: 1 } } }, {}, ["ratchet\tr.json#/b/k/lines\tkey\ttighter\tremoved 1"]],
      ["member added and removed", { e: ["a", "b"] }, { e: ["b", "c"] }, ["ratchet\tr.json#/e\tmember\twider\tadded \"c\"", "ratchet\tr.json#/e\tmember\ttighter\tremoved \"a\""]],
      ["string array key added", {}, { e: ["x"] }, ["ratchet\tr.json#/e\tmember\twider\tadded \"x\""]],
      ["empty array key added", {}, { e: [] }, ["ratchet\tr.json#/e\tkey\twider\tadded []"]],
      ["string changed", { s: "a" }, { s: "b" }, ["ratchet\tr.json#/s\tvalue\twider\t\"a\" -> \"b\""]],
      ["type changed", { n: 5 }, { n: "5" }, ["ratchet\tr.json#/n\tvalue\twider\t5 -> \"5\""]],
      ["mixed array changed", { m: [1, "a"] }, { m: [2, "a"] }, ["ratchet\tr.json#/m\tvalue\twider\t[1,\"a\"] -> [2,\"a\"]"]],
      ["boolean key removed", { f: true }, {}, ["ratchet\tr.json#/f\tkey\twider\tremoved true"]],
      ["control char in key", {}, { "a\tb": 1 }, ["ratchet\tr.json#/a\\u0009b\tkey\twider\tadded 1"]],
      ["top-level number", 3, 2, ["ratchet\tr.json#\tvalue\ttighter\t3 -> 2"]],
    ];
    expect(table.map(([, b, h]) => rows(b, h))).toEqual(table.map(([, , , want]) => want));
  });

  // admits: algorithmic: file presence and declaration are their own arms; an undeclare or delete must never read as no change.
  it("reads the file and its declaration", () => {
    expect(rows({ n: 1 }, undefined)).toEqual(["ratchet\tr.json#\tfile\twider\tdeleted"]);
    expect(rows(undefined, { n: 1 })).toEqual(["ratchet\tr.json#\tfile\ttighter\tadded"]);
    expect(classifyRatchets(side({ n: 1 }), side({ n: 9 }, [])).map(rowLine)).toEqual(["ratchet\tr.json#\tdeclaration\twider\tundeclared"]);
    expect(classifyRatchets(side({ n: 9 }, []), side({ n: 1 })).map(rowLine)).toEqual(["ratchet\tr.json#\tdeclaration\ttighter\tdeclared"]);
  });

  // admits: integration: classifyMonotone must carry ratchet rows after the surface rows, and a side with none must add none.
  it("rides classifyMonotone after the other scopes", () => {
    const base = { registry: null, files: new Map(), ratchets: side({ n: 1 }) };
    const head = { registry: null, files: new Map(), ratchets: side({ n: 2 }) };
    expect(classifyMonotone(base, head, []).map(rowLine)).toEqual(["ratchet\tr.json#/n\tvalue\twider\t1 -> 2"]);
    expect(classifyMonotone({ registry: null, files: new Map() }, { registry: null, files: new Map() }, [])).toEqual([]);
  });

  // admits: algorithmic: using `in` instead of `Object.hasOwn` hits Object.prototype keys (`toString`, `constructor`, `valueOf`, `hasOwnProperty`, `__proto__`), silently dropping added null keys or misclassifying removed number keys; JS prototype semantics cannot be checked by types.
  it("uses Object.hasOwn so Object.prototype keys diff accurately on add, change, and removal", () => {
    for (const key of ["toString", "constructor", "valueOf", "hasOwnProperty"]) {
      expect(rows({}, { [key]: null }), `add ${key}:null`).toEqual([`ratchet\tr.json#/${key}\tkey\twider\tadded null`]);
      expect(rows({}, { [key]: 7 }), `add ${key}:7`).toEqual([`ratchet\tr.json#/${key}\tkey\twider\tadded 7`]);
      expect(rows({ [key]: 10 }, {}), `remove ${key}:10`).toEqual([`ratchet\tr.json#/${key}\tkey\ttighter\tremoved 10`]);
      expect(rows({ [key]: 10 }, { [key]: 12 }), `raise ${key}`).toEqual([`ratchet\tr.json#/${key}\tvalue\twider\t10 -> 12`]);
    }
    const protoAdded = JSON.parse('{"__proto__": 5}') as unknown;
    const protoNull = JSON.parse('{"__proto__": null}') as unknown;
    expect(rows({}, protoNull)).toEqual(["ratchet\tr.json#/__proto__\tkey\twider\tadded null"]);
    expect(rows({}, protoAdded)).toEqual(["ratchet\tr.json#/__proto__\tkey\twider\tadded 5"]);
    expect(rows(protoAdded, {})).toEqual(["ratchet\tr.json#/__proto__\tkey\ttighter\tremoved 5"]);
  });

  // admits: algorithmic: JS typeof/Object.keys and JSON.stringify collapse Date, RegExp, Map, Set, class instances, and non-finite numbers into empty objects or identical "{}" strings; programmatic inputs must fail closed as wider while null-prototype plain objects and shared DAGs stay supported.
  it("fails closed as wider on non-plain objects and non-finite numbers while preserving null-prototype plain objects", () => {
    /** When isObject matches non-plain built-in instances or JSON.stringify collapses Map/Set/RegExp to "{}", differing values silently read unchanged or removed instances read tighter — observed directly via classifyRatchets. */
    class Box {
      readonly v = 1;
    }
    expect(rows({ d: new Date(1000) }, { d: new Date(2000) })).toEqual([
      "ratchet\tr.json#/d\tvalue\twider\tDate(1970-01-01T00:00:01.000Z) -> Date(1970-01-01T00:00:02.000Z)",
    ]);
    expect(rows({ r: /a/ }, { r: /b/ })).toEqual(["ratchet\tr.json#/r\tvalue\twider\t/a/ -> /b/"]);
    expect(rows({ m: new Map([["a", 1]]) }, { m: new Map([["a", 2]]) })).toEqual(["ratchet\tr.json#/m\tvalue\twider\t[object Map] -> [object Map]"]);
    expect(rows({ s: new Set([1]) }, { s: new Set([2]) })).toEqual(["ratchet\tr.json#/s\tvalue\twider\t[object Set] -> [object Set]"]);
    expect(rows({ b: new Box() }, { b: new Box() })).toEqual(["ratchet\tr.json#/b\tvalue\twider\t[object Object] -> [object Object]"]);
    expect(rows({ x: {} }, { x: new Map() })).toEqual(["ratchet\tr.json#/x\tvalue\twider\t{} -> [object Map]"]);
    expect(rows({ arr: [1, new Set([1])] }, { arr: [1, new Set([2])] })).toEqual(["ratchet\tr.json#/arr\tvalue\twider\t[1,{}] -> [1,{}]"]);

    // Removed non-plain objects and non-finite numbers must fail closed as wider (never tighter).
    for (const [label, val] of [
      ["Date", new Date(1000)],
      ["RegExp", /a/],
      ["Map", new Map()],
      ["Set", new Set()],
      ["Box", new Box()],
      ["NaN", Number.NaN],
      ["Infinity", Number.POSITIVE_INFINITY],
    ] as const) {
      const removed = rows({ k: val }, {});
      expect(removed, `remove ${label}`).toHaveLength(1);
      expect(removed[0], `remove ${label}`).toContain("\tkey\twider\tremoved ");
    }

    // Non-finite numbers in diff fail closed as wider even when numerically ordered (e.g. Infinity -> 5 or 5 -> -Infinity).
    expect(rows({ n: Number.POSITIVE_INFINITY }, { n: 5 })).toEqual(["ratchet\tr.json#/n\tvalue\twider\tInfinity -> 5"]);
    expect(rows({ n: 5 }, { n: Number.NEGATIVE_INFINITY })).toEqual(["ratchet\tr.json#/n\tvalue\twider\t5 -> -Infinity"]);
    expect(rows({ n: Number.NaN }, { n: Number.NaN })).toEqual(["ratchet\tr.json#/n\tvalue\twider\tNaN -> NaN"]);

    // Positive controls: null-prototype plain objects and shared acyclic DAG arrays still classify accurately.
    const npBase = Object.assign(Object.create(null) as Record<string, unknown>, { n: 5 });
    const npHead = Object.assign(Object.create(null) as Record<string, unknown>, { n: 4 });
    expect(rows(npBase, npHead)).toEqual(["ratchet\tr.json#/n\tvalue\ttighter\t5 -> 4"]);
    expect(rows({ empty: Object.create(null) as Record<string, unknown> }, {})).toEqual(["ratchet\tr.json#/empty\tkey\ttighter\tremoved {}"]);
    const shared = { a: 1 };
    expect(rows({ dag: [shared, shared] }, { dag: [shared, shared] })).toEqual([]);

    // Sparse arrays must fail closed as wider (never tighter or unchanged via Array.prototype.every skipping holes).
    const sparse = new Array<string>(2);
    const sparseNums = [1, , 3];
    expect(rows({ s: sparse }, { s: [] })).toEqual(["ratchet\tr.json#/s\tvalue\twider\t[null,null] -> []"]);
    expect(rows({ s: sparse }, {})).toEqual(["ratchet\tr.json#/s\tkey\twider\tremoved [null,null]"]);
    expect(rows({ m: sparseNums }, { m: [1, null, 3] })).toEqual(["ratchet\tr.json#/m\tvalue\twider\t[1,null,3] -> [1,null,3]"]);

    // Cyclic plain objects must fail closed as wider instead of throwing RangeError across diff, added, and gone.
    const cycA: Record<string, unknown> = {};
    cycA.self = cycA;
    const cycB: Record<string, unknown> = {};
    cycB.self = cycB;
    expect(rows(cycA, cycB)).toEqual(["ratchet\tr.json#/self\tvalue\twider\tcyclic value"]);
    expect(rows({}, { c: cycA })).toEqual(["ratchet\tr.json#/c/self\tkey\twider\tadded cyclic value"]);
    expect(rows({ c: cycA }, {})).toEqual(["ratchet\tr.json#/c/self\tkey\twider\tremoved cyclic value"]);

    // Non-enumerable toJSON() on a plain object must fail closed as wider instead of matching a primitive via JSON.stringify.
    const sneaky = Object.defineProperty({ a: 1 }, "toJSON", { value: () => 42, enumerable: false });
    expect(rows({ v: sneaky }, { v: 42 })).toEqual(["ratchet\tr.json#/v\tvalue\twider\t42 -> 42"]);
  });
});
