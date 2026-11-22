import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { stripComments } from "@/utils/strip-comments"

const packages = join(import.meta.dir, "..", "..", "..")

const ROOTS = [
  "app/src",
  "app/public",
  "ui/src",
  "session-ui/src",
  "desktop/src/renderer",
  "desktop/src/preload",
  "desktop/src/main",
]

const FORBIDDEN: ReadonlyArray<readonly [RegExp, string]> = [
  [/\blocalStorage\b/, "localStorage"],
  [/\bsessionStorage\b/, "sessionStorage"],
  [/\bindexedDB\b|\bIDBFactory\b|\bIDBDatabase\b/, "IndexedDB"],
  [/\bdocument\.cookie\b/, "a cookie written by the client"],
  [/\bcaches\.open\b/, "the Cache API"],
  [/["']electron-store["']/, "electron-store"],
]

const isSource = (name: string) => /\.(ts|tsx|js|mjs)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)

const walk = (directory: string): string[] => {
  const out: string[] = []
  for (const name of readdirSync(directory)) {
    const full = join(directory, name)
    if (statSync(full).isDirectory()) {
      if (name === "node_modules" || name === "test" || name === "dist") continue
      out.push(...walk(full))
    } else if (isSource(name)) out.push(full)
  }
  return out
}


describe("the client keeps nothing between sessions on its own machine", () => {
  const files = ROOTS.flatMap((root) => walk(join(packages, root)))

  test("the scan reaches the client's sources", () => {
    expect(files.length).toBeGreaterThan(200)
    expect(files.some((file) => file.endsWith(join("utils", "server-storage.ts")))).toBe(true)
  })

  test("🔴 no client source touches a browser or desktop store; state goes to the home server", () => {
    const offenders: string[] = []
    for (const file of files) {
      const text = stripComments(readFileSync(file, "utf8"))
      for (const [pattern, name] of FORBIDDEN)
        if (pattern.test(text)) offenders.push(`${relative(packages, file)} uses ${name}`)
    }
    expect(
      offenders,
      "Client state belongs on the home server: use persisted()/platform.storage (utils/server-storage.ts).",
    ).toEqual([])
  })

  test("the detector finds what it is looking for", () => {
    const sample = stripComments("const a = localStorage.getItem('x') // localStorage in a comment is fine")
    expect(FORBIDDEN.some(([pattern]) => pattern.test(sample))).toBe(true)
    expect(FORBIDDEN.some(([pattern]) => pattern.test(stripComments("// just a localStorage remark")))).toBe(false)
  })
})
