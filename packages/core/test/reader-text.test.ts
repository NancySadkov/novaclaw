import { describe, expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"
import { readerText } from "@novaclaw/core/session/automated-echo"
import { VisceralScan } from "@novaclaw/core/visceral/scan"

const ARITY: VisceralScan.Arity = new Map([["calc", 1], ["shell", 1]])
const PACKAGES = path.resolve(import.meta.dir, "../..")

describe("what a reader sees of an officer's words", () => {
  test("a mention written between doubled marks reads with single marks and never runs", () => {
    const written = "Write ~~shell `ls -la`~~ to list, or ~~calc 1+2~~."
    expect(VisceralScan.calls(written, ARITY)).toEqual([])
    expect(VisceralScan.visibleText(written, ARITY)).toBe(written)
    expect(readerText(written)).toBe("Write ~shell `ls -la`~ to list, or ~calc 1+2~.")
  })

  test("display code reads officer text only through readerText, so no reader can forget the unescape", async () => {
    const offenders: string[] = []
    for (const root of ["session-ui/src", "app/src"])
      for await (const file of new Glob("**/*.{ts,tsx}").scan({ cwd: path.join(PACKAGES, root) })) {
        const text = await Bun.file(path.join(PACKAGES, root, file)).text()
        if (text.includes("stripAutomatedEcho")) offenders.push(`${root}/${file}`)
      }
    expect(offenders).toEqual([])
  })
})
