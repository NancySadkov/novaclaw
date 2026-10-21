import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { CAPABILITIES, CAPABILITY_SERVICE, type Capability } from "@novaclaw/core/plugin/internal"

const SRC = path.resolve(import.meta.dir, "..", "src")

const stripComments = (source: string): string =>
  source.replace(
    /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (match) => (match.startsWith("/") ? "" : match),
  )

const BY_SERVICE = new Map<string, Capability>(
  (Object.entries(CAPABILITY_SERVICE) as [Capability, string][]).map(([capability, service]) => [service, capability]),
)

interface PluginFile {
  readonly file: string
  readonly declared: readonly string[] | null
  readonly used: readonly string[]
}

const plugins = (): PluginFile[] => {
  const out: PluginFile[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue
      const source = stripComments(fs.readFileSync(full, "utf8"))
      const imports = /from "(?:\.{1,2}\/)+plugin\/internal"|from "\.\/internal"/.test(source)
      if (!imports || !/\bdefine\(\{/.test(source)) continue
      const declaration = /capabilities:\s*\[([^\]]*)\]/.exec(source)
      const declared = declaration
        ? [...declaration[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!).sort()
        : null
      const used = [
        ...new Set(
          [...source.matchAll(/yield\*\s+([A-Z][A-Za-z0-9]*)\.Service\b/g)]
            .map((m) => BY_SERVICE.get(m[1]!))
            .filter((capability): capability is Capability => capability !== undefined),
        ),
      ].sort()
      out.push({ file: path.relative(SRC, full).split(path.sep).join("/"), declared, used })
    }
  }
  walk(SRC)
  return out
}

describe("plugin capability declarations", () => {
  test("the scan is real — it finds the plugins we know are there", () => {
    const found = plugins()
    expect(found.length).toBeGreaterThanOrEqual(9)
    expect(found.map((entry) => entry.file)).toContain("config/plugin/reference.ts")
    expect(found.some((entry) => entry.declared?.length === 0)).toBe(true)
    expect(
      found.filter((entry) => entry.declared === null).map((entry) => entry.file),
      "a file calls the internal `define` but declares no capabilities — add one, or the scan is describing a world with a hole in it",
    ).toEqual([])
  })

  test("🔴 every declaration matches what the file actually reaches", () => {
    const drift = plugins()
      .filter((entry) => entry.declared !== null && entry.declared.join(",") !== entry.used.join(","))
      .map((entry) => `${entry.file}: declared [${entry.declared}] but reaches [${entry.used}]`)
    expect(
      drift,
      "a declaration that disagrees with the source is a permission surface describing the wrong thing",
    ).toEqual([])
  })

  test("the capability list and its service map cannot drift apart", () => {
    const names: string[] = [...CAPABILITIES]
    expect(names.sort()).toEqual(Object.keys(CAPABILITY_SERVICE).sort())
    expect(new Set(Object.values(CAPABILITY_SERVICE)).size).toBe(CAPABILITIES.length)
  })
})
