import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { AgentJail } from "../agent-jail"
import {
  runJs,
  formatValue,
  resetRuntimeCache,
  resolveHardKillGraceMs,
  BOOT_TIMEOUT_MS,
  HARD_KILL_GRACE_MS,
  HARD_KILL_GRACE_FLOOR_MS,
  type JsRun,
  type JsRunOptions,
} from "./js-run"
import { stripComments } from "../../test/lib/source-scan"

let sandboxChildren = 0
const evaluate = (code: string, opts?: JsRunOptions): Promise<JsRun> => {
  sandboxChildren += 1
  return runJs(code, opts)
}

describe("runJs", () => {
  const TWINNED_EXPRESSIONS = [
    "undefined",
    "null",
    "10n",
    "'hi'",
    "42",
    "true",
    "Symbol('s')",
    "(function foo(){})",
    "(function(){})",
    "[1,2,3]",
    "({ a: 1, b: 'two' })",
    "new Error('boom')",
    "({ big: 7n })",
    "NaN",
    "-0",
  ]

  const GUEST_ONLY_CASES: ReadonlyArray<readonly [expression: string, rendered: string]> = [
    ["2n ** 64n", "18446744073709551616n"],
    ["new Decimal(1).dividedBy(8)", "0.125"],
    ["new Date(0).toISOString()", "1970-01-01T00:00:00.000Z"],
    ["(() => { const a = { n: [1, 2] }; const b = structuredClone(a); b.n.push(3); return a.n.length })()", "2"],
  ]

  test("renders every pure value in ONE child, and the guest formatter agrees with the host", async () => {
    const cases = [
      ...TWINNED_EXPRESSIONS.map((expression) => ({
        expression,
        rendered: formatValue(new Function(`return (${expression})`)()),
      })),
      ...GUEST_ONLY_CASES.map(([expression, rendered]) => ({ expression, rendered })),
      { expression: "console.log('hello', 42, [1,2])", rendered: "hello 42 [\n  1,\n  2\n]" },
    ]
    const program = [
      ...TWINNED_EXPRESSIONS.map((expression) => `console.log((${expression}))`),
      ...GUEST_ONLY_CASES.map(([expression]) => `console.log((${expression}))`),
      "console.log('hello', 42, [1,2])",
      "2 + 3 * 4",
    ].join("\n")

    const r = await evaluate(program)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.result).toBe("14")
    expect(r.logs.length).toBe(cases.length)
    for (const [index, { expression, rendered }] of cases.entries())
      expect(`${expression} => ${r.logs[index]}`).toBe(`${expression} => ${rendered}`)
  })

  test("a Decimal precision set in one run does not leak into the next (a fresh sandbox per call)", async () => {
    const first = await evaluate("Decimal.set({ precision: 40 }); new Decimal(1).dividedBy(3).toFixed(30)")
    expect(first.ok).toBe(true)
    if (first.ok) expect(first.result).toBe("0.333333333333333333333333333333")

    const second = await evaluate("new Decimal(1).dividedBy(3).toString().length")
    expect(second.ok).toBe(true)
    if (second.ok) expect(second.result).toBe("22")
  })

  test("kills a synchronous infinite loop at the timeout (no hang)", async () => {
    const r = await evaluate("while (true) {}", { timeoutMs: 200 })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.timedOut).toBe(true)
      expect(r.error).toContain("timed out")
    }
  })

  test("a PATH-named runtime is only used if it can carry the real child program", async () => {
    const original = process.env.NOVACLAW_JS_RUNTIME
    try {
      for (const named of ["bun", "node"]) {
        process.env.NOVACLAW_JS_RUNTIME = named
        resetRuntimeCache()
        const r = await evaluate("40 + 2")
        expect(`${named}: ${r.ok ? r.result : r.error}`).toBe(`${named}: 42`)
      }
    } finally {
      if (original === undefined) delete process.env.NOVACLAW_JS_RUNTIME
      else process.env.NOVACLAW_JS_RUNTIME = original
      resetRuntimeCache()
    }
  }, 30_000)

  test("the timeout verdict survives the OTHER runtime", async () => {
    const original = process.env.NOVACLAW_JS_RUNTIME
    process.env.NOVACLAW_JS_RUNTIME = process.execPath.toLowerCase().includes("node") ? "bun" : "node"
    resetRuntimeCache()
    try {
      const r = await evaluate("while (true) {}", { timeoutMs: 200 })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.timedOut).toBe(true)
    } finally {
      if (original === undefined) delete process.env.NOVACLAW_JS_RUNTIME
      else process.env.NOVACLAW_JS_RUNTIME = original
      resetRuntimeCache()
    }
  }, 20_000)

  test("a snippet that queues unbounded async work still answers immediately", async () => {
    const started = Date.now()
    const r = await evaluate("(function spin(){ Promise.resolve().then(spin) })(); 1", { timeoutMs: 2_000 })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.result).toBe("1")
    expect(Date.now() - started).toBeLessThan(2_000)
  }, 20_000)

  test("a value whose getter never returns is hard-killed, not a hang", async () => {
    const r = await evaluate("({ get a() { while (true) {} } })", {
      timeoutMs: 200,
      hardKillGraceMs: HARD_KILL_GRACE_FLOOR_MS,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.timedOut).toBe(true)
      expect(r.error).toContain("timed out")
    }
  }, 20_000)

  test("a thrown error becomes an explicit message, not a crash", async () => {
    const r = await evaluate("throw new Error('boom')")
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.timedOut).toBe(false)
      expect(r.error).toContain("boom")
    }
  })

  test("a thrown non-Error value is rendered, not swallowed", async () => {
    const r = await evaluate("throw { code: 42 }")
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain("42")
  })

  test("a syntax error is reported, not thrown", async () => {
    const r = await evaluate("const = = = ")
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.timedOut).toBe(false)
  })

  test("denies host access — no require, process, fetch, Bun or module in the sandbox", async () => {
    const references = ["process", "fetch", "Bun", "module", "globalThis.process"]
    const r = await evaluate(references.map((reference) => `console.log(typeof ${reference})`).join("\n"))
    expect(r.ok).toBe(true)
    expect(r.logs.length).toBe(references.length)
    for (const [index, reference] of references.entries())
      expect(`typeof ${reference} => ${r.logs[index]}`).toBe(`typeof ${reference} => undefined`)
  })

  test("formatValue handles special types", () => {
    expect(formatValue(undefined)).toBe("undefined")
    expect(formatValue(null)).toBe("null")
    expect(formatValue(10n)).toBe("10n")
    expect(formatValue("hi")).toBe("hi")
    expect(formatValue(true)).toBe("true")
    expect(formatValue([1, 2, 3])).toContain("2")
  })
})

describe("resolveHardKillGraceMs", () => {
  test("defaults to the production grace when no override is given", () => {
    expect(resolveHardKillGraceMs(undefined)).toBe(HARD_KILL_GRACE_MS)
  })

  test("clamps an override up to the floor, so the child always outlives its own boot timeout", () => {
    expect(resolveHardKillGraceMs(1)).toBe(HARD_KILL_GRACE_FLOOR_MS)
    expect(resolveHardKillGraceMs(0)).toBe(HARD_KILL_GRACE_FLOOR_MS)
    expect(resolveHardKillGraceMs(BOOT_TIMEOUT_MS)).toBe(HARD_KILL_GRACE_FLOOR_MS)
  })

  test("honours an override above the floor", () => {
    expect(resolveHardKillGraceMs(HARD_KILL_GRACE_FLOOR_MS + 1_000)).toBe(HARD_KILL_GRACE_FLOOR_MS + 1_000)
  })

  test("the floor outlives the child's boot timeout, which is the whole point of it", () => {
    expect(HARD_KILL_GRACE_FLOOR_MS).toBeGreaterThan(BOOT_TIMEOUT_MS)
    expect(HARD_KILL_GRACE_MS).toBeGreaterThan(HARD_KILL_GRACE_FLOOR_MS)
  })
})

describe("runJs sandbox escape", () => {
  const HOST_PROBES = [
    `Object.constructor("return typeof process")()`,
    `Object.constructor("return typeof globalThis.process")()`,
    `[].constructor.constructor("return typeof process")()`,
    `Math.max.constructor("return typeof process")()`,
    `JSON.stringify.constructor("return typeof process")()`,
    `Date.constructor("return typeof process")()`,
    `console.log.constructor("return typeof process")()`,
    `Decimal.constructor("return typeof process")()`,
    `new Decimal(1).constructor.constructor("return typeof process")()`,
    `structuredClone.constructor("return typeof process")()`,
    `(function(){}).constructor("return typeof process")()`,
    `Object.getPrototypeOf(Object).constructor("return typeof process")()`,
    `Object.getPrototypeOf(function*(){}).constructor("return typeof process")().next().value`,
  ]

  for (const probe of HOST_PROBES) {
    test(`cannot reach the host realm via ${probe}`, async () => {
      const r = await evaluate(probe)
      if (r.ok) expect(`${probe} => ${r.result}`).toBe(`${probe} => undefined`)
    })
  }

  test("no constructor walk reaches Bun, require, or the server's environment", async () => {
    const attempts = [
      `Object.constructor("return typeof Bun")()`,
      `Math.max.constructor("try { return typeof require('child_process').spawn } catch (refused) { return undefined }")()`,
      `Object.constructor("return typeof globalThis.fetch")()`,
      `Object.constructor("return typeof process === 'undefined' ? 'undefined' : Object.keys(process.env).length")()`,
    ]
    for (const attempt of attempts) {
      const r = await evaluate(attempt)
      if (r.ok) expect(`${attempt} => ${r.result}`).toBe(`${attempt} => undefined`)
    }
  }, 20_000)

  test("the sandbox's own intrinsics are NOT the host's", async () => {
    const r = await evaluate(`Object.constructor === (function(){}).constructor`)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.result).toBe("true")
  })

  test("the default child environment carries no secret — belt to the sandbox's braces", () => {
    const secret = `NOVACLAW_TEST_SECRET_${Date.now()}`
    process.env[secret] = "should-never-be-visible"
    try {
      const env = AgentJail.unattendedChildEnv(process.env)
      expect(Object.keys(env)).not.toContain(secret)
      expect(Object.values(env)).not.toContain("should-never-be-visible")
      expect(Object.keys(env).length).toBeLessThan(Object.keys(process.env).length)
    } finally {
      delete process.env[secret]
    }
  })
})

describe("the spawn ledger", () => {
  const SPAWN_LEDGER: ReadonlyArray<readonly [children: number, why: string]> = [
    [1, "one child renders every pure value case — was 21 (six tests plus a 15-expression loop)"],
    [2, "a Decimal precision must not leak, which is a per-child property by definition"],
    [1, "a synchronous infinite loop is killed at the vm timeout"],
    [2, "`bun` and `node` from PATH must each carry the multi-line child program"],
    [1, "the timeout verdict must survive the OTHER runtime — the realm it is thrown from differs"],
    [1, "a runaway microtask chain must not outlive the call"],
    [1, "a hostile getter must be hard-killed by the parent — was the 8 s test until the grace became injectable"],
    [3, "a throw ends its program, so each thrown/syntax shape needs its own child"],
    [1, "host globals are absent across the realm boundary — was 7, `typeof` cannot mutate a realm"],
    [13, "ONE CHILD PER ESCAPE PROBE, on purpose — a constructor walk gets a pristine realm"],
    [4, "the Bun/require/env constructor walks, same reason"],
    [1, "the sandbox's intrinsics are its own"],
    [1, "the negative control below, which must spend a child to prove the counter moves"],
  ]
  const SPAWN_BUDGET = SPAWN_LEDGER.reduce((sum, [children]) => sum + children, 0)


  const callSites = (source: string): number => (source.match(/\brunJs\s*\(/g) ?? []).length

  const SELF = stripComments(fs.readFileSync(path.join(import.meta.dir, "js-run.test.ts"), "utf8"))

  const CALL = `run${"Js"}(`

  test("every sandbox child goes through the counting seam", () => {
    expect(callSites(SELF), "call `evaluate(...)`, not the imported evaluator, so the ledger sees it").toBe(1)
  })

  test("the counter actually moves — it is not a frozen zero the ledger was fitted to", async () => {
    const before = sandboxChildren
    const r = await evaluate("1 + 1")
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.result).toBe("2")
    expect(sandboxChildren).toBe(before + 1)
  })

  test("the source check reports a direct call, and does not fire on prose about one", () => {
    expect(callSites(`test("x", async () => { const r = await ${CALL}"2 + 2") })`)).toBe(1)
    expect(callSites(`const evaluate = (c) => ${CALL}c)\nconst r = await ${CALL}"2 + 2")`)).toBe(2)
    expect(callSites(stripComments(`// never call ${CALL}) from a test\nconst x = 1`))).toBe(0)
    expect(callSites(`const runJsLater = 1\nevaluate("2 + 2")`)).toBe(0)
  })

  test("this file starts exactly the children its ledger accounts for", () => {
    expect(sandboxChildren, "the spawn ledger is stale — reconcile it with what the tests now do").toBe(SPAWN_BUDGET)
  })
})
