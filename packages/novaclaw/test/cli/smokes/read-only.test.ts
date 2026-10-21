import { describe, expect } from "bun:test"
import { Effect } from "effect"
import path from "path"
import { cliIt } from "../../lib/cli-process"

describe("novaclaw read-only commands (smoke)", () => {
  cliIt.live(
    "mcp list: exits 0",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const r = yield* novaclaw.spawn(["mcp", "list"])
        novaclaw.expectExit(r, 0, "mcp list")
      }),
    60_000,
  )

  cliIt.live(
    "providers list: exits 0 and prints the credentials section",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const r = yield* novaclaw.spawn(["providers", "list"])
        novaclaw.expectExit(r, 0, "providers list")
        expect(r.stdout).toContain("Credentials")
      }),
    60_000,
  )

  cliIt.live(
    "models: exits 0 and lists the test model",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const r = yield* novaclaw.spawn(["models"])
        novaclaw.expectExit(r, 0, "models")
        expect(r.stdout).toContain("test/test-model")
      }),
    60_000,
  )

  cliIt.live(
    "agent list: exits 0",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const r = yield* novaclaw.spawn(["agent", "list"])
        novaclaw.expectExit(r, 0, "agent list")
      }),
    60_000,
  )

  cliIt.live(
    "db path: exits 0 and prints a path or :memory:",
    ({ novaclaw }) =>
      Effect.gen(function* () {
        const r = yield* novaclaw.spawn(["db", "path"])
        novaclaw.expectExit(r, 0, "db path")
        const output = r.stdout.trim()
        expect(output === ":memory:" || (path.isAbsolute(output) && /\.(db|sqlite|sqlite3)$/i.test(output))).toBe(true)
      }),
    60_000,
  )
})
