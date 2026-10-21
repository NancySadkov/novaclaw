import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import { stripComments } from "@novaclaw/core/test/source-scan"

const CLI = resolve(import.meta.dir, "..", "..", "src", "cli")

const CURSOR_CONTROL = /\\x1[Bb]\[[0-9;]*[ABCDHJKfsu]|\\u001[Bb]\[[0-9;]*[ABCDHJKfsu]|\x1b\[[0-9;]*[ABCDHJKfsu]/g

const ANY_ESCAPE = /\\x1[Bb]\[|\\u001[Bb]\[|\x1b\[/g

const sources = (dir: string, acc: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sources(full, acc)
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) acc.push(full)
  }
  return acc
}

const scan = () => {
  const offenders: string[] = []
  let withAnyEscape = 0
  for (const file of sources(CLI)) {
    const text = stripComments(readFileSync(file, "utf8"))
    if (ANY_ESCAPE.test(text)) withAnyEscape++
    ANY_ESCAPE.lastIndex = 0
    for (const match of text.matchAll(CURSOR_CONTROL))
      offenders.push(`${relative(CLI, file).split(sep).join("/")} → ${JSON.stringify(match[0])}`)
  }
  return { offenders, withAnyEscape }
}

describe("CLI output survives a pipe", () => {
  test("the scan is real — it finds the COLOUR escapes it is allowed to ignore", () => {
    expect(scan().withAnyEscape, "no escapes found at all — the scanner is broken, not the tree clean").toBeGreaterThan(
      0,
    )
  })

  test("🔴 no CLI source writes a cursor-movement or erase escape", () => {
    expect(
      scan().offenders,
      "a redirected CLI has no cursor to move: the byte reaches the file and whatever parses it. Restructure the output so nothing needs taking back (see this file's header) rather than branching on isTTY.",
    ).toEqual([])
  })
})
