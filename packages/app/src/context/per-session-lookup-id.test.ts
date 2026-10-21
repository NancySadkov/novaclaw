import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const NAMES = ["session_working", "session_live", "session_presence", "session_status", "session_diff", "unseenCount"]

function lookupArguments(line: string): string[] {
  const spans: string[] = []
  for (const name of NAMES) {
    let from = 0
    for (;;) {
      const at = line.indexOf(name, from)
      if (at === -1) break
      from = at + name.length
      const rest = line.slice(from)
      const lead = rest.match(/^\s*\(/)
      if (!lead) continue
      const open = from + lead.index!
      let depth = 0
      for (let i = open; i < line.length; i++) {
        if (line[i] === "(") depth++
        else if (line[i] === ")") {
          depth--
          if (depth === 0) {
            spans.push(line.slice(open + 1, i))
            break
          }
        }
      }
    }
  }
  return spans
}

const DEFAULTED = /\?\?|\|\|/
const LOOKUP_SHAPE = (line: string) => lookupArguments(line).some((argument) => DEFAULTED.test(argument))

function appSources(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) appSources(full, acc)
    else if (/\.tsx?$/.test(entry.name)) acc.push(full)
  }
  return acc
}

describe("per-session lookups are never handed a defaulted id", () => {
  test("no lookup receives an id that could be a fallback", () => {
    const offenders: string[] = []
    for (const file of appSources(join(import.meta.dir, ".."))) {
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, index) => {
          if (LOOKUP_SHAPE(line)) offenders.push(`${file.slice(file.lastIndexOf("\\") + 1)}:${index + 1}  ${line.trim()}`)
        })
    }
    expect(offenders).toEqual([])
  })

  test("the sweep would notice the shape it exists for", () => {
    expect(LOOKUP_SHAPE('sync().data.session_working(props.controls.session.id ?? "")')).toBe(true)
    expect(LOOKUP_SHAPE('sync().data.session_working(sessionID() ?? "")')).toBe(true)
    expect(LOOKUP_SHAPE("unseenCount: (session: string) => selected()?.session.unseenCount(session) ?? 0")).toBe(false)
    expect(LOOKUP_SHAPE("(serverSync().session.data.session_live(id)?.tps ?? 0) > 0")).toBe(false)
    expect(LOOKUP_SHAPE("id ? sync().data.session_working(id) : false")).toBe(false)
    expect(LOOKUP_SHAPE("sync().data.session_working(id)")).toBe(false)
  })
})
