import { expect, test } from "bun:test"
import { isRecord } from "./record"


class Thing {
  constructor(public a = 1) {}
}

const TABLE: ReadonlyArray<readonly [label: string, value: unknown, record: boolean]> = [
  ["[]", [], false],
  ["[1,2]", [1, 2], false],
  ["null", null, false],
  ["undefined", undefined, false],
  ["0", 0, false],
  ["NaN", Number.NaN, false],
  ["''", "", false],
  ["'x'", "x", false],
  ["false", false, false],
  ["true", true, false],
  ["0n", 0n, false],
  ["Symbol()", Symbol("s"), false],
  ["() => {}", () => {}, false],
  ["class ctor", Thing, false],
  ["{}", {}, true],
  ["{a:1}", { a: 1 }, true],
  ["Object.create(null)", Object.create(null) as unknown, true],
  ["JSON.parse('{}')", JSON.parse("{}") as unknown, true],
  ["new Date()", new Date(), true],
  ["new Map()", new Map(), true],
  ["new Set()", new Set(), true],
  ["/re/", /re/, true],
  ["Promise", Promise.resolve(), true],
  ["ArrayBuffer", new ArrayBuffer(8), true],
  ["Uint8Array", new Uint8Array(2), true],
  ["Error", new Error("x"), true],
  ["class instance", new Thing(), true],
  ["new Boolean(false)", new Boolean(false), true],
  ["new Number(0)", new Number(0), true],
  ["new String('')", new String(""), true],
]

test("the merged predicate answers every shape the twelve sites could be handed", () => {
  for (const [label, value, expected] of TABLE) {
    expect(`${label}=${isRecord(value)}`).toBe(`${label}=${expected}`)
  }
})

test("🔴 the `!!value` vs `value !== null` divergence  was filed over does not exist", () => {
  const truthyForm = (value: unknown): boolean => !!value && typeof value === "object" && !Array.isArray(value)
  for (const [label, value] of TABLE) {
    expect(`${label}=${truthyForm(value)}`).toBe(`${label}=${isRecord(value)}`)
  }
})

test("🔴 the stricter PROTOTYPE contract is a different question, and the table proves it", () => {
  const plain = (input: unknown): boolean => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return false
    const prototype = Object.getPrototypeOf(input)
    return prototype === Object.prototype || prototype === null
  }
  const disagreements = TABLE.filter(([, value]) => plain(value) !== isRecord(value)).map(([label]) => label)
  expect(disagreements).toEqual([
    "new Date()",
    "new Map()",
    "new Set()",
    "/re/",
    "Promise",
    "ArrayBuffer",
    "Uint8Array",
    "Error",
    "class instance",
    "new Boolean(false)",
    "new Number(0)",
    "new String('')",
  ])
})

test("🔴 the array guard is load-bearing — `app/src/addons/serialize.ts` omits it on purpose", () => {
  const withoutArrayGuard = (value: unknown): boolean => typeof value === "object" && value !== null
  expect(withoutArrayGuard([])).toBe(true)
  expect(isRecord([])).toBe(false)
})

test("a narrowed record is indexable without a cast", () => {
  const value: unknown = { a: 1, b: "two" }
  if (!isRecord(value)) throw new Error("unreachable")
  expect(value.a).toBe(1)
  expect(value.b).toBe("two")
  expect(value.missing).toBeUndefined()
})
