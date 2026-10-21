import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "bun:test"

import { describeDuplicate, duplicateKeys } from "./json-config"

const ROOT = join(import.meta.dir, "..", "..")

describe("duplicateKeys", () => {
  it("🔴 finds the three-declarations-of-one-key shape, and names every line", () => {
    const text = ['{', '  "options": { "typeAware": true },', '  "rules": {},', '  "options": {},', '  "options": { "typeAware": true }', '}'].join("\n") // prettier-ignore
    const [found, ...rest] = duplicateKeys(text)
    expect(rest).toEqual([])
    expect(found?.key).toBe("options")
    expect(found?.lines).toEqual([2, 4, 5])
    expect(found?.path).toBe("$")
    expect(describeDuplicate("x.json", found!)).toContain("only line 5 survives")
  })

  it("🔴 NEGATIVE CONTROL — two objects in one array share every key and that is legal", () => {
    expect(duplicateKeys('{ "rules": [ { "id": 1, "on": true }, { "id": 2, "on": false } ] }')).toEqual([])
  })

  it("🔴 NEGATIVE CONTROL — a key-shaped STRING VALUE is not a declaration", () => {
    expect(duplicateKeys('{ "a": "\\"a\\": 1", "b": "a: 2" }')).toEqual([])
  })

  it("🔴 NEGATIVE CONTROL — a key-shaped line inside a COMMENT is not a declaration", () => {
    const text = ['{', '  "a": 1,', '  // "a": 2,', '  /* "a": 3 */', '  "b": 4', '}'].join("\n") // prettier-ignore
    expect(duplicateKeys(text)).toEqual([])
  })

  it("distinguishes nesting levels — the same key one level down is a different key", () => {
    expect(duplicateKeys('{ "a": 1, "b": { "a": 2 } }')).toEqual([])
  })

  it("reports a nested collision with the path a reader can navigate to", () => {
    const found = duplicateKeys('{ "compilerOptions": { "strict": true, "strict": false } }')
    expect(found).toHaveLength(1)
    expect(found[0]?.key).toBe("strict")
    expect(found[0]?.path).toBe("$.compilerOptions")
  })

  it("reports a collision inside an array element, and says it is in one", () => {
    const found = duplicateKeys('{ "rules": [ { "id": 1, "id": 2 } ] }')
    expect(found).toHaveLength(1)
    expect(found[0]?.path).toBe("$.rules[]")
  })

  it("never throws on malformed or truncated input", () => {
    for (const text of ["", "{", '{"a": ', "not json at all", '{"a":1,,}', '{"a": "unterminated'])
      expect(() => duplicateKeys(text)).not.toThrow()
  })
})

describe("no tracked JSON config declares a key twice", () => {
  const tracked = () => {
    const proc = spawnSync("git", ["ls-files", "-z", "--", "*.json", "*.jsonc"], {
      cwd: ROOT,
      encoding: "utf8",
      timeout: 30_000,
    })
    return (proc.stdout ?? "").split("\0").filter(Boolean)
  }

  it("sweeps every one of them", () => {
    const files = tracked()
    expect(files.length).toBeGreaterThan(50)
    const offenders: string[] = []
    for (const file of files) {
      let text: string
      try {
        text = readFileSync(join(ROOT, file), "utf8")
      } catch {
        continue
      }
      for (const duplicate of duplicateKeys(text)) offenders.push(describeDuplicate(file, duplicate))
    }
    expect(offenders).toEqual([])
  })
})
