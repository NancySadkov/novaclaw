import fs from "node:fs"
import path from "node:path"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AgentRetire } from "@novaclaw/core/agent/retire"


const stubDb = () => {
  const chain: Record<string, unknown> = {}
  for (const method of ["insert", "values", "delete", "where", "update", "set", "select", "from", "orderBy", "limit"])
    chain[method] = () => chain
  chain["run"] = () => Effect.void
  chain["all"] = () => Effect.succeed([])
  chain["get"] = () => Effect.succeed(undefined)
  return chain
}

describe("the declared cleaner list", () => {
  test("🔴 names every subsystem that keys rows on an agent id", () => {
    expect([...AgentRetire.CLEANERS]).toEqual([
      "workers",
      "schedules",
      "default-agent",
      "workspace",
      "avatar",
      "diary",
      "messengers",
    ])
  })

  test("a cleaner registers for the life of a scope, and unregisters after", async () => {
    expect(AgentRetire.registered()).not.toContain("workspace")
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRetire.registerCleaner("workspace", () => Effect.void)
          expect(AgentRetire.registered()).toContain("workspace")
        }),
      ),
    )
    expect(AgentRetire.registered()).not.toContain("workspace")
  })

  test("🔴 every DECLARED cleaner is wired by the instance graph", () => {
    const source = fs.readFileSync(path.join(import.meta.dir, "..", "src", "agent", "removal.ts"), "utf8")
    for (const name of AgentRetire.CLEANERS) expect(source).toContain(`registerCleaner("${name}"`)
  })

  test("🔴 every registered cleaner RUNS, and one failing does not stop the rest", async () => {
    const ran: string[] = []
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* AgentRetire.registerCleaner("schedules", () => Effect.die(new Error("store is down")))
          yield* AgentRetire.registerCleaner("workers", () => Effect.void)
          yield* AgentRetire.registerCleaner("default-agent", (id) => Effect.sync(() => void ran.push(`default:${id}`)))
          yield* AgentRetire.registerCleaner("workspace", (id) => Effect.sync(() => void ran.push(`workspace:${id}`)))
          yield* AgentRetire.everything({
            db: stubDb() as never,
            events: { publish: () => Effect.void } as never,
            agent: "wren",
            at: 1,
          })
        }),
      ),
    )
    expect(ran).toEqual(["default:wren", "workspace:wren"])
  })
})
