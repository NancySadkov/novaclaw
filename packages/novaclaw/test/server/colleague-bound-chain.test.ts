import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"


const read = (...segments: string[]): string => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const raw = readFileSync(path.join(here, "..", "..", "..", ...segments), "utf8")
  return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
}

describe("a refused hand-off keeps its reason across the worker boundary", () => {
  test("1. the wire carries a `refused` outcome and a `reason`", () => {
    const source = read("core", "src", "session", "execution", "worker-protocol.ts")
    expect(source).toContain('"refused"')
    expect(source).toMatch(/reason:\s*Schema\.String/)
  })

  test("2. the host maps Delivery.refused onto it", () => {
    const source = read("novaclaw", "src", "session-worker", "interaction-bridge.ts")
    expect(source).toMatch(/refused\s*!==\s*undefined/)
    expect(source).toMatch(/outcome:\s*"refused"/)
  })

  test("3. the worker rebuilds a Delivery instead of dying on it", () => {
    const source = read("novaclaw", "src", "session-worker", "services.ts")
    expect(source).toMatch(/outcome\s*===\s*"refused"/)
    const arm = source.slice(source.indexOf('outcome === "refused"'))
    expect(arm.slice(0, 240)).toContain("Effect.succeed")
  })

  test("4. the tool raises the reason as a tool FAILURE, not an ok:false result", () => {
    const source = read("core", "src", "tool", "colleague.ts")
    expect(source).toMatch(/outcome\.refused\s*!==\s*undefined/)
    const arm = source.slice(source.indexOf("outcome.refused !== undefined"))
    expect(arm.slice(0, 160)).toContain("ToolFailure")
  })
})
