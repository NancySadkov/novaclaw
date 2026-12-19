import { beforeEach, describe, expect, test } from "bun:test"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { Effect } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { ContinuationProbe } from "@novaclaw/core/session/runner/continuation-probe"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionTable } from "@novaclaw/core/session/sql"
import { visceralOfCall } from "@novaclaw/core/session/notice"
import { eq } from "drizzle-orm"
import { HARNESS_SESSION, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"

const OFFICER = "tools_test"

const reply = (id: string, text: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id }),
  LLMEvent.textDelta({ id, text }),
  LLMEvent.textEnd({ id }),
  LLMEvent.stepFinish({ index: 0, reason: "stop" }),
  LLMEvent.finish({ reason: "stop" }),
]

const working = (visceralTools: boolean, written = "Checking. ~echo `hello there`~ and more") => {
  const harness = makeRunnerHarness({
    utilityTurns: [reply("probe", "nce is Paris.")] as never,
    turns: [reply("t1", written), reply("t2", "It said hello.")] as never,
  })
  return drive(
    harness,
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      const settings = { visceralMode: true, visceralTools, toolClock: false }
      yield* (yield* AgentConfigStore.Service).setLayers(OFFICER, [
        new ConfigAgent.Info({ name: "Ada", kind: "agent", mode: "primary", ...settings }),
      ])
      yield* (yield* AgentV2.Service).transform((editor) =>
        editor.update(AgentV2.ID.make(OFFICER), (info) => {
          info.name = "Ada"
          info.mode = "primary"
          Object.assign(info, { kind: "agent", ...settings })
        }),
      )
      yield* db.update(SessionTable).set({ agent: OFFICER }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
      const session = yield* SessionV2.Service
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "echo hello there" }), resume: false })
      yield* resumeUntil("It said hello.")
      return { harness, context: yield* session.context(HARNESS_SESSION) }
    }),
    `claim — tools as viscerals ${visceralTools}`,
  )
}

describe("tools as viscerals through the real runner", () => {
  beforeEach(() => ContinuationProbe.forget())

  test("~echo~ runs the real tool, stops the reply there, and the output returns as the visceral's outcome", async () => {
    const { harness, context } = await working(true)
    const asked = harness.requests.find((request) => JSON.stringify(request.system).includes("# Tools as viscerals"))!
    expect(asked, "the tools are described as viscerals in the system prompt").toBeDefined()
    expect(JSON.stringify(asked.system)).toContain("~echo <text>~ Echo text")
    expect(asked.tools.map((tool) => tool.name)).not.toContain("echo")
    const tools = context.flatMap((message) => (message.type === "assistant" ? message.content : [])).filter((part) => part.type === "tool")
    expect(tools.map((part) => [part.name, visceralOfCall(part.id), part.type === "tool" ? part.state.status : ""])).toEqual([
      ["echo", "echo", "completed"],
    ])
    const answering = harness.requests.find((request) => {
      const last = request.messages.at(-1)
      return last?.role === "user" && JSON.stringify(last.content).includes("~echo~ Output:")
    })!
    const sent = answering.messages
    const after = JSON.stringify(sent)
    expect(after).not.toContain("and more")
    expect(sent.some((message) => message.role === "tool" && !JSON.stringify(message).includes(`"name":"${SessionNotice.FELT_TOOL}"`))).toBe(false)
    const outcome = sent.findIndex((message) => message.role === "user" && JSON.stringify(message.content).includes("~echo~ Output:"))
    expect(outcome, "the output arrives as its own message, not as the officer's words").toBeGreaterThan(0)
    expect(JSON.stringify(sent[outcome]!.content)).toContain("hello there")
    expect(sent[outcome - 1]!.role).toBe("assistant")
    expect(JSON.stringify(sent[outcome - 1]!.content)).toContain("~echo `hello there`~")
    expect(sent.at(-1)!.role, "the next reply starts a fresh turn after the output").toBe("user")
    const opened = harness.requests.at(-1)!.messages.at(-1)!
    expect(opened.role, "a reply that ends on words alone goes on from an opened visceral").toBe("assistant")
    expect(JSON.stringify(opened.content)).toContain(JSON.stringify(`It said hello.${ReasoningBudget.ACT_PREFILL}`).slice(1, -1))
  })

  test("a bracketed call over several lines reaches the tool with its quote marks", async () => {
    const { context } = await working(true, "Checking.\n\n~echo(\nsay 'hi' and \"bye\"\n)~")
    const tools = context.flatMap((message) => (message.type === "assistant" ? message.content : [])).filter((part) => part.type === "tool")
    expect(tools.map((part) => [part.name, part.type === "tool" ? part.state.status : "", part.type === "tool" ? part.state.input : {}])).toEqual([
      ["echo", "completed", { text: `say 'hi' and "bye"` }],
    ])
  })

  test("a bracketed call left open is answered with why it did not run", async () => {
    const { harness } = await working(true, "Checking.\n\n~echo(\nsay hi")
    const answered = JSON.stringify(harness.requests.map((request) => request.messages))
    expect(answered).toContain("the call was never closed")
  })

  test("a reply that ends on a call missing its closing backtick runs the tool and the turn goes on", async () => {
    const { harness, context } = await working(true, "\n\n~echo `hello there~")
    const tools = context.flatMap((message) => (message.type === "assistant" ? message.content : [])).filter((part) => part.type === "tool")
    expect(tools.map((part) => [part.name, part.type === "tool" ? part.state.status : "", part.type === "tool" ? part.state.input : {}])).toEqual([
      ["echo", "completed", { text: "hello there" }],
    ])
    const shown = context.flatMap((message) => (message.type === "assistant" ? message.content : [])).filter((part) => part.type === "text")
    expect(JSON.stringify(shown)).not.toContain("~echo")
    expect(JSON.stringify(harness.requests.map((request) => request.messages))).toContain("hello there")
  })

  test("a call whose quote never closed before prose is answered with why, not shown as the reply", async () => {
    const { harness, context } = await working(true, "\n\n~echo `hello there~\n\nThat should do it.")
    const shown = context.flatMap((message) => (message.type === "assistant" ? message.content : [])).filter((part) => part.type === "text")
    expect(JSON.stringify(shown)).not.toContain("~echo")
    expect(JSON.stringify(harness.requests.map((request) => request.messages))).toContain("a quote in it was never closed")
  })

  test("off, the tools stay provider-native and ~echo~ is only words", async () => {
    const { harness, context } = await working(false)
    const asked = harness.requests.at(-1)!
    expect(JSON.stringify(asked.system)).not.toContain("# Tools as viscerals")
    expect(asked.tools.map((tool) => tool.name)).toContain("echo")
    expect(context.some((message) => message.type === "assistant" && message.content.some((part) => part.type === "tool"))).toBe(false)
    expect(JSON.stringify(context)).toContain("Nothing ran: echo is a tool, not a visceral")
  })
})
