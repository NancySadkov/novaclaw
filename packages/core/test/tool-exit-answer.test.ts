import { describe, expect, test } from "bun:test"
import { Effect, Exit, Layer, Schema } from "effect"
import { SessionTodo } from "@novaclaw/core/session/todo"
import { SessionDrive } from "@novaclaw/core/session/runner/drive"
import { ExitTool } from "@novaclaw/core/tool/exit"
import { ExitAnswer } from "@novaclaw/core/tool/exit-answer"
import { Tool } from "@novaclaw/core/tool/tool"
import { Tools } from "@novaclaw/core/tool/tools"

const registered: Record<string, Tool.AnyTool> = {}
const captureTools = Layer.succeed(
  Tools.Service,
  Tools.Service.of({ register: (tools) => Effect.sync(() => void Object.assign(registered, tools)) }),
)
const noTodos = Layer.succeed(SessionTodo.Service, SessionTodo.Service.of({ get: () => Effect.succeed([]) } as never))
const exitTool = () =>
  Effect.runSync(
    Layer.build(ExitTool.layer).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(captureTools, noTodos)),
      Effect.map(() => registered["exit"]!),
    ),
  )
const ctx = { sessionID: "ses", agent: "build", assistantMessageID: "msg", toolCallID: "c1" } as never
const settle = (input: unknown) =>
  Effect.runSyncExit(Tool.settle(exitTool(), { id: "c1", name: "exit", input } as never, ctx) as Effect.Effect<unknown, unknown>)

describe("the exit tool tells the model where its answer goes, before any nudge has to", () => {
  test("🔴 the definition the model reads marks `result` required and says a plain reply is not the answer", () => {
    const definition = Tool.definition("exit", exitTool())
    expect((definition.inputSchema as { required?: readonly string[] }).required).toContain("result")
    expect(definition.description).toContain("Plain text reply does not finish task")
    expect(definition.description).toContain("`result`")
    expect(definition.description).toContain(ExitAnswer.EXAMPLE)
  })

  test("the example in the description and in the nudge is one valid call carrying an answer", () => {
    const input = Schema.decodeUnknownSync(ExitTool.Input)(JSON.parse(ExitAnswer.EXAMPLE.slice(5, -1)))
    expect(input.result.trim().length).toBeGreaterThan(0)
    const nudge = SessionDrive.decide({ type: "interactive" }, SessionDrive.initialState(0), 0)
    if (nudge.kind !== "continue") throw new Error("expected continue")
    expect(nudge.message).toContain(ExitAnswer.RULE)
  })

  test("an exit without an answer is refused; one with an answer is accepted", () => {
    const blank = settle({ result: "   " })
    expect(Exit.isFailure(blank)).toBe(true)
    expect(JSON.stringify(blank)).toContain("the answer is empty")
    expect(JSON.stringify(blank), "the refusal names no call syntax, so it fits native and visceral callers alike").not.toContain("exit(")
    expect(Exit.isFailure(settle({}))).toBe(true)
    expect(Exit.isSuccess(settle({ result: "notes.txt created with hello" }))).toBe(true)
  })
})
