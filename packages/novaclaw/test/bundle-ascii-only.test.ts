import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { asciiOnly, nonAsciiAt } from "../script/bundle-server.mjs"

const RAW_REGEXES = [
  "const placeholder = /﷐([﷠-﷯]+)﷑/g",
  "const marks = /[̀-ͯ]/g",
  "const quotes = /[‘’“”]/g",
  "const words = /(?:сейчас)/",
  "const emoji = /\u{1F600}/u",
]

const probe = [
  ...RAW_REGEXES,
  `console.log(JSON.stringify([`,
  `  placeholder.test("\\uFDD0\\uFDE1\\uFDE4\\uFDD1"),`,
  `  "e\\u0301".replace(marks, "") === "e",`,
  `  quotes.test("\\u201chi\\u201d"),`,
  `  words.test("\\u0441\\u0435\\u0439\\u0447\\u0430\\u0441"),`,
  `  emoji.test("\\u{1F600}"),`,
  `  "—".length === 1,`,
  `]))`,
].join("\n")

const runAsBundle = (source: string) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "bundle-ascii-"))
  try {
    const file = path.join(folder, "server.mjs")
    writeFileSync(file, `// @bun\n${source}`)
    const ran = Bun.spawnSync([process.execPath, file], { stdout: "pipe", stderr: "pipe" })
    return JSON.parse(new TextDecoder().decode(ran.stdout).trim() || "null") as boolean[] | null
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

describe("the shipped server bundle reads the same in Bun as its source does", () => {
  test("a pre-bundled (// @bun) file with raw non-ASCII regex literals loses their meaning: the control", () => {
    expect(runAsBundle(probe)).not.toEqual([true, true, true, true, true, true])
  })

  test("escaped to ASCII, every regex and string means what the source meant", () => {
    const escaped = asciiOnly(probe)
    expect(nonAsciiAt(escaped)).toBeUndefined()
    expect(runAsBundle(escaped)).toEqual([true, true, true, true, true, true])
  })
})
