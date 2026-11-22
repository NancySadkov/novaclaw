import { describe, expect, test } from "bun:test"
import { VisceralJavaScript } from "@novaclaw/core/visceral/javascript"

const evaluated = async (written: string) => {
  const ran = await VisceralJavaScript.evaluate(written, undefined)
  return "value" in ran ? ran.value : `error: ${ran.error}`
}

describe("the calc visceral runs JavaScript in the sandbox the js tool uses", () => {
  test("an expression gives its value, and a function written out is run", async () => {
    expect(await evaluated("[1,2,3].map((n) => n * n).join(',')")).toContain("1,4,9")
    expect(await evaluated("function(){ let total = 0; for (let i = 1; i <= 10; i++) total += i; return total }")).toBe("55")
    expect(await evaluated("() => 'about four hundred words'.split(' ').length")).toBe("4")
    expect(Number(await evaluated("new Date().getFullYear()"))).toBeGreaterThan(2024)
  })

  test("statements work too, and a mistake comes back as an error to read, not a crash", async () => {
    expect(await evaluated("let a = 6; a * 7")).toBe("42")
    expect(await evaluated("nosuch()")).toMatch(/^error: .*nosuch/)
  })

  test("the sandbox gives no way to the machine", async () => {
    for (const reach of ["require('fs')", "process.env", "fetch('http://example.com')"])
      expect(await evaluated(reach)).toMatch(/^error: /)
  })
})
