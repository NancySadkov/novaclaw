import { expect, test } from "bun:test"
import type { SessionMessage, SessionMessageAssistant, SessionMessageAssistantTool } from "@novaclaw/sdk/v2"
import { groupToolRuns, toolRunLead, toolRunSummary, type ToolRun } from "./tool-runs"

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
  expect(toolRunSummary(toolRun.tools)).toBe("Read 5x, Write 3x")
  expect(toolRun.fragments.map((fragment) => fragment.message)).toEqual([first, second])
  expect(toolRun.key).toBe("g:r1")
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
  expect(toolRunSummary(toolRun.tools)).toBe("Write, Bash")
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

test("nested reasoning and empty streaming text do not break adjacent tool calls", () => {
  const reasoning = { id: "thinking", type: "reasoning" as const, text: "Inspect another file" }
  const source = message("a1", [tool("r1"), text("empty", " \n"), reasoning, tool("r2")])
  const rows = groupToolRuns([source])
  expect(rows).toHaveLength(1)
  const toolRun = run(rows[0])
  expect(toolRun.tools.map((tool) => tool.id)).toEqual(["r1", "r2"])
  expect(toolRun.fragments[0]!.message).toBe(source)
  expect(source.content).toContain(reasoning)
  expect(toolRun.fragments[0]!.content.map((part) => part.id)).toEqual(["r1", "r2"])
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
  expect(toolRunSummary([tool("r1"), tool("w1", "write"), tool("x1", "custom_lookup")])).toBe(
    "Read, Write, Custom lookup",
  )
  expect(toolRunSummary([tool("b1", "bash"), tool("b2", "bash"), tool("r1")])).toBe("Bash 2x, Read")
  expect(groupToolRuns([message("single", [tool("one")])])[0]?.kind).toBe("tools")
})
