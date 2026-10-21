import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { AgentV2 } from "@novaclaw/core/agent"


const noChatOpener = () => Effect.die("this graph cannot open a colleague chat")

const removed: string[] = []
const parts = () =>
  ColleagueHandoff.fromParts({
    db: undefined as never,
    events: undefined as never,
    session: () => Effect.succeed({ agent: "nova" }),
    wake: () => Effect.succeed(true),
    store: {
      agents: () => Effect.succeed({}),
      removeAgent: (name: string) => Effect.sync(() => void removed.push(name)),
    } as never,
    chat: noChatOpener,
    roster: Effect.succeed([]),
    refresh: Effect.void,
    takenNames: Effect.succeed([]),
    forget: (name) => Effect.sync(() => void removed.push(`forgot:${name}`)),
  })

describe("retiring through the SHARED implementation", () => {
  test("🔴 Nova is refused, and nothing is removed or forgotten", async () => {
    removed.length = 0
    expect(await Effect.runPromise(parts().retire(AgentV2.NOVA_ID))).toBe(false)
    expect(removed).toEqual([])
  })

  test("🔴 an ordinary colleague is still retired — the control", () => {
    removed.length = 0
    return Effect.runPromise(parts().retire("theron")).then((ok) => {
      expect(ok).toBe(true)
      expect(removed).toEqual(["forgot:theron", "theron"])
    })
  })

  test("the check is the shared protected set, not a local string", () => {
    expect(AgentV2.isProtected(AgentV2.NOVA_ID)).toBe(true)
    expect(AgentV2.isProtected("theron")).toBe(false)
  })
})
