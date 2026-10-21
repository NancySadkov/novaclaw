import { describe, expect, test } from "bun:test"
import {
  chatFor,
  chatToClear,
  formatRate,
  liveFor,
  ratePerMinute,
  rosterState,
  rosterTask,
  rootsToClear,
  terminalAttention,
  threadRate,
  threadOf,
  type SessionLike,
} from "./roster-live"

const session = (over: Partial<SessionLike> & { id: string }): SessionLike => ({
  time: { created: 1 },
  ...over,
})

const tokens = (output: number) => ({ input: 0, output, reasoning: 0, cache: { read: 0, write: 0 } })

describe("the ONE chat a colleague has", () => {
  test("is the live root chat bound to that agent", () => {
    const sessions = [
      session({ id: "a", agent: "theron", time: { created: 1 } }),
      session({ id: "b", agent: "kallias", time: { created: 2 } }),
    ]
    expect(chatFor(sessions, "theron")?.id).toBe("a")
    expect(chatFor(sessions, "nobody")).toBeUndefined()
  })

  test("a sub-agent thread is never mistaken for the colleague's own chat", () => {
    const sessions = [
      session({ id: "root", agent: "theron", time: { created: 1 } }),
      session({ id: "child", parentID: "root", agent: "theron", time: { created: 9 } }),
    ]
    expect(chatFor(sessions, "theron")?.id).toBe("root")
  })

  test("an ARCHIVED chat never wins, however recent", () => {
    const sessions = [
      session({ id: "old", agent: "theron", time: { created: 1, updated: 99, archived: 100 } }),
      session({ id: "fresh", agent: "theron", time: { created: 50 } }),
    ]
    expect(chatFor(sessions, "theron")?.id).toBe("fresh")
  })

  test("with two live chats the most recently touched wins, deterministically", () => {
    const sessions = [
      session({ id: "stale", agent: "theron", time: { created: 1, updated: 2 } }),
      session({ id: "recent", agent: "theron", time: { created: 1, updated: 8 } }),
    ]
    expect(chatFor(sessions, "theron")?.id).toBe("recent")
    expect(chatFor([...sessions].reverse(), "theron")?.id).toBe("recent")
  })
})

describe("the chat Clear acts on", () => {
  const umbris = [
    session({ id: "one", agent: "umbris", time: { created: 1, updated: 10, archived: 20 } }),
    session({ id: "two", agent: "umbris", time: { created: 2, updated: 30, archived: 40 } }),
    session({ id: "three", agent: "umbris", time: { created: 3, updated: 25, archived: 50 } }),
  ]

  test("the OWNER'S CASE: every chat archived, so the newest archived one is what Clear takes", () => {
    expect(chatFor(umbris, "umbris")).toBeUndefined()
    expect(chatToClear(umbris, "umbris", "/")?.id).toBe("two")
  })

  test("the chat the ROUTE names wins, even when a live chat exists elsewhere", () => {
    const sessions = [...umbris, session({ id: "live", agent: "umbris", time: { created: 9, updated: 9 } })]
    expect(chatToClear(sessions, "umbris", "/session/local/three")?.id).toBe("three")
    expect(chatToClear(sessions, "umbris", "/")?.id).toBe("live")
  })

  test("a route naming ANOTHER colleague's chat does not drag it in", () => {
    const sessions = [...umbris, session({ id: "elsewhere", agent: "theron", time: { created: 9 } })]
    expect(chatToClear(sessions, "umbris", "/session/local/elsewhere")?.id).toBe("two")
  })

  test("it matches a whole path SEGMENT, never a substring of one", () => {
    const sessions = [
      session({ id: "ses_ab", agent: "umbris", time: { created: 1, updated: 1, archived: 2 } }),
      session({ id: "ses_zz", agent: "umbris", time: { created: 3, updated: 9, archived: 4 } }),
    ]
    expect(chatToClear(sessions, "umbris", "/session/local/ses_abcdef")?.id).toBe("ses_zz")
    expect(chatToClear(sessions, "umbris", "/session/local/ses_ab")?.id).toBe("ses_ab")
  })

  test("a sub-agent thread is never the thing cleared, even when the route names it", () => {
    const sessions = [
      session({ id: "root", agent: "umbris", time: { created: 1 } }),
      session({ id: "child", parentID: "root", agent: "umbris", time: { created: 5 } }),
    ]
    expect(chatToClear(sessions, "umbris", "/session/local/child")?.id).toBe("root")
  })

  test("a colleague that has never had a chat still reports nothing to clear", () => {
    expect(chatToClear(umbris, "nobody", "/")).toBeUndefined()
    expect(chatToClear([], "umbris", "/session/local/anything")).toBeUndefined()
  })
})

describe("rootsToClear — every chat a Clear must take", () => {
  const ids = (sessions: readonly SessionLike[], agentID: string, routePath: string) =>
    rootsToClear(sessions, agentID, routePath).map((row) => row.id)
  const archivedRoots = [
    session({ id: "one", agent: "umbris", time: { created: 1, updated: 10, archived: 20 } }),
    session({ id: "two", agent: "umbris", time: { created: 2, updated: 30, archived: 40 } }),
    session({ id: "three", agent: "umbris", time: { created: 3, updated: 25, archived: 50 } }),
  ]
  const live = session({ id: "ses_umbris", agent: "umbris", time: { created: 4, updated: 60 } })
  const withLive = [...archivedRoots, live]

  test("🔴 a live root that would be handed straight back is cleared WITH the one the user meant", () => {
    expect(ids(withLive, "umbris", "/session/local/one")).toEqual(["one", "ses_umbris"])
  })

  test("the live root alone is taken when the route names no chat of this colleague", () => {
    expect(ids(withLive, "umbris", "/")).toEqual(["ses_umbris"])
  })

  test("every live root is taken when several exist — the legacy-row case this exists for", () => {
    const second = session({ id: "legacy", agent: "umbris", time: { created: 5, updated: 61 } })
    expect(ids([...withLive, second], "umbris", "/session/local/legacy")).toEqual(["legacy", "ses_umbris"])
  })

  test("ARCHIVED roots are left alone — history the picker still shows", () => {
    const taken = ids(withLive, "umbris", "/session/local/one")
    expect(taken).toContain("one")
    expect(taken).not.toContain("three")
  })

  test("another colleague's roots and this colleague's sub-agents are never taken", () => {
    const sessions: readonly SessionLike[] = [
      live,
      session({ id: "child", parentID: "ses_umbris", agent: "umbris", time: { created: 6, updated: 62 } }),
      session({ id: "ses_theron", agent: "theron", time: { created: 7, updated: 63 } }),
    ]
    expect(ids(sessions, "umbris", "/")).toEqual(["ses_umbris"])
  })

  test("a colleague that has never had a chat still reports nothing", () => {
    expect(rootsToClear(archivedRoots, "nobody", "/")).toEqual([])
    expect(rootsToClear([], "umbris", "/")).toEqual([])
  })
})

describe("what the colleague has spent", () => {
  test("rolls up its sub-agent threads — staff spend on their officer's behalf", () => {
    const sessions = [
      session({ id: "root", agent: "theron", tokens: tokens(100) }),
      session({ id: "child", parentID: "root", tokens: tokens(30) }),
      session({ id: "grandchild", parentID: "child", tokens: tokens(7) }),
      session({ id: "elsewhere", agent: "kallias", tokens: tokens(1000) }),
    ]
    expect(liveFor(sessions, "theron").tokens.generated).toBe(137)
  })

  test("a cycle in the parent chain terminates instead of hanging the first screen", () => {
    const sessions = [
      session({ id: "root", agent: "theron", parentID: "loop", tokens: tokens(1) }),
      session({ id: "loop", parentID: "root", tokens: tokens(1) }),
    ]
    expect(threadOf(sessions, "root").map((item) => item.id)).toEqual(["root", "loop"])
  })
})

describe("an officer's live worker tree", () => {
  const sessions = [
    session({ id: "root", agent: "theron" }),
    session({ id: "worker", parentID: "root", type: "sub-agent", title: "Inspect logs" }),
    session({ id: "nested", parentID: "worker", type: "sub-agent" }),
    session({ id: "fork", parentID: "root", type: "interactive" }),
    session({ id: "elsewhere", agent: "kallias" }),
  ]

  test("adds every thread's current generated-token rate", () => {
    const rates: Record<string, number> = { root: 2, worker: 3, nested: 4, fork: 5, elsewhere: 99 }
    expect(threadRate(sessions, "root", (id) => rates[id])).toBe(14)
    expect(threadRate(sessions, "missing", (id) => rates[id])).toBeUndefined()
  })
})

describe("what a colleague with no chat yet reports", () => {
  test("nothing invented — no session, no title, zero spend", () => {
    const live = liveFor([], "theron")
    expect(live).toMatchObject({ sessionID: undefined, title: undefined, updatedAt: undefined })
    expect(live.tokens.generated).toBe(0)
  })

  test("a chat with no title yet reports no title, not an empty string", () => {
    const live = liveFor([session({ id: "a", agent: "theron", title: "   " })], "theron")
    expect(live.title).toBeUndefined()
  })

  test("the auto-generated title is reused verbatim", () => {
    const live = liveFor([session({ id: "a", agent: "theron", title: "Glyph description request" })], "theron")
    expect(live.title).toBe("Glyph description request")
  })
})

describe("the rate on the row", () => {
  const now = 1_000 * 60_000

  test("averages over the WINDOW, not over the minutes that happen to have rows", () => {
    expect(ratePerMinute([{ minute: 998, generated: 600 }], { now, window: 10 })).toBe(60)
  })

  test("sums every minute inside the window and ignores what falls outside it", () => {
    const series = [
      { minute: 1000, generated: 100 },
      { minute: 995, generated: 100 },
      { minute: 980, generated: 9999 }, // older than the window
    ]
    expect(ratePerMinute(series, { now, window: 10 })).toBe(20)
  })

  test("a quiet window is UNDEFINED, never 0", () => {
    expect(ratePerMinute([], { now, window: 10 })).toBeUndefined()
    expect(ratePerMinute([{ minute: 900, generated: 500 }], { now, window: 10 })).toBeUndefined()
  })

  test("a future row cannot inflate the rate", () => {
    expect(ratePerMinute([{ minute: 1005, generated: 500 }], { now, window: 10 })).toBeUndefined()
  })
})

describe("printing the rate", () => {
  test("a rate below one per minute is `<1`, NEVER `0`", () => {
    expect(formatRate(0.2)).toBe("<1")
    expect(formatRate(0.9)).toBe("<1")
  })

  test("small rates keep a decimal, larger ones round", () => {
    expect(formatRate(1)).toBe("1")
    expect(formatRate(2.5)).toBe("2.5")
    expect(formatRate(42.4)).toBe("42")
  })
})

describe("rosterTask", () => {
  test("the declared title is what the card shows, the body is the tooltip", () => {
    expect(rosterTask({ currentTask: { title: "Review handshake", task: "reviewing the P2P handshake" } })).toEqual({
      title: "Review handshake",
      body: "reviewing the P2P handshake",
    })
  })

  test("a colleague that declared nothing shows its run state instead", () => {
    expect(rosterTask({ currentTask: undefined })).toBeUndefined()
    expect(rosterTask({ currentTask: { title: "   ", task: "reviewing the P2P handshake" } })).toBeUndefined()
  })
})

describe("rosterState — durable execution outranks stale live status", () => {
  test("running means Working", () => {
    expect(rosterState({ status: { type: "busy" }, working: true })).toBe("working")
  })

  test("not running means Idle", () => {
    expect(rosterState({ status: { type: "idle" }, working: false })).toBe("idle")
    expect(rosterState({ status: undefined, working: false })).toBe("idle")
  })

  test("durable execution overrides a stale Working status", () => {
    expect(rosterState({ status: { type: "busy" }, working: true, execution: { state: "settled" } })).toBe("idle")
    expect(rosterState({ status: { type: "busy" }, working: true, execution: { state: "recovering" } })).toBe("error")
  })

  test("a retrying provider is an ERROR, not an idle colleague", () => {
    expect(rosterState({ status: { type: "retry" }, working: false })).toBe("error")
    expect(rosterState({ status: { type: "retry" }, working: true })).toBe("error")
  })

  test("a terminal recovery outcome is Paused, never healthy Idle", () => {
    for (const state of ["paused", "failed", "interrupted"] as const) {
      expect(rosterState({ status: { type: "idle" }, working: false, execution: { state } })).toBe("paused")
    }
  })

  test("a paused attempt does not display Working from a stale status", () => {
    expect(rosterState({ status: { type: "busy" }, working: true, execution: { state: "paused" } })).toBe("paused")
  })

  test("🔴 a parked session is Waiting, not Working, even inside its open execution lease", () => {
    expect(rosterState({ status: { type: "waiting" }, working: true, execution: { state: "busy" } })).toBe("waiting")
    expect(rosterState({ status: { type: "waiting" }, working: false })).toBe("waiting")
    expect(rosterState({ status: { type: "waiting" }, working: true, execution: { state: "paused" } })).toBe("paused")
  })
})

describe("terminal attention", () => {
  test("a settled idle root without an exit result has no completion indication", () => {
    expect(terminalAttention({ lifecycle: "idle", execution: "settled" })).toBeUndefined()
  })

  test("paused, failed, and interrupted roots produce recovery attention", () => {
    for (const execution of ["paused", "failed", "interrupted"] as const) {
      expect(terminalAttention({ lifecycle: "idle", execution })).toBe("recovery")
    }
  })
  test("an explicit Stop does not ask for recovery attention", () => {
    expect(terminalAttention({ lifecycle: "idle", execution: "interrupted", failureClass: "interrupt" })).toBeUndefined()
  })

  test("an early idle does not claim a busy/recovering lease completed", () => {
    expect(terminalAttention({ lifecycle: "idle", execution: "busy" })).toBeUndefined()
    expect(terminalAttention({ lifecycle: "idle", execution: "recovering" })).toBeUndefined()
    expect(terminalAttention({ lifecycle: "busy", execution: "settled" })).toBeUndefined()
  })

  test("an exited lifecycle is completion because it follows the durable result event", () => {
    expect(terminalAttention({ lifecycle: "exited", execution: "busy" })).toBe("complete")
  })
})
