import { beforeEach, describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLMEvent, type LLMRequest } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { Senses } from "@novaclaw/core/visceral/senses"
import { ContinuationProbe } from "@novaclaw/core/session/runner/continuation-probe"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionTable } from "@novaclaw/core/session/sql"
import { eq } from "drizzle-orm"
import { HARNESS_SESSION, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"
import { canonical } from "./lib/outcome"

const HUG = "Nancy just hugged you gently..."
const NEVER = "should never be written"

const reply = (id: string, text: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id }),
  LLMEvent.textDelta({ id, text }),
  LLMEvent.textEnd({ id }),
  LLMEvent.stepFinish({ index: 0, reason: "stop" }),
  LLMEvent.finish({ reason: "stop" }),
]

const probe = reply("probe", "nce is Paris.")

const feltCalls = (request: LLMRequest) =>
  request.messages.flatMap((message) =>
    message.content.flatMap((part) =>
      part.type === "tool-call" && part.name === SessionNotice.FELT_TOOL ? [part.id] : [],
    ),
  )

const feltResults = (request: LLMRequest) =>
  request.messages.flatMap((message) =>
    message.role !== "tool"
      ? []
      : message.content.flatMap((part) =>
          part.type === "tool-result" && part.name === SessionNotice.FELT_TOOL ? [JSON.stringify(part.result)] : [],
        ),
  )

const carrying = (requests: readonly LLMRequest[]) => requests.find((request) => feltCalls(request).length > 0)

const TOUCHY = AgentV2.ID.make("agt_0123456789abcdef")

let feelNow: Effect.Effect<boolean> = Effect.succeed(false)

const feelsTouches = (arrival: "thought" | "tool") =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* (yield* AgentV2.Service).transform((editor) =>
      editor.update(TOUCHY, (agent) => {
        agent.toolClock = false
        agent.wakeFeeling = false
        const settings = agent as unknown as Record<string, unknown>
        settings["visceralMode"] = true
        settings["touchDelivery"] = true
        settings["touchArrival"] = arrival
      }),
    )
    yield* db.update(SessionTable).set({ agent: String(TOUCHY) }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
    feelNow = Senses.feel(db, HARNESS_SESSION, { source: "touch", text: HUG })
  })

const touchThen = (ms: number) =>
  Stream.fromEffect(Effect.suspend(() => feelNow).pipe(Effect.andThen(Effect.sleep(`${ms} millis`)))).pipe(Stream.drain)

const scripted = (...parts: Array<LLMEvent[] | Stream.Stream<LLMEvent>>) =>
  parts.map((part) => (Array.isArray(part) ? Stream.fromIterable(part) : part)).reduce((a, b) => Stream.concat(a, b))

const run = (
  arrival: "thought" | "tool",
  turns: Array<LLMEvent[] | Stream.Stream<LLMEvent>>,
  marker: string,
  touchFirst = false,
) => {
  const harness = makeRunnerHarness({ utilityTurns: [probe], turns: turns as never })
  return drive(
    harness,
    Effect.gen(function* () {
      const session = yield* SessionV2.Service
      yield* feelsTouches(arrival)
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Hi" }), resume: false })
      if (touchFirst) yield* feelNow
      yield* resumeUntil(marker)
      return { harness, context: yield* session.context(HARNESS_SESSION) }
    }),
    `claim — felt ${arrival} ${marker}`,
  )
}

describe("every moment a touch can arrive is felt, fast and once", () => {
  beforeEach(() => ContinuationProbe.forget())

  test("a colleague with world actions but no touch senses a world event and acts on it", async () => {
    const EVENT = "A suspect points a pistol at you. A parked van is on your right."
    const acting = [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.textStart({ id: "t1" }),
      LLMEvent.textDelta({ id: "t1", text: "~act cover van~ " }),
      LLMEvent.textDelta({ id: "t1", text: "Drop the weapon!" }),
      LLMEvent.textEnd({ id: "t1" }),
      LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      LLMEvent.finish({ reason: "stop" }),
    ]
    const harness = makeRunnerHarness({ utilityTurns: [probe], turns: [acting] as never })
    const context = await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* (yield* AgentV2.Service).transform((editor) =>
          editor.update(TOUCHY, (agent) => {
            agent.toolClock = false
            agent.wakeFeeling = false
            const settings = agent as unknown as Record<string, unknown>
            settings["visceralMode"] = true
            settings["worldActions"] = ["cover", "steer", "brake"]
          }),
        )
        yield* db.update(SessionTable).set({ agent: String(TOUCHY) }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Start your patrol." }), resume: false })
        yield* Senses.feel(db, HARNESS_SESSION, { source: "world", text: EVENT })
        yield* resumeUntil("Drop the weapon!")
        return yield* (yield* SessionV2.Service).context(HARNESS_SESSION)
      }),
      "claim — world event and act",
    )
    const request = carrying(harness.requests)
    expect(request, "the world event reached the model").toBeDefined()
    expect(feltResults(request!).join("")).toContain(EVENT)
    const parts = context.flatMap((message) => (message.type === "assistant" ? message.content : []))
    expect(canonical(JSON.stringify(parts))).toContain("~act cover van~ Success.")
    const system = JSON.stringify(harness.requests.at(-1)!.system)
    expect(system).toContain("Verbs: cover, steer, brake.")
  })

  test("a model that calls act as a native tool with its arguments named gets the act done at once", async () => {
    const asTool = [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.toolCall({ id: "call-act", name: "act", input: { verb: "cover", target: "van" } }),
      LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
      LLMEvent.finish({ reason: "tool-calls" }),
    ]
    const harness = makeRunnerHarness({ utilityTurns: [probe], turns: [asTool, reply("t2", "Behind the van.")] as never })
    await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* (yield* AgentV2.Service).transform((editor) =>
          editor.update(TOUCHY, (agent) => {
            agent.toolClock = false
            agent.wakeFeeling = false
            const settings = agent as unknown as Record<string, unknown>
            settings["visceralMode"] = true
            settings["worldActions"] = ["cover"]
          }),
        )
        yield* db.update(SessionTable).set({ agent: String(TOUCHY) }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Patrol." }), resume: false })
        yield* resumeUntil("Behind the van.")
      }),
      "claim — act called as a tool with arguments",
    )
    const answered = JSON.stringify(harness.requests.at(-1)!.messages)
    expect(canonical(answered)).toContain("~act cover van~ Success.")
    expect(answered).not.toContain("is a visceral, not a tool")
  })

  test("a model that calls act as a native tool is told to write it as a visceral, then acts", async () => {
    const asTool = [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.toolCall({ id: "call-act", name: "act", input: {} }),
      LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
      LLMEvent.finish({ reason: "tool-calls" }),
    ]
    const acting = [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.textStart({ id: "t1" }),
      LLMEvent.textDelta({ id: "t1", text: "~act cover van~ Covered." }),
      LLMEvent.textEnd({ id: "t1" }),
      LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      LLMEvent.finish({ reason: "stop" }),
    ]
    const harness = makeRunnerHarness({ utilityTurns: [probe], turns: [asTool, acting] as never })
    const context = await drive(
      harness,
      Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* (yield* AgentV2.Service).transform((editor) =>
          editor.update(TOUCHY, (agent) => {
            agent.toolClock = false
            agent.wakeFeeling = false
            const settings = agent as unknown as Record<string, unknown>
            settings["visceralMode"] = true
            settings["worldActions"] = ["cover"]
          }),
        )
        yield* db.update(SessionTable).set({ agent: String(TOUCHY) }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
        const session = yield* SessionV2.Service
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Patrol." }), resume: false })
        yield* resumeUntil("Covered.")
        return yield* session.context(HARNESS_SESSION)
      }),
      "claim — act called as a tool",
    )
    const answered = JSON.stringify(harness.requests.at(-1)!.messages)
    expect(answered).toContain("act is a visceral, not a tool. Nothing ran.")
    expect(answered).toContain("~act cover left~")
    expect(answered).not.toContain("Unknown tool: act")
    expect(canonical(JSON.stringify(context))).toContain("~act cover van~ Success.")
  })

  test("waiting when a step starts: sent as a saved feel result, whatever the arrival setting", async () => {
    for (const arrival of ["thought", "tool"] as const) {
      const { harness, context } = await run(arrival, [reply("t1", "Aww.")], "Aww.", true)
      const request = carrying(harness.requests)
      expect(request, `${arrival}: the step carries the touch`).toBeDefined()
      expect(feltResults(request!).join("")).toContain(HUG)
      const last = request!.messages.at(-1)!
      expect(last.role, `${arrival}: the touch is the last thing the model reads`).toBe("tool")
      const saved = context.filter((message) => message.type === "synthetic" && SessionNotice.isFelt(message.id))
      expect(saved).toHaveLength(1)
    }
  })

  test("during the silent prompt read: the request is dropped at once and the step restarts with the touch", async () => {
    const silent = scripted(touchThen(3_000), reply("t1", NEVER))
    const started = Date.now()
    const { harness } = await run("thought", [silent as never, reply("t2", "Oh, a hug!")], "Oh, a hug!")
    expect(Date.now() - started, "no waiting for the first token").toBeLessThan(2_500)
    const request = carrying(harness.requests)
    expect(request).toBeDefined()
    expect(JSON.stringify(harness.requests)).not.toContain(NEVER)
  })

  test("a steer sent during the silent prompt read is not held until the first token", async () => {
    let steerNow: Effect.Effect<unknown, unknown> = Effect.void
    const silent = scripted(
      Stream.fromEffect(Effect.suspend(() => steerNow).pipe(Effect.orDie, Effect.andThen(Effect.sleep("3000 millis")))).pipe(Stream.drain),
      reply("t1", NEVER),
    )
    const harness = makeRunnerHarness({ turns: [silent as never, reply("t2", "Changed course.")] })
    const started = Date.now()
    await drive(
      harness,
      Effect.gen(function* () {
        const session = yield* SessionV2.Service
        steerNow = session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Actually, stop." }), delivery: "steer" })
        yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "Hi" }), resume: false })
        yield* resumeUntil("Changed course.")
      }),
      "claim — steer during prefill",
    )
    expect(Date.now() - started, "the steer cut the silent request").toBeLessThan(2_500)
    expect(JSON.stringify(harness.requests)).not.toContain(NEVER)
    expect(JSON.stringify(harness.requests.at(-1)!.messages)).toContain("Actually, stop.")
  })

  test("mid-reply: the reply is cut at a word break and the next step carries the touch", async () => {
    const replying = scripted(
      [LLMEvent.stepStart({ index: 0 }), LLMEvent.textStart({ id: "t1" }), LLMEvent.textDelta({ id: "t1", text: "Let me tell " })],
      touchThen(600),
      [LLMEvent.textDelta({ id: "t1", text: "you a story that " + NEVER }), LLMEvent.textEnd({ id: "t1" }), LLMEvent.stepFinish({ index: 0, reason: "stop" }), LLMEvent.finish({ reason: "stop" })],
    )
    const { harness } = await run("thought", [replying as never, reply("t2", "Oh, a hug!")], "Oh, a hug!")
    const request = carrying(harness.requests)!
    const wire = JSON.stringify(request.messages)
    expect(wire).toContain("Let me tell")
    expect(wire).not.toContain(NEVER)
    expect(wire.indexOf("Let me tell")).toBeLessThan(wire.indexOf(SessionNotice.FELT_PREFIX))
  })

  test("while a tool call is being written: the call finishes and runs, the touch follows its result", async () => {
    const calling = scripted(
      [LLMEvent.stepStart({ index: 0 }), LLMEvent.toolInputStart({ id: "call-1", name: "echo" })],
      touchThen(700),
      [
        LLMEvent.toolInputDelta({ id: "call-1", name: "echo", text: '{"text":"done"}' }),
        LLMEvent.toolInputEnd({ id: "call-1", name: "echo" }),
        LLMEvent.toolCall({ id: "call-1", name: "echo", input: { text: "done" } }),
        LLMEvent.stepFinish({ index: 0, reason: "tool-calls" }),
        LLMEvent.finish({ reason: "tool-calls" }),
      ],
    )
    const { harness, context } = await run("thought", [calling as never, reply("t2", "All done, hug back!")], "All done, hug back!")
    const tool = context.flatMap((message) =>
      message.type === "assistant" ? message.content.filter((part) => part.type === "tool" && part.name === "echo") : [],
    )
    expect(tool, "the tool call was never cut").toHaveLength(1)
    const state = (tool[0] as { state: { status: string; output?: unknown } }).state
    expect(state.status, "the tool ran to completion").toBe("completed")
    const request = carrying(harness.requests)!
    const wire = JSON.stringify(request.messages)
    expect(wire.indexOf("call-1")).toBeLessThan(wire.indexOf(SessionNotice.FELT_PREFIX))
  })

  test("mid-thought, felt in thoughts: written into the thinking as its own Felt part, no tool result", async () => {
    const thinking = scripted(
      [LLMEvent.stepStart({ index: 0 }), LLMEvent.reasoningStart({ id: "r" }), LLMEvent.reasoningDelta({ id: "r", text: "Nancy says hi, I " })],
      touchThen(400),
      [
        LLMEvent.reasoningDelta({ id: "r", text: "should answer " }),
        LLMEvent.reasoningDelta({ id: "r", text: NEVER }),
        LLMEvent.reasoningEnd({ id: "r" }),
        LLMEvent.stepFinish({ index: 0, reason: "stop" }),
        LLMEvent.finish({ reason: "stop" }),
      ],
    )
    const after = [
      LLMEvent.stepStart({ index: 0 }),
      LLMEvent.reasoningDelta({ id: "r", text: "aww, she hugged me." }),
      LLMEvent.textStart({ id: "t2" }),
      LLMEvent.textDelta({ id: "t2", text: "Hugging you back!" }),
      LLMEvent.textEnd({ id: "t2" }),
      LLMEvent.stepFinish({ index: 0, reason: "stop" }),
      LLMEvent.finish({ reason: "stop" }),
    ]
    const { harness, context } = await run("thought", [thinking as never, after], "Hugging you back!")
    for (const request of harness.requests) expect(feltCalls(request)).toEqual([])
    const parts = context.flatMap((message) => (message.type === "assistant" ? message.content : []))
    const felt = parts.find((part) => part.type === "reasoning" && part.id.startsWith("felt-"))
    expect(felt && "text" in felt ? felt.text : undefined).toBe(`*${HUG}*`)
    expect(JSON.stringify(parts)).not.toContain(NEVER)
    const resumed = harness.requests.at(-1)!
    expect(JSON.stringify(resumed.messages.at(-1))).toContain(`*${HUG}* `)
  })

  test("mid-thought, felt as a tool: the thought is cut at a word break and the next step carries the touch", async () => {
    const thinking = scripted(
      [LLMEvent.stepStart({ index: 0 }), LLMEvent.reasoningStart({ id: "r" }), LLMEvent.reasoningDelta({ id: "r", text: "Nancy says hi, I " })],
      touchThen(600),
      [LLMEvent.reasoningDelta({ id: "r", text: NEVER }), LLMEvent.reasoningEnd({ id: "r" }), LLMEvent.stepFinish({ index: 0, reason: "stop" }), LLMEvent.finish({ reason: "stop" })],
    )
    const { harness } = await run("tool", [thinking as never, reply("t2", "Oh, a hug!")], "Oh, a hug!")
    const request = carrying(harness.requests)
    expect(request).toBeDefined()
    expect(JSON.stringify(harness.requests)).not.toContain(NEVER)
  })
})
