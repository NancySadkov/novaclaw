import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"


const OWNERS = [
  "standalone-server.ts",
  "local-instance.ts",
  "server.ts",
  "desktop-service.ts",
  "deferred-instance.ts",
] as const

const source = (file: string) => {
  const path = join(import.meta.dir, file)
  const raw = readFileSync(path, "utf8")
  expect(raw.length, `${file} must be readable — a moved owner must fail LOUDLY, not pass silently`).toBeGreaterThan(500)
  return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1")
}

describe("a supervisor never claims `running` before it has watched the server answer", () => {
  test("the vocabulary can express a start, so nothing is forced to lie to express one", () => {
    const supervise = readFileSync(join(import.meta.dir, "..", "..", "..", "script", "src", "supervise.ts"), "utf8")
    expect(supervise).toContain('phase: "starting"')
    const platform = readFileSync(
      join(import.meta.dir, "..", "..", "..", "app", "src", "context", "platform.tsx"),
      "utf8",
    )
    expect(platform, "packages/app/src/context/platform.tsx must be readable from here").toContain('phase: "starting"')
  })

  for (const owner of OWNERS) {
    test(`${owner} does not default to \`running\``, () => {
      const code = source(owner)
      for (const lie of [
        /SuperviseStatus\s*=\s*\{\s*phase:\s*"running"\s*\}/,
        /phase:\s*stopping\s*\?\s*"stopped"\s*:\s*"running"/,
        /phase:\s*closed\s*\?\s*"stopped"\s*:\s*"running"/,
        /phase:\s*"stopped"\s*\}\s*:\s*\{\s*phase:\s*"running"\s*\}/,
      ])
        expect(code, `${owner} still answers "is it up?" with yes before verification`).not.toMatch(lie)
    })
  }

  test("no owner claims `running` off a spawn it has not checked", () => {
    for (const owner of OWNERS) {
      const code = source(owner)
      expect(code, `${owner} reports "running" straight after starting its liveness monitor`).not.toMatch(
        /startMonitor\([^)]*\)\s*\n\s*report\(\{\s*phase:\s*"running"\s*\}\)/,
      )
      expect(code, `${owner} reports "running" straight after a respawn message`).not.toMatch(
        /note\("sidecar respawned"\)\s*\n\s*report\(\{\s*phase:\s*"running"\s*\}\)/,
      )
    }
  })

  test("every owner can still say `running`, or this ratchet proves nothing", () => {
    for (const owner of OWNERS.filter((name) => name !== "deferred-instance.ts")) {
      expect(source(owner), `${owner} can no longer report "running" at all`).toContain('"running"')
    }
    const deferred = source("deferred-instance.ts")
    expect(deferred, "the wrapper must still forward the phase its owner reports").toContain("owner?.state()")
  })
})
