import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"


const SRC = new URL("../src/", import.meta.url)

const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1")

const READERS: Record<string, "dial" | "read"> = {
  "community/reach.ts": "dial",
  "tool/community.ts": "read",
}

const filesCalling = (): string[] => {
  const out: string[] = []
  for (const dir of ["community", "tool"]) {
    for (const name of readdirSync(new URL(`${dir}/`, SRC))) {
      if (!name.endsWith(".ts") || name.endsWith(".sql.ts")) continue
      const path = `${dir}/${name}`
      const text = strip(readFileSync(new URL(path, SRC), "utf8"))
      if (/\bpeers\.list\(\)/.test(text)) out.push(path)
    }
  }
  return out.sort()
}

describe("the dial list has ONE builder", () => {
  test("🔴 every file reading the peer table is classified, and only one may DIAL", () => {
    const found = filesCalling()
    expect(found.length, "the scan must find the call sites").toBeGreaterThan(0)
    expect(found, "a new peers.list() caller must declare whether it dials or reads").toEqual(
      Object.keys(READERS).sort(),
    )
    expect(
      Object.entries(READERS)
        .filter(([, kind]) => kind === "dial")
        .map(([file]) => file),
      "only the shared builder may assemble a dial list",
    ).toEqual(["community/reach.ts"])
  })

  test("🔴 the diallers call the builder rather than the table", () => {
    for (const file of ["community/transport.ts", "community/sync.ts", "community/search.ts"]) {
      const text = strip(readFileSync(new URL(file, SRC), "utf8"))
      expect(text, `${file} dials, so it must use the shared list`).toContain("CommunityReach.")
      expect(/\bpeers\.list\(\)/.test(text), `${file} must not re-derive the list from the table`).toBe(false)
    }
  })

  test("⚠️ and the control: the scan can tell a stripped comment from a call", () => {
    expect(strip("/* peers.list() */ const x = 1")).not.toContain("peers.list()")
    expect(strip("const known = yield* peers.list()")).toContain("peers.list()")
  })
})
