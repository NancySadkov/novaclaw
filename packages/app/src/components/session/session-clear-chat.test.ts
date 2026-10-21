import { expect, test } from "bun:test"
import { clearOfficerChat } from "./session-clear-chat"

function fixture(
  options: {
    creation?: "throw" | "empty"
    removeError?: boolean
    gone?: readonly string[]
    empty?: boolean
  } = {},
) {
  const calls: string[] = []
  const rows = [
    { id: "old", title: "Old", directory: "/p", archived: 2 },
    { id: "live", title: "Live", directory: "/p", archived: null },
  ]
  const input = {
    agentID: "theron",
    name: "Theron",
    pathname: "/project/session/old",
    client: {
      agent: {
        chats: async () => ({ data: { data: options.empty ? [] : rows } }),
      },
      session: {
        remove: async ({ sessionID }: { sessionID: string }) => {
          calls.push(`remove:${sessionID}`)
          if (options.gone?.includes(sessionID))
            return { error: { _tag: "SessionNotFoundError", sessionID, message: `Session not found: ${sessionID}` } }
          return options.removeError ? { error: new Error("remove failed") } : {}
        },
        create: async (value: Record<string, unknown>) => {
          calls.push(`create:${value.agent}`)
          if (options.creation === "throw") throw new Error("create failed")
          return options.creation === "empty" ? {} : { data: { data: { id: "fresh" } } }
        },
      },
    },
    onReplacementFailed: (sessionIDs: string[]) => calls.push(`cleanup:${sessionIDs.sort().join(",")}`),
  }
  return { calls, run: () => clearOfficerChat(input) }
}

test("clearing removes the viewed archived chat and every live root before opening its replacement", async () => {
  const operation = fixture()
  const cleared = await operation.run()
  expect(cleared?.successor).toBe("fresh")
  expect([...(cleared?.removed ?? [])].sort()).toEqual(["live", "old"])
  expect(operation.calls.slice(0, -1).sort()).toEqual(["remove:live", "remove:old"])
  expect(operation.calls.at(-1)).toBe("create:theron")
})

for (const creation of ["throw", "empty"] as const) {
  test(`a ${creation} replacement result cleans up deleted tabs before reporting failure`, async () => {
    const operation = fixture({ creation })
    await expect(operation.run()).rejects.toThrow()
    expect(operation.calls.at(-1)).toBe("cleanup:live,old")
  })
}

test("a failed deletion cannot create a successor or close the surviving chat", async () => {
  const operation = fixture({ removeError: true })
  await expect(operation.run()).rejects.toThrow("remove failed")
  expect(operation.calls.length).toBe(1)
  expect(operation.calls[0]?.startsWith("remove:")).toBe(true)
})

test("no matching conversation makes no writes", async () => {
  const operation = fixture({ empty: true })
  expect(await operation.run()).toBeUndefined()
  expect(operation.calls).toEqual([])
})

test("🔴 a chat the server has ALREADY removed is not reported as a failed clear", async () => {
  const operation = fixture({ gone: ["old"] })
  const cleared = await operation.run()

  expect(cleared?.successor).toBe("fresh")
  expect([...(cleared?.alreadyGone ?? [])]).toEqual(["old"])
  expect([...(cleared?.removed ?? [])].sort()).toEqual(["live", "old"])
  expect(operation.calls.at(-1)).toBe("create:theron")
})

test("a removal that fails for any OTHER reason still fails the clear", async () => {
  const operation = fixture({ removeError: true })
  await expect(operation.run()).rejects.toThrow("remove failed")
  expect(operation.calls.length).toBe(1)
})

test("🔴 a request that never reached the instance is RETRIED, because the user already confirmed", async () => {
  let neverArrived = true
  const calls: string[] = []
  const client = {
    agent: { chats: async () => ({ data: { data: [{ id: "old", title: "Old", directory: "/p", archived: null }] } }) },
    session: {
      remove: async ({ sessionID }: { sessionID: string }) => {
        calls.push(`remove:${sessionID}`)
        if (neverArrived) {
          neverArrived = false
          throw new TypeError("Failed to fetch")
        }
        return {}
      },
      create: async (value: Record<string, unknown>) => {
        calls.push(`create:${value.agent}`)
        return { data: { data: { id: "fresh" } } }
      },
    },
  }
  const cleared = await clearOfficerChat({
    client: client as never,
    agentID: "theron",
    name: "Theron",
    pathname: "/project/session/old",
    onReplacementFailed: () => {},
  })

  expect(cleared?.successor).toBe("fresh")
  expect([...(cleared?.removed ?? [])]).toEqual(["old"])
  expect(calls).toEqual(["remove:old", "remove:old", "create:theron"])
})

test("🔴 the clear removes EXACTLY what the instance named, including a filed chat", async () => {
  const removed: string[] = []
  const client = {
    agent: {
      chats: async () => ({
        data: {
          data: [
            { id: "ses_newest", title: "n", directory: "/p", archived: null },
            { id: "ses_filed", title: "f", directory: "/p", archived: 42 },
          ],
        },
      }),
    },
    session: {
      remove: async ({ sessionID }: { sessionID: string }) => {
        removed.push(sessionID)
        return {}
      },
      create: async () => ({ data: { data: { id: "ses_successor" } } }),
    },
  }
  const cleared = await clearOfficerChat({
    client: client as never,
    agentID: "theron",
    name: "Theron",
    pathname: "/project/session/ses_filed",
    onReplacementFailed: () => {},
  })
  expect([...(cleared?.removed ?? [])].sort()).toEqual(["ses_filed", "ses_newest"])
  expect(removed.sort()).toEqual(["ses_filed", "ses_newest"])
  expect(cleared?.successor).toBe("ses_successor")
})

test("an instance that answers with no list fails the clear rather than reporting nothing to do", async () => {
  const client = {
    agent: { chats: async () => ({ data: { data: undefined } }) },
    session: {
      remove: async () => ({}),
      create: async () => ({ data: { data: { id: "ses_successor" } } }),
    },
  }
  await expect(
    clearOfficerChat({
      client: client as never,
      agentID: "theron",
      name: "Theron",
      pathname: "/project/session/old",
      onReplacementFailed: () => {},
    }),
  ).rejects.toBeDefined()
})
