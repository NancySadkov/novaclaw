import { describe, expect, test } from "bun:test"
import { SessionInput } from "../input"
import type { SessionMessage } from "../message"
import {
  detectDoomLoop,
  redirectMessage,
  DOOM_LOOP_THRESHOLD,
  toolTargetKey,
  detectFailureStreak,
  failureStreakMessage,
  toolCallsSinceLastUser,
  isEmptyAssistantTurn,
  lastAssistantText,
  FAILURE_STREAK_THRESHOLD,
  patchTarget,
} from "./doom-loop"

const call = (name: string, input: string) => ({ name, input })
const fail = (name: string, input: string, failed = true) => ({ name, input, failed })

const userMsg = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message
const steerMsg = (text: string) =>
  ({ type: "user", text: SessionInput.applySteerProvenance(text) }) as unknown as SessionMessage.Message
const toolPart = (
  name: string,
  input: Record<string, unknown>,
  failed: boolean,
  structured: Record<string, unknown> = {},
) => ({
  type: "tool",
  name,
  state: { status: failed ? "error" : "completed", input, structured },
})
const assistantMsg = (parts: ReadonlyArray<Record<string, unknown>>, error?: { message: string }) =>
  ({ type: "assistant", content: parts, ...(error ? { error } : {}) }) as unknown as SessionMessage.Message
const textPart = (text: string) => ({ type: "text", text })
const reasoningPart = (text: string) => ({ type: "reasoning", text })

describe("detectDoomLoop", () => {
  test("three identical consecutive calls trips it", () => {
    const c = call("bash", '{"command":"gcc x.c"}')
    expect(detectDoomLoop([c, c, c])).toEqual(c)
  })

  test("fewer than threshold does not trip", () => {
    const c = call("bash", '{"command":"gcc x.c"}')
    expect(detectDoomLoop([c, c])).toBeUndefined()
  })

  test("only the LAST threshold calls matter (recovers then loops)", () => {
    const a = call("read", '{"path":"a"}')
    const b = call("bash", '{"command":"make"}')
    expect(detectDoomLoop([a, b, b, b])).toEqual(b)
  })

  test("different args break the loop", () => {
    expect(
      detectDoomLoop([
        call("bash", '{"command":"a"}'),
        call("bash", '{"command":"b"}'),
        call("bash", '{"command":"a"}'),
      ]),
    ).toBeUndefined()
  })

  test("same args but different tool is not a loop", () => {
    expect(detectDoomLoop([call("read", "{}"), call("write", "{}"), call("read", "{}")])).toBeUndefined()
  })

  test("custom threshold of 2", () => {
    const c = call("glob", '{"pattern":"*.ts"}')
    expect(detectDoomLoop([c, c], 2)).toEqual(c)
  })

  test("trailing recent window after a long non-looping history", () => {
    const noise = Array.from({ length: 10 }, (_, i) => call("read", `{"path":"${i}"}`))
    const c = call("bash", '{"command":"loop"}')
    expect(detectDoomLoop([...noise, c, c, c])).toEqual(c)
  })

  test("🔴 three identical world actions are progress, not a loop: pressing Tab moves focus each time", () => {
    const tab = {
      name: "tool_call",
      input: '{"input":{"action":"key","keys":"Tab"},"name":"computer"}',
      sideEffect: "non-idempotent" as const,
    }
    expect(detectDoomLoop([tab, tab, tab])).toBeUndefined()
  })

  test("a world action in the window does not hide an identical read loop behind it", () => {
    const tab = {
      name: "tool_call",
      input: '{"input":{"action":"key","keys":"Tab"},"name":"computer"}',
      sideEffect: "non-idempotent" as const,
    }
    const read = call("read", '{"path":"a"}')
    expect(detectDoomLoop([tab, read, read, read])).toEqual(read)
  })

  test("an identical read is still a loop: repeating it cannot produce new information", () => {
    const read = { name: "read", input: '{"path":"a"}', sideEffect: "read" as const }
    expect(detectDoomLoop([read, read, read])).toEqual(read)
  })
})

describe("redirectMessage", () => {
  test("names the offending tool and threshold and says stop", () => {
    const msg = redirectMessage(call("bash", "{}"))
    expect(msg).toContain("`bash`")
    expect(msg).toContain(String(DOOM_LOOP_THRESHOLD))
    expect(msg.toLowerCase()).toContain("loop")
  })
})

describe("toolTargetKey", () => {
  test("file tools key on path, ignoring other args", () => {
    expect(toolTargetKey("edit", '{"path":"src/a.ts","oldString":"x","newString":"y"}')).toBe(
      toolTargetKey("edit", '{"path":"src/a.ts","oldString":"p","newString":"q"}'),
    )
  })

  test("bash keys on the first line of the command", () => {
    expect(toolTargetKey("bash", '{"command":"make\\nmore"}')).toBe(toolTargetKey("bash", '{"command":"make\\nother"}'))
    expect(toolTargetKey("bash", '{"command":"make"}')).not.toBe(toolTargetKey("bash", '{"command":"gcc x.c"}'))
  })

  test("glob/grep key on pattern, not the surrounding path", () => {
    expect(toolTargetKey("grep", '{"pattern":"foo","path":"a"}')).toBe(
      toolTargetKey("grep", '{"pattern":"foo","path":"b"}'),
    )
  })

  test("different tools with the same path are different targets", () => {
    expect(toolTargetKey("read", '{"path":"x"}')).not.toBe(toolTargetKey("write", '{"path":"x"}'))
  })

  test("unparseable input falls back to raw args, still keyed by tool", () => {
    expect(toolTargetKey("bash", "not json")).toBe(toolTargetKey("bash", "not json"))
    expect(toolTargetKey("bash", "not json")).not.toBe(toolTargetKey("read", "not json"))
  })
})

describe("detectFailureStreak", () => {
  test("five same-target failures trips it", () => {
    const calls = Array.from({ length: 5 }, () => fail("bash", '{"command":"gcc x.c"}'))
    const streak = detectFailureStreak(calls)
    expect(streak?.count).toBe(5)
    expect(streak?.name).toBe("bash")
  })

  test("cosmetic arg rewording still trips (the whole point of A2)", () => {
    const calls = Array.from({ length: 6 }, (_, i) => fail("write", `{"path":"out.txt","content":"v${i}"}`))
    expect(detectFailureStreak(calls)?.count).toBe(6)
    expect(detectDoomLoop(calls.map(({ name, input }) => ({ name, input })))).toBeUndefined()
  })

  test("a success breaks the streak", () => {
    const calls = [
      fail("bash", '{"command":"make"}'),
      fail("bash", '{"command":"make"}'),
      fail("bash", '{"command":"make"}', false),
      fail("bash", '{"command":"make"}'),
      fail("bash", '{"command":"make"}'),
    ]
    expect(detectFailureStreak(calls)).toBeUndefined()
  })

  test("a different target breaks the streak", () => {
    const calls = [...Array.from({ length: 4 }, () => fail("read", '{"path":"a"}')), fail("read", '{"path":"b"}')]
    expect(detectFailureStreak(calls)).toBeUndefined()
  })

  test("fewer than threshold does not trip", () => {
    const calls = Array.from({ length: FAILURE_STREAK_THRESHOLD - 1 }, () => fail("read", '{"path":"a"}'))
    expect(detectFailureStreak(calls)).toBeUndefined()
  })

  test("newest call must be a failure", () => {
    const calls = [
      ...Array.from({ length: 5 }, () => fail("read", '{"path":"a"}')),
      fail("read", '{"path":"a"}', false),
    ]
    expect(detectFailureStreak(calls)).toBeUndefined()
  })

  test("only the trailing same-target run counts (recovers then loops)", () => {
    const calls = [
      fail("glob", '{"pattern":"*.md"}', false),
      ...Array.from({ length: FAILURE_STREAK_THRESHOLD }, () => fail("bash", '{"command":"loop"}')),
    ]
    expect(detectFailureStreak(calls)?.name).toBe("bash")
  })
})

describe("failureStreakMessage", () => {
  test("names count, tool, and target and says stop repeating", () => {
    const msg = failureStreakMessage({ name: "bash", target: "gcc x.c", count: 5 })
    expect(msg).toContain("5")
    expect(msg).toContain("`bash`")
    expect(msg).toContain("gcc x.c")
    expect(msg.toLowerCase()).toContain("stop repeating")
  })
})

describe("long-horizon work", () => {
  test("a thousand distinct successful calls are progress, never a loop", () => {
    const calls = Array.from({ length: 1_000 }, (_, index) =>
      fail("read", JSON.stringify({ path: `file-${index}.ts` }), false),
    )
    expect(detectDoomLoop(calls)).toBeUndefined()
    expect(detectFailureStreak(calls)).toBeUndefined()
  })
})

describe("toolCallsSinceLastUser", () => {
  test("scopes to calls after the last real user message", () => {
    const context = [
      userMsg("first task"),
      assistantMsg([toolPart("read", { path: "a" }, false)]),
      userMsg("second task"),
      assistantMsg([toolPart("bash", { command: "make" }, true), toolPart("bash", { command: "make" }, true)]),
    ]
    const calls = toolCallsSinceLastUser(context)
    expect(calls.length).toBe(2)
    expect(calls.every((c) => c.name === "bash" && c.failed)).toBe(true)
  })

  test("a harness steer does NOT reset the window (the A2 regression)", () => {
    const context = [
      userMsg("do the thing"),
      assistantMsg([toolPart("bash", { command: "make" }, true)]),
      steerMsg("Stop repeating that call."),
      assistantMsg([toolPart("bash", { command: "make" }, true)]),
    ]
    expect(toolCallsSinceLastUser(context).length).toBe(2)
  })

  test("a REAL user message resets the window even after steers", () => {
    const context = [
      userMsg("old goal"),
      assistantMsg([toolPart("bash", { command: "make" }, true)]),
      steerMsg("nudge"),
      userMsg("new goal"),
      assistantMsg([toolPart("read", { path: "x" }, false)]),
    ]
    const calls = toolCallsSinceLastUser(context)
    expect(calls.length).toBe(1)
    expect(calls[0]!.name).toBe("read")
  })

  test("classifies error-status parts as failures, completed as successes", () => {
    const context = [
      userMsg("go"),
      assistantMsg([toolPart("edit", { path: "f" }, true), toolPart("edit", { path: "f" }, false)]),
    ]
    const calls = toolCallsSinceLastUser(context)
    expect(calls.map((c) => c.failed)).toEqual([true, false])
  })

  test("preserves structured output for outcome-aware harness checks", () => {
    const structured = { completed: false, terminal: false }
    const context = [userMsg("go"), assistantMsg([toolPart("wait", { sessionID: "ses_child" }, false, structured)])]
    expect(toolCallsSinceLastUser(context)[0]?.structured).toEqual(structured)
  })

  test("reads the side effect of the tool a deferred tool_call invokes, not of the dispatcher", () => {
    const context = [
      userMsg("go"),
      assistantMsg([toolPart("tool_call", { name: "computer", input: { action: "key", keys: "Tab" } }, false)]),
    ]
    expect(toolCallsSinceLastUser(context)[0]?.sideEffect).toBeUndefined()
    const sideEffects = { tool_call: "external-unknown", computer: "non-idempotent" } as const
    expect(toolCallsSinceLastUser(context, sideEffects)[0]?.sideEffect).toBe("non-idempotent")
  })

  test("a world action that keeps failing is still a failure streak", () => {
    const click = () => assistantMsg([toolPart("tool_call", { name: "computer", input: { action: "click" } }, true)])
    const context = [userMsg("go"), click(), click(), click()]
    const calls = toolCallsSinceLastUser(context, { tool_call: "external-unknown", computer: "non-idempotent" })
    expect(detectDoomLoop(calls)).toBeUndefined()
    expect(detectFailureStreak(calls)?.name).toBe("tool_call")
  })
})

describe("last assistant text", () => {
  test("lastAssistantText reads the newest assistant's visible text only", () => {
    const context = [
      userMsg("go"),
      assistantMsg([textPart("old reply")]),
      userMsg("more"),
      assistantMsg([reasoningPart("hidden thinking"), textPart("final "), textPart("answer")]),
    ]
    expect(lastAssistantText(context)).toBe("final \nanswer")
    expect(lastAssistantText([userMsg("nothing yet")])).toBe("")
  })
})

describe("isEmptyAssistantTurn", () => {
  test("no text and no tool call is empty (reasoning does not count)", () => {
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([reasoningPart("thinking about tools…")])])).toBe(true)
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([])])).toBe(true)
  })

  test("a turn that only acted through viscerals (an emotion, a reaction, a touch) is not empty", () => {
    for (const id of ["visceral-0", "visceral-thought-1"])
      expect(
        isEmptyAssistantTurn([userMsg("hug"), assistantMsg([{ type: "reasoning", id, text: "~touch 0.4 hug~ Success." }])]),
      ).toBe(false)
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([{ type: "reasoning", id: "reasoning-0", text: "hmm" }])])).toBe(true)
  })

  test("whitespace-only text is still empty", () => {
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([textPart("  \n ")])])).toBe(true)
  })

  test("real text is not empty", () => {
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([textPart("done.")])])).toBe(false)
  })

  test("a tool call is not empty", () => {
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([toolPart("read", { path: "a" }, false)])])).toBe(false)
  })

  test("a turn that recorded an error is NOT empty (1D's territory, not a stall)", () => {
    expect(isEmptyAssistantTurn([userMsg("go"), assistantMsg([], { message: "provider failed" })])).toBe(false)
  })

  test("no assistant message at all is not an empty turn", () => {
    expect(isEmptyAssistantTurn([userMsg("go")])).toBe(false)
  })
})
