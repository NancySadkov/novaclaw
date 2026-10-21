import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"


const SRC = path.resolve(import.meta.dir, "..", "src", "community")


const sources = fs
  .readdirSync(SRC)
  .filter((name) => name.endsWith(".ts") && !name.includes(".test."))
  .map((name) => ({ name, code: stripComments(fs.readFileSync(path.join(SRC, name), "utf8")) }))

describe("the community settles nothing", () => {
  test("🔴 no module reaches for payment machinery", () => {
    const machinery = /\b(invoice|lnurl|payInvoice|sendPayment|makePayment|wallet|balance)\b/i

    const settlementCall = /\bsettle[A-Z]/

    const offenders = sources
      .filter((file) => machinery.test(file.code) || settlementCall.test(file.code))
      .map((file) => file.name)
    expect(offenders, "a community module reached for payment machinery").toEqual([])
  })

  test("🔴 the guard still CATCHES what it is for — and no longer catches what it is not", () => {
    const machinery = /\b(invoice|lnurl|payInvoice|sendPayment|makePayment|wallet|balance)\b/i
    const settlementCall = /\bsettle[A-Z]/
    const flags = (code: string) => machinery.test(code) || settlementCall.test(code)

    expect(flags("const x = settleInvoice(peer)"), "settleInvoice must still be caught").toBe(true)
    expect(flags("await wallet.pay(1)"), "wallet must still be caught").toBe(true)
    expect(flags("if (lnurl !== undefined) return"), "lnurl must still be caught").toBe(true)
    expect(flags("let settled = false"), "an ordinary `settled` flag is not payment machinery").toBe(false)
    expect(flags("promise.settled ?? resolve()"), "`settled` stays innocent in any casing").toBe(false)
  })

  test("⚠️ and the control: the guard can still SEE this directory", () => {
    const seen = sources.filter((file) => /payTo/.test(file.code)).map((file) => file.name)
    expect(seen.length, "the scan found no payTo at all — it is looking at the wrong place").toBeGreaterThan(0)
    expect(sources.length).toBeGreaterThan(5)
  })

  test("⚠️ a payment address is only ever carried, never acted on", () => {
    const offer = sources.find((file) => file.name === "offer.ts")
    expect(offer).toBeDefined()
    expect(/payTo/.test(offer!.code)).toBe(true)
    expect(/fetch\([^)]*payTo|await[^\n]*payTo\s*\(/.test(offer!.code)).toBe(false)
  })
})
