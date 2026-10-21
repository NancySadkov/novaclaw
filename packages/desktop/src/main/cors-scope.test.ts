import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"


const WINDOWS_TS = join(import.meta.dir, "windows.ts")
const source = readFileSync(WINDOWS_TS, "utf8")

const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")

describe("the desktop does not blanket-allow cross-origin reads", () => {
  test("the instrument is real — windows.ts was read and comment-stripping left the code", () => {
    expect(source.length).toBeGreaterThan(1000)
    expect(code).toContain("addRendererHeaders")
    expect(code).toContain("upsertKeyValue")
  })

  test("no Access-Control-Allow-Origin is written at all", () => {
    expect(code).not.toMatch(/Access-Control-Allow-Origin/)
    expect(code).not.toContain("ACAO_INJECT_ORIGINS")
  })

  test("Access-Control-Allow-Headers is not wildcarded at all", () => {
    expect(code).not.toMatch(/Access-Control-Allow-Headers/)
  })

  test("the request-side ACAO hook stays deleted — it never did anything", () => {
    const before = code.indexOf("onBeforeSendHeaders")
    if (before !== -1) {
      const block = code.slice(before, before + 400)
      expect(block).not.toMatch(/Access-Control-Allow-Origin/)
    }
  })
})
