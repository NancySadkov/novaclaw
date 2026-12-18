import { expect, test } from "bun:test"
import type { SessionMessage, SessionMessageAssistant, SessionMessageAssistantTool } from "@novaclaw/sdk/v2"
import { STEER_PROVENANCE_PREFIX } from "@novaclaw/core/session/steer-provenance"
import { FELT_PREFIX, VISCERAL_THOUGHT_PREFIX, VISCERAL_TOOL, visceralCallID } from "@novaclaw/core/session/notice"
import { REASON_STEP, firstStepPartID, groupToolRuns, partSteps, toolRunLead, toolRunSummary, type ToolRun } from "./tool-runs"

const tool = (id: string, name = "read") =>
  ({
    id,
    type: "tool",
    name,
    time: { created: 1 },
    state: { status: "completed", input: {}, structured: {}, content: [], outputPaths: [], result: "ok" },
  }) as SessionMessageAssistantTool
const text = (id: string, text: string) => ({ id, type: "text" as const, text })
const message = (id: string, content: SessionMessageAssistant["content"], extra = {}) =>
  ({
    id,
    type: "assistant",
    agent: "iris",
    model: { providerID: "test", id: "test" },
    time: { created: 1, completed: 2 },
    content,
    ...extra,
  }) as SessionMessageAssistant
const run = (row: ReturnType<typeof groupToolRuns>[number] | undefined): ToolRun => {
  if (row?.kind !== "tools") throw new Error("Missing tool run")
  return row
}

test("counts each tool in first-use order across adjacent assistant steps", () => {
  const first = message("a1", [tool("r1"), tool("r2"), tool("w1", "write")])
  const second = message("a2", [tool("r3"), tool("w2", "write"), tool("r4"), tool("r5"), tool("w3", "write")])
  const rows = groupToolRuns([first, second])
  expect(rows).toHaveLength(1)
  const toolRun = run(rows[0])
  expect(toolRunSummary(toolRun.steps)).toBe("Read 5x, Write 3x")
  expect(toolRun.fragments.map((fragment) => fragment.message)).toEqual([first, second])
  expect(toolRun.key).toBe("g:a1:r1")
})

test("prose, user messages and notices interrupt tool runs", () => {
  const prompt = { id: "u1", type: "user", text: "Change direction", time: { created: 3 } } as SessionMessage
  const notice = { id: "n1", type: "synthetic", text: "Context recovered", time: { created: 5 } } as SessionMessage
  const rows = groupToolRuns([
    message("a1", [tool("r1"), tool("r2"), text("p1", "I found it."), tool("w1", "write")]),
    prompt,
    message("a2", [tool("w2", "write"), tool("r3")]),
    notice,
    message("a3", [tool("r4")]),
  ])
  expect(rows.map((row) => row.kind)).toEqual(["tools", "tools", "message", "tools", "message", "tools"])
  expect(rows.flatMap((row) => (row.kind === "tools" ? [row.tools.length] : []))).toEqual([2, 1, 2, 1])
})

test("a statement leads the tool calls it introduces, in one row instead of two", () => {
  const source = message("a1", [
    text("p1", "Both verified. Let me record this round."),
    tool("w1", "write"),
    tool("b1", "bash"),
  ])
  const rows = groupToolRuns([source])
  expect(rows.map((row) => row.kind)).toEqual(["tools"])
  const toolRun = run(rows[0])
  expect(toolRunSummary(toolRun.steps)).toBe("Write, Bash")
  expect(toolRunLead(toolRun)).toBe("Both verified. Let me record this round.")
  expect(toolRun.fragments[0]!.lead).toBe(true)
  expect(toolRun.fragments[0]!.content).toEqual([text("p1", "Both verified. Let me record this round.")])
})

test("🔴 a run's lead shows only what its voice has delivered", () => {
  const rows = groupToolRuns([message("a1", [text("p1", "Checking. Then writing."), tool("w1", "write")])])
  const seen: [string, number][] = []
  const lead = toolRunLead(run(rows[0]), (messageID, part, written) => {
    seen.push([messageID, part])
    return written.slice(0, 9)
  })
  expect(lead).toBe("Checking.")
  expect(seen).toEqual([["a1", 0]])
  expect(toolRunLead(run(rows[0]), () => "")).toBeUndefined()
})

test("tool calls with nothing said ahead of them carry no lead", () => {
  expect(toolRunLead(run(groupToolRuns([message("a1", [tool("r1"), tool("r2")])])[0]))).toBeUndefined()
})

test("narration between tool calls closes one run and leads the next", () => {
  const rows = groupToolRuns([message("a1", [tool("r1"), text("p1", "Now write it."), tool("w1", "write")])])
  expect(rows.map((row) => row.kind)).toEqual(["tools", "tools"])
  expect(toolRunLead(run(rows[0]))).toBeUndefined()
  expect(toolRunLead(run(rows[1]))).toBe("Now write it.")
})

test("the lead flattens markdown structure to a single line", () => {
  const source = message("a1", [
    text("p1", "Found it:\n\n- the `wait` timeout is in **milliseconds**\n- then run the suite"),
    tool("b1", "bash"),
  ])
  expect(toolRunLead(run(groupToolRuns([source])[0]))).toBe(
    "Found it: the wait timeout is in milliseconds then run the suite",
  )
})

test("a statement with no tool after it stays its own row", () => {
  const prompt = { id: "u1", type: "user", text: "Go", time: { created: 3 } } as SessionMessage
  const rows = groupToolRuns([
    message("a1", [text("p1", "Starting now.")]),
    prompt,
    message("a2", [tool("r1")]),
  ])
  expect(rows.map((row) => row.kind)).toEqual(["assistant", "message", "tools"])
  expect(toolRunLead(run(rows[2]))).toBeUndefined()
})

test("reasoning is a step of the run, in its place, and empty streaming text breaks nothing", () => {
  const reasoning = { id: "thinking", type: "reasoning" as const, text: "Inspect another file" }
  const source = message("a1", [tool("r1"), text("empty", " \n"), reasoning, tool("r2")])
  const rows = groupToolRuns([source])
  expect(rows).toHaveLength(1)
  const toolRun = run(rows[0])
  expect(toolRun.tools.map((tool) => tool.id)).toEqual(["r1", "r2"])
  expect(toolRun.fragments[0]!.content.map((part) => part.id)).toEqual(["r1", "thinking", "r2"])
  expect(toolRun.steps).toEqual(["read", REASON_STEP, "read"])
  expect(toolRunSummary(toolRun.steps)).toBe("Read 2x, Reason")
})

test("🔴 nudges and feelings between steps join the run instead of splitting it", () => {
  const nudge = { id: "u2", type: "user", text: `${STEER_PROVENANCE_PREFIX}Keep going.`, time: { created: 3 } } as SessionMessage
  const felt = { id: `${FELT_PREFIX}1`, type: "synthetic", text: "warmth", time: { created: 4 } } as SessionMessage
  const thinking = { id: "t1", type: "reasoning" as const, text: "Run the tests" }
  const rows = groupToolRuns([
    message("a1", [{ id: "t0", type: "reasoning" as const, text: "Look first" }, tool("b1", "bash")]),
    nudge,
    felt,
    message("a2", [thinking, tool("b2", "bash")]),
  ])
  expect(rows.map((row) => row.kind)).toEqual(["tools"])
  const toolRun = run(rows[0])
  expect(toolRun.entries.map((entry) => entry.kind)).toEqual(["fragment", "message", "message", "fragment"])
  expect(toolRunSummary(toolRun.steps)).toBe("Reason 2x, Bash 2x, Nudge, Feel")
  expect(firstStepPartID([text("x", "hi"), thinking, tool("b3", "bash")])).toBe("t1")
  expect(firstStepPartID([text("x", "only words")])).toBeUndefined()
})

test("🔴 a compaction is a step of the run, counted in Used like a tool, and the clock felt after it joins too", () => {
  const compacted = (id: string) =>
    ({
      id,
      type: "compaction",
      reason: "auto",
      summary: "work so far",
      recent: "",
      time: { created: 3, completed: 4 },
    }) as SessionMessage
  const compacting = { id: "c3", type: "compaction-status", reason: "auto", status: "running", generatedChars: 9, time: { created: 7 } } as SessionMessage
  const felt = { id: `${FELT_PREFIX}9`, type: "synthetic", text: "It is 14:05:09.", time: { created: 5 } } as SessionMessage
  const rows = groupToolRuns([
    message("a1", [tool("b1", "bash")]),
    compacted("c1"),
    felt,
    message("a2", [tool("b2", "bash")]),
    compacted("c2"),
    compacting,
  ])
  expect(rows.map((row) => row.kind)).toEqual(["tools"])
  expect(toolRunSummary(run(rows[0]).steps)).toBe("Bash 2x, Compaction 3x, Feel")
})

test("viscerals are named in Used, never lumped as Visceral", () => {
  const touch = { id: `${VISCERAL_THOUGHT_PREFIX}1`, type: "reasoning" as const, text: "~touch hug 3~ Success." }
  const handed = {
    ...tool("visceral_m1k2", VISCERAL_TOOL),
    state: { status: "completed", input: { written: "~message telegram Jason `hi`~" }, result: "ok" },
  } as unknown as SessionMessageAssistantTool
  const steps = run(
    groupToolRuns([
      message("a1", [touch, tool(visceralCallID("shell", "a"), "bash"), tool(visceralCallID("shell", "b"), "bash"), handed]),
    ])[0],
  ).steps
  expect(toolRunSummary(steps)).toBe("Touch, Shell 2x, Message")
  expect(partSteps(touch)).toEqual(["touch"])
})

test("faults remain outside folds and accepted exit ends a run", () => {
  const broken = message("a1", [tool("r1"), tool("r2")], { finish: "broken" })
  const accepted = message("a2", [tool("exit", "exit")], { acceptedExit: { result: "Done", time: 2 } })
  const rows = groupToolRuns([broken, accepted, message("a3", [tool("r3")])])
  expect(rows.map((row) => row.kind)).toEqual(["tools", "assistant", "tools", "tools"])
  const fault = rows[1]!
  if (fault.kind !== "assistant") throw new Error("Missing visible fault")
  expect(fault.fragment.chrome).toBe(true)
  expect(fault.fragment.message).toBe(broken)
})

test("completed work folds the statement into the run and keeps the final answer out", () => {
  const source = message("a1", [text("before", "Checking"), tool("r1"), tool("w1", "write"), text("answer", "Done")])
  const work = groupToolRuns([source], source.id)
  expect(work.map((row) => row.kind)).toEqual(["tools"])
  const toolRun = run(work[0])
  expect(toolRunLead(toolRun)).toBe("Checking")
  expect(toolRun.fragments.map((fragment) => fragment.chrome)).toEqual([false, false])
  expect(toolRun.fragments[0]!.receipt).toBe(true)
  const whole = groupToolRuns([source])
  expect(whole.map((row) => row.kind)).toEqual(["tools", "assistant"])
  expect(
    whole.flatMap((row) => (row.kind === "assistant" && row.fragment.chrome ? [row.fragment.content[0]!.id] : [])),
  ).toEqual(["answer"])
})

test("single uses omit the count and unknown tools retain their name", () => {
  expect(toolRunSummary(["read", "write", "custom_lookup"])).toBe("Read, Write, Custom lookup")
  expect(toolRunSummary(["bash", "bash", "read"])).toBe("Bash 2x, Read")
  expect(toolRunSummary([REASON_STEP, "bash"], (step) => (step === REASON_STEP ? "Denken" : step))).toBe("Denken, bash")
  expect(groupToolRuns([message("single", [tool("one")])])[0]?.kind).toBe("tools")
})

test("🔴 part ids repeat across messages (reasoning-0 in every reply), so two runs never share a key", () => {
  const think = (text: string) => ({ id: "reasoning-0", type: "reasoning" as const, text })
  const rows = groupToolRuns([
    message("a1", [think("first"), text("t1", "Said one.")]),
    { id: "u1", type: "user", text: "Next", time: { created: 3 } } as SessionMessage,
    message("a2", [think("second"), text("t2", "Said two.")]),
  ])
  const keys = rows.map((row) => row.key)
  expect(new Set(keys).size).toBe(keys.length)
  expect(rows.filter((row) => row.kind === "tools").map((row) => row.key)).toEqual(["g:a1:reasoning-0", "g:a2:reasoning-0"])
})
