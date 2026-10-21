import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { stripComments } from "@novaclaw/core/test/source-scan"

const ROOT = join(import.meta.dir, "..", "..", "..", "..")
const read = (relative: string) => {
  const raw = readFileSync(join(ROOT, relative), "utf8")
  expect(raw.length, `${relative} must be readable — a moved file must fail LOUDLY`).toBeGreaterThan(300)
  return raw
}

const code = (relative: string) => stripComments(read(relative), relative)

const MIDDLEWARE = "packages/novaclaw/src/server/routes/instance/httpapi/middleware/cors-outcome-log.ts"
const SERVER = "packages/novaclaw/src/server/routes/instance/httpapi/server.ts"
const EVENTS = "packages/schema/src/log-events.ts"


describe("the CORS outcome log is mounted where it can see the answer", () => {
  const middlewareStack = () => {
    const server = code(SERVER)
    const at = server.indexOf("corsVaryFix", server.indexOf("Layer.provide(["))
    expect(at, "corsVaryFix must be listed in the middleware stack").toBeGreaterThan(-1)
    const start = server.lastIndexOf("Layer.provide([", at)
    const end = server.indexOf("])", at)
    return server.slice(start, end + 2)
  }

  test("it is in the layer list, not merely defined", () => {
    expect(code(SERVER)).toContain('import { corsOutcomeLog } from "./middleware/cors-outcome-log"')
    expect(middlewareStack(), "the middleware stack must carry corsOutcomeLog").toContain("corsOutcomeLog")
  })

  test("🔴 it is listed BEFORE corsVaryFix and cors(), so it records the FINAL headers", () => {
    const stack = middlewareStack()
    const at = (needle: string) => stack.indexOf(needle)
    expect(at("corsOutcomeLog")).toBeGreaterThan(-1)
    expect(at("corsVaryFix")).toBeGreaterThan(-1)
    expect(at("cors(corsOptions)")).toBeGreaterThan(-1)
    expect(at("corsOutcomeLog"), "must observe the response, so it must be listed first").toBeLessThan(
      at("corsVaryFix"),
    )
    expect(at("corsOutcomeLog"), "must observe the response, so it must be listed first").toBeLessThan(
      at("cors(corsOptions)"),
    )
  })
})

describe("the four outcomes are distinguishable", () => {
  const middleware = code(MIDDLEWARE)

  test("a preflight is recognised by METHOD, not by the presence of a cors header", () => {
    expect(middleware).toMatch(/request\.method !== "OPTIONS"/)
  })

  test("🔴 passthrough is separated from refused BY STATUS — the whole question", () => {
    expect(middleware).toMatch(/status >= 200 && status < 300 \? "refused" : "passthrough"/)
    expect(middleware).toContain('"server.cors.preflight.passthrough"')
    expect(middleware).toContain('"server.cors.preflight.refused"')
  })

  test("a missing Origin is its own outcome, not a silent pass", () => {
    expect(middleware).toContain('"server.cors.preflight.noorigin"')
  })

  test("the status is recorded on EVERY outcome, since it is the discriminator", () => {
    expect(middleware).toContain('"server.cors.status": status')
  })
})

describe("the events are declared, and the boring one is quiet", () => {
  const events = code(EVENTS)

  test.each([
    "server.cors.preflight.allowed",
    "server.cors.preflight.noorigin",
    "server.cors.preflight.refused",
    "server.cors.preflight.passthrough",
  ])("%s is declared in the log schema", (name) => {
    expect(events).toContain(`"${name}"`)
  })

  test("a preflight fires on every cross-origin fetch, so the ALLOWED case must be debug", () => {
    const allowed = /"server\.cors\.preflight\.allowed":\s*\{[\s\S]*?level: "(\w+)"/.exec(events)?.[1]
    expect(allowed, "the allowed case must declare a level").toBeDefined()
    expect(allowed).toBe("debug")
    for (const name of ["noorigin", "refused", "passthrough"]) {
      const level = new RegExp(`"server\\.cors\\.preflight\\.${name}":\\s*\\{[\\s\\S]*?level: "(\\w+)"`).exec(
        events,
      )?.[1]
      expect(level, `${name} must declare a level`).toBeDefined()
      expect(level, `${name} must be warn — it is an unexpected shape`).toBe("warn")
    }
  })

  test("a refused or bypassed preflight is user-visible content, not internal", () => {
    for (const name of ["refused", "passthrough"]) {
      const block = new RegExp(`"server\\.cors\\.preflight\\.${name}":[\\s\\S]*?content: "(\\w+)"`).exec(events)?.[1]
      expect(block, `${name} must declare content`).toBeDefined()
      expect(block).toBe("user")
    }
  })
})
