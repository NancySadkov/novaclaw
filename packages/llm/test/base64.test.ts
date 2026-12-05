import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { Base64 } from "../src/base64"

describe("base64 checked without a regex", () => {
  test("canonical base64 decodes; anything else does not", () => {
    expect(Base64.canonical("aGk=")?.toString()).toBe("hi")
    expect(Base64.canonical("")).toBeUndefined()
    expect(Base64.canonical("aGk")).toBeUndefined()
    expect(Base64.canonical("aG!=")).toBeUndefined()
    expect(Base64.canonical("aGl=")).toBeUndefined()
  })

  test("a data URL splits into its type and payload, whatever the payload's size", () => {
    const big = Buffer.alloc(4_000_000, 7).toString("base64")
    const url = Base64.dataUrlOf(`data:image/png;base64,${big}`)
    expect(url?.mime).toBe("image/png")
    expect(Base64.canonical(url!.base64)?.byteLength).toBe(4_000_000)
    expect(Base64.dataUrlOf("data:image/png,raw")).toBeUndefined()
    expect(Base64.dataUrlOf("data:image/png;charset=x;base64,aGk=")).toBeUndefined()
    expect(Base64.dataUrlOf("image/png;base64,aGk=")).toBeUndefined()
  })

  test("🔴 no source matches a whole payload with a repeated base64 group, which overflows V8's stack on megabytes", () => {
    const packages = join(import.meta.dir, "..", "..")
    const offenders: string[] = []
    const walk = (folder: string) => {
      for (const entry of readdirSync(folder)) {
        if (entry === "node_modules" || entry === "dist" || entry === "out" || entry.startsWith(".")) continue
        const path = join(folder, entry)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.tsx?$/.test(entry) && !entry.includes(".test.")) {
          const where = relative(packages, path).split("\\").join("/")
          if (!where.includes("/src/")) continue
          if (/\(\?:\[A-Za-z0-9\+\/\]\{4\}\)\*/.test(readFileSync(path, "utf8"))) offenders.push(where)
        }
      }
    }
    walk(packages)
    expect(offenders).toEqual([])
  })
})
