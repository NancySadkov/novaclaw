import { describe, expect, test } from "bun:test"
import { AgentWorkspace } from "@novaclaw/core/agent/workspace"
import { AgentV2 } from "@novaclaw/core/agent"
import { Scratch } from "@novaclaw/core/scratch"
import type { SessionMessage } from "@novaclaw/core/session/message"
import { isSteerText } from "@novaclaw/core/session/steer-provenance"


describe("the folder a colleague works on", () => {
  test("its own scratch when nothing is configured — never a shared one", () => {
    expect(AgentWorkspace.folderFor({ agentID: "theron", directory: undefined, kind: "agent" })).toBe(
      Scratch.forAgent("theron"),
    )
    expect(Scratch.forAgent("theron")).not.toBe(Scratch.forAgent("aris"))
  })

  test("the configured project when there is one", () => {
    expect(AgentWorkspace.folderFor({ agentID: "theron", directory: "D:/books", kind: "agent" })).toBe("D:/books")
  })

  test("pure Chat and the human owner ignore even a stale configured project", () => {
    for (const kind of ["chat", "human"] as const)
      expect(AgentWorkspace.folderFor({ agentID: "theron", directory: "D:/books", kind })).toBe(
        Scratch.forAgent("theron"),
      )
  })

  test("🔴 only the officer's kind decides its posture; nothing else can make an agent a chat", () => {
    const elara = { kind: "agent", directory: "D:/elara" } as const
    expect(AgentV2.kindOf(elara)).toBe("agent")
    expect(AgentWorkspace.folderFor({ agentID: "xenia", directory: elara.directory, kind: AgentV2.kindOf(elara) })).toBe(
      "D:/elara",
    )
    expect(AgentV2.kindOf({ kind: "chat" })).toBe("chat")
    expect(AgentV2.kindOf({})).toBe("agent")
    expect(AgentV2.kindOf({ kind: "bogus" })).toBe("agent")
  })

  test("blank and whitespace are NOT a folder", () => {
    for (const value of ["", "   "])
      expect(AgentWorkspace.folderFor({ agentID: "theron", directory: value, kind: "agent" })).toBe(
        Scratch.forAgent("theron"),
      )
  })
})

describe("whether a reassignment happened at all", () => {
  test("unset → the same colleague's scratch path is NOT a move", () => {
    expect(AgentWorkspace.moved({ agentID: "theron", from: undefined, to: Scratch.forAgent("theron") })).toBe(false)
  })

  test("a real change IS a move, in both directions", () => {
    expect(AgentWorkspace.moved({ agentID: "theron", from: undefined, to: "D:/books" })).toBe(true)
    expect(AgentWorkspace.moved({ agentID: "theron", from: "D:/books", to: undefined })).toBe(true)
    expect(AgentWorkspace.moved({ agentID: "theron", from: "D:/books", to: "D:/ledger" })).toBe(true)
  })

  test("the same folder twice is not a move", () => {
    expect(AgentWorkspace.moved({ agentID: "theron", from: "D:/books", to: "D:/books" })).toBe(false)
  })
})

describe("whether a transcript has model output", () => {
  const message = (value: unknown) => value as SessionMessage.Message

  test("a new chat, a user-only chat, and an empty assistant turn are not output", () => {
    expect(AgentWorkspace.hasModelOutput([])).toBe(false)
    expect(AgentWorkspace.hasModelOutput([message({ type: "user", text: "hello" })])).toBe(false)
    expect(AgentWorkspace.hasModelOutput([message({ type: "assistant", content: [{ type: "text", text: "" }] })])).toBe(
      false,
    )
  })

  test("text, reasoning, and an actual tool call count as model output", () => {
    for (const content of [
      [{ type: "text", text: "done" }],
      [{ type: "reasoning", text: "checking" }],
      [{ type: "tool", state: { status: "pending", input: '{"path":"a"}' } }],
      [{ type: "tool", state: { status: "completed", input: {} } }],
    ])
      expect(AgentWorkspace.hasModelOutput([message({ type: "assistant", content })])).toBe(true)
  })

  test("a compaction is evidence that earlier model output existed", () => {
    expect(AgentWorkspace.hasModelOutput([message({ type: "compaction", summary: "answer", recent: "" })])).toBe(true)
  })
})

describe("what the colleague is told", () => {
  const move = { from: "D:/books", to: "D:/ledger", ownScratch: false }

  test("both ends are named — knowing only the destination cannot date a stale plan", () => {
    const notice = AgentWorkspace.reassignmentNotice(move)
    expect(notice).toContain("D:/books")
    expect(notice).toContain("D:/ledger")
    expect(isSteerText(notice), "the renderer can fold this automated nudge").toBe(true)
  })

  test("it says the old conversation was filed and this one starts in the new folder", () => {
    const notice = AgentWorkspace.reassignmentNotice(move)
    expect(notice).toContain("filed")
    expect(notice).toContain("starts")
    expect(notice).toContain("D:/ledger")
  })

  test("it does NOT strand the chat, nor hand the user homework", () => {
    const notice = AgentWorkspace.reassignmentNotice(move).toLowerCase()
    for (const stranded of ["still rooted in", "cannot work on", "clear this chat", "will not find them"])
      expect(notice).not.toContain(stranded)
  })

  test("the own-scratch return is reported the same way", () => {
    const notice = AgentWorkspace.reassignmentNotice({ from: "D:/books", to: "D:/scratch/wren", ownScratch: true })
    expect(notice).toContain("your own")
    expect(notice).toContain("filed")
    expect(notice.toLowerCase()).not.toContain("clear this chat")
  })
})
