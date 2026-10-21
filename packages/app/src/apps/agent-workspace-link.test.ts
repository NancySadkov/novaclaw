import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const read = (...segments: string[]): string => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const raw = readFileSync(path.join(here, "..", "..", "..", ...segments), "utf8")
  return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
}

describe("a colleague's workspace is reachable", () => {
  test("1. the roster stamps the workspace path server-side", () => {
    const source = read("server", "src", "handlers", "agent.ts")
    expect(source).toMatch(/workspace:\s*Scratch\.forAgent/)
  })

  test("2. the dialog reads it from the agent, never derives it", () => {
    const source = read("app", "src", "components", "officer-settings-screen.tsx")
    expect(source).toContain("workspace")
    expect(source).not.toMatch(/scratch[\/]/i)
  })

  test("3. the files page opens where it is asked to", () => {
    const source = read("app", "src", "pages", "files.tsx")
    expect(source).toContain("useSearchParams")
    expect(source).toMatch(/params\.path/)
  })

  test("the link points at the files route with the path encoded", () => {
    const source = read("app", "src", "components", "officer-settings-screen.tsx")
    expect(source).toMatch(/\/files\?path=\$\{encodeURIComponent/)
  })
})
