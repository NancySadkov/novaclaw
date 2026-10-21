import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { CompactionPrune } from "@novaclaw/core/session/compaction-prune"
import { SessionCompaction } from "@novaclaw/core/session/compaction"
import { applySteerProvenance } from "@novaclaw/core/session/steer-provenance"
import type { ConfigCompaction } from "@novaclaw/core/config/compaction"
import type { EventV2 } from "@novaclaw/core/event"
import type { SessionMessage } from "@novaclaw/core/session/message"
import type { SessionSchema } from "@novaclaw/core/session/schema"
import { LLM, LLMEvent, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { DateTime, Effect, Stream } from "effect"


const AT = DateTime.makeUnsafe(1_700_000_000_000)

const chars = (tokens: number) => "o".repeat(tokens * 4)

let nextID = 0
const id = (prefix: string) => `${prefix}_${(nextID++).toString().padStart(4, "0")}`

const tool = (input: {
  readonly tokens: number
  readonly name?: string
  readonly pruned?: boolean
  readonly status?: "completed" | "running"
}): SessionMessage.AssistantTool =>
  ({
    type: "tool",
    id: id("call"),
    name: input.name ?? "read",
    provider: { executed: false },
    state: {
      status: input.status ?? "completed",
      input: { filePath: "/repo/src/thing.ts" },
      content: [{ type: "text", text: chars(input.tokens) }],
      structured: {},
    },
    time: { created: AT, completed: AT, ...(input.pruned === true ? { pruned: AT } : {}) },
  }) as unknown as SessionMessage.AssistantTool

const assistant = (text: string, tools: SessionMessage.AssistantTool[] = []): SessionMessage.Assistant =>
  ({
    type: "assistant",
    id: id("msg"),
    agent: "build",
    model: { providerID: "dgx-spark", id: "qwen3.6-35b" },
    content: [{ type: "text", id: id("txt"), text }, ...tools],
    time: { created: AT, completed: AT },
  }) as unknown as SessionMessage.Assistant

const user = (text: string): SessionMessage.Message =>
  ({ type: "user", id: id("msg"), text, time: { created: AT } }) as unknown as SessionMessage.Message

const steer = (text: string) => user(applySteerProvenance(text))

const compaction = (): SessionMessage.Message =>
  ({
    type: "compaction",
    id: id("msg"),
    reason: "auto",
    summary: "## Goal\n- earlier work",
    recent: "earlier tail",
    time: { created: AT },
  }) as unknown as SessionMessage.Message

const toolsOf = (message: SessionMessage.Message): SessionMessage.AssistantTool[] =>
  message.type === "assistant"
    ? message.content.filter((part): part is SessionMessage.AssistantTool => part.type === "tool")
    : []

const targeted = (plan: CompactionPrune.Plan) => plan.targets.map((target) => target.callID)

const transcript = (input: { readonly old: SessionMessage.AssistantTool[]; readonly recentTokens?: number }) => {
  const older = assistant("earlier work", input.old)
  const recent = assistant("recent work", [tool({ tokens: input.recentTokens ?? 1 })])
  return {
    older,
    recent,
    messages: [user("start the task"), older, user("keep going"), recent, user("now do this")],
  }
}

const sixReads = () => [
  tool({ tokens: 12_000 }),
  tool({ tokens: 12_000 }),
  tool({ tokens: 12_000 }),
  tool({ tokens: 12_000 }),
  tool({ tokens: 12_000 }),
  tool({ tokens: 12_000 }),
]

describe("the thresholds are the real numbers the spec names", () => {
  test("40k protected, 2 turns protected, 20k minimum reclaim, nothing exempt", async () => {
    expect(CompactionPrune.PROTECT_TOOL_OUTPUT_TOKENS).toBe(40_000)
    expect(CompactionPrune.PROTECT_RECENT_TURNS).toBe(2)
    expect(CompactionPrune.MIN_RECLAIM_TOKENS).toBe(20_000)
    expect(CompactionPrune.EXEMPT_TOOLS).toEqual([])
  })

  test("outputTokens estimates what lowering actually sends, not the row", async () => {
    const local = tool({ tokens: 12_000 })
    expect(CompactionPrune.outputTokens(local)).toBeGreaterThan(11_900)
    expect(CompactionPrune.outputTokens(local)).toBeLessThan(12_100)
    expect(CompactionPrune.outputTokens(tool({ tokens: 12_000, status: "running" }))).toBe(0)
  })
})

describe("prune protects the newest 40k tokens of tool output", () => {
  test("the newest results inside the ceiling survive; the older ones are targeted", async () => {
    const old = sixReads()
    const plan = CompactionPrune.plan(transcript({ old }).messages)
    expect(targeted(plan)).toEqual([old[2]!.id, old[1]!.id, old[0]!.id])
    expect(plan.reclaim).toBeGreaterThan(35_000)
    expect(plan.scanned).toBeGreaterThan(70_000)
    expect(plan.commit).toBe(true)
    for (const survivor of [old[5]!, old[4]!, old[3]!]) expect(targeted(plan)).not.toContain(survivor.id)
  })

  test("tool output entirely under the ceiling is never touched, however many calls", async () => {
    const old = [tool({ tokens: 9_000 }), tool({ tokens: 9_000 }), tool({ tokens: 9_000 }), tool({ tokens: 9_000 })]
    const plan = CompactionPrune.plan(transcript({ old }).messages)
    expect(plan.targets).toEqual([])
    expect(plan.reclaim).toBe(0)
    expect(plan.commit).toBe(false)
  })
})

describe("prune protects the last 2 turns", () => {
  test("a huge result inside the newest two turns is never targeted, nor counted", async () => {
    const { messages, recent } = transcript({ old: [tool({ tokens: 5_000 })], recentTokens: 200_000 })
    const plan = CompactionPrune.plan(messages)
    expect(targeted(plan)).not.toContain(toolsOf(recent)[0]!.id)
    expect(plan.commit).toBe(false)
    expect(plan.scanned).toBeLessThan(6_000)
  })

  test("a harness steer is not a turn — it cannot shrink the protected window", async () => {
    const old = sixReads()
    const { older, recent } = transcript({ old })
    const messages = [
      user("start the task"),
      older,
      user("keep going"),
      recent,
      steer("You have called `bash` with identical arguments 3 times in a row."),
      steer("Stop deliberating and act."),
      user("now do this"),
    ]
    const plan = CompactionPrune.plan(messages)
    expect(targeted(plan)).not.toContain(toolsOf(recent)[0]!.id)
    expect(targeted(plan)).toEqual([old[2]!.id, old[1]!.id, old[0]!.id])
  })
})

describe("prune erases older tool results, and only the output", () => {
  const setup = () => {
    const old = sixReads()
    const messages = transcript({ old }).messages
    const plan = CompactionPrune.plan(messages)
    return { old, messages, plan, erased: CompactionPrune.erase(messages, plan, AT) }
  }

  test("the targeted result becomes the notice, stamped with time.pruned", async () => {
    const { old, erased } = setup()
    const part = toolsOf(erased[1]!).find((item) => item.id === old[0]!.id)!
    expect(part.state.status).toBe("completed")
    expect(part.state.status === "completed" && part.state.content).toEqual([
      { type: "text", text: CompactionPrune.ERASED_NOTICE },
    ])
    expect(part.state.status === "completed" && part.state.structured).toEqual({})
    expect(part.state.status === "completed" && part.state.result).toBeUndefined()
    expect(part.time.pruned).toEqual(AT)
    expect(part.name).toBe("read")
    expect(part.state.status === "completed" && part.state.input).toEqual({ filePath: "/repo/src/thing.ts" })
  })

  test("untargeted parts and unrelated messages come back by identity", async () => {
    const { old, messages, erased } = setup()
    for (const survivor of [old[5]!, old[4]!, old[3]!])
      expect(toolsOf(erased[1]!).find((part) => part.id === survivor.id)).toBe(survivor)
    for (const index of [0, 2, 3, 4]) expect(erased[index]).toBe(messages[index])
  })

  test("the reclaim is real: the erased transcript estimates far smaller", async () => {
    const { erased, plan } = setup()
    const before = CompactionPrune.plan(transcript({ old: sixReads() }).messages)
    expect(plan.reclaim).toBe(before.reclaim)
    const size = (messages: readonly SessionMessage.Message[]) => JSON.stringify(messages).length
    expect(size(erased)).toBeLessThan(size(setup().messages) - plan.reclaim * 3)
  })

  test("a second prune finds nothing — the walk stops at the first already-pruned result", async () => {
    const { erased } = setup()
    const again = CompactionPrune.plan(erased)
    expect(again.targets).toEqual([])
    expect(again.commit).toBe(false)
    expect(CompactionPrune.erase(erased, again, AT)).toBe(erased)
  })

  test("the walk stops at a compaction message — pre-checkpoint history is not re-pruned", async () => {
    const old = sixReads()
    const older = assistant("earlier work", old)
    const messages = [
      user("start the task"),
      older,
      compaction(),
      user("keep going"),
      assistant("recent work", [tool({ tokens: 1 })]),
      user("now do this"),
    ]
    const plan = CompactionPrune.plan(messages)
    expect(plan.targets).toEqual([])
    expect(plan.scanned).toBe(0)
  })
})

describe("prune commits only if the reclaim clears 20k", () => {
  test("under the floor: no commit, and history is the SAME array", async () => {
    const old = [tool({ tokens: 12_000 }), tool({ tokens: 12_000 }), tool({ tokens: 12_000 }), tool({ tokens: 12_000 })]
    const messages = transcript({ old }).messages
    const plan = CompactionPrune.plan(messages)
    expect(plan.targets).toHaveLength(1)
    expect(plan.reclaim).toBeGreaterThan(11_000)
    expect(plan.reclaim).toBeLessThan(CompactionPrune.MIN_RECLAIM_TOKENS)
    expect(plan.commit).toBe(false)
    expect(CompactionPrune.erase(messages, plan, AT)).toBe(messages)
  })

  test("just over the floor: it commits", async () => {
    const old = [
      tool({ tokens: 12_000 }),
      tool({ tokens: 11_000 }),
      tool({ tokens: 12_000 }),
      tool({ tokens: 12_000 }),
      tool({ tokens: 12_000 }),
    ]
    const messages = transcript({ old }).messages
    const plan = CompactionPrune.plan(messages)
    expect(plan.reclaim).toBeGreaterThan(CompactionPrune.MIN_RECLAIM_TOKENS)
    expect(plan.commit).toBe(true)
    expect(CompactionPrune.erase(messages, plan, AT)).not.toBe(messages)
  })

  test("an empty or tool-free transcript is a no-op, not a crash", async () => {
    for (const messages of [[], [user("hi")], [user("hi"), assistant("hello"), user("again")]]) {
      const plan = CompactionPrune.plan(messages)
      expect(plan).toEqual({ commit: false, targets: [], reclaim: 0, scanned: 0 })
      expect(CompactionPrune.erase(messages, plan, AT)).toBe(messages)
    }
  })
})

describe("the prune flag is honoured, and absent means inert", () => {
  const officer = (compaction: Record<string, unknown>) => compaction as ConfigCompaction.Info

  test("absent: prune is off, so an unconfigured instance behaves exactly as before", async () => {
    expect(SessionCompaction.settings().prune).toBe(false)
    expect(SessionCompaction.settings(officer({ auto: true })).prune).toBe(false)
  })

  test("explicit false is off; explicit true is on", async () => {
    expect(SessionCompaction.settings(officer({ prune: false })).prune).toBe(false)
    expect(SessionCompaction.settings(officer({ prune: true })).prune).toBe(true)
  })

  test("an officer's settings resolve together", async () => {
    const folded = SessionCompaction.settings(officer({ prune: false, buffer: 1_000, auto: false }))
    expect(folded).toEqual({
      auto: false,
      buffer: 1_000,
      tokens: 8_000,
      prune: false,
      summarize: true,
      threshold: 100,
    })
  })

  test("summarize defaults TRUE and only an explicit false turns it off", async () => {
    expect(SessionCompaction.settings().summarize).toBe(true)
    expect(SessionCompaction.settings(officer({ prune: true })).summarize).toBe(true)
    expect(SessionCompaction.settings(officer({ summarize: false })).summarize).toBe(false)
    expect(SessionCompaction.settings(officer({ summarize: true })).summarize).toBe(true)
  })

  test("the other keys still fold — the reduce was not broken by adding prune", async () => {
    expect(SessionCompaction.settings()).toEqual({
      auto: true,
      buffer: 20_000,
      tokens: 8_000,
      prune: false,
      summarize: true,
      threshold: 100,
    })
    expect(SessionCompaction.settings(officer({ keep: { tokens: 2_000 } })).tokens).toBe(2_000)
  })
})

describe("the cheap tier runs inside compactAfterOverflow, ahead of the summarizer", () => {
  const model = Model.make({
    id: "qwen3.6-35b",
    provider: "dgx-spark",
    route: OpenAIChat.route.with({ limits: { context: 200_000, output: 4_096 } }),
  })

  const drive = async (input: { readonly prune: boolean; readonly messages: readonly SessionMessage.Message[] }) => {
    const published: { readonly type: string; readonly data: Record<string, unknown> }[] = []
    const requests: LLMRequest[] = []
    const compactor = SessionCompaction.make({
      events: {
        publish: (definition: { type: string }, data: Record<string, unknown>) =>
          Effect.sync(() => {
            published.push({ type: definition.type, data })
          }),
      } as unknown as EventV2.Interface,
      llm: {
        stream: (request: LLMRequest) => {
          requests.push(request)
          return Stream.fromIterable([LLMEvent.textDelta({ id: "text-0", text: "## Goal\n- keep going" })])
        },
      } as never,
      override: { keep: { tokens: 100 }, ...(input.prune ? { prune: true } : {}) } as ConfigCompaction.Info,
      prefixHash: () => Effect.succeed("0".repeat(64)),
    })
    const compacted = await Effect.runPromise(
      compactor.compactAfterOverflow(
        {
          sessionID: "ses_prune_test" as unknown as SessionSchema.ID,
          entries: input.messages.map((message, seq) => ({ seq, message })),
          model,
          request: LLM.request({ model, messages: [], tools: [] }),
        },
        "manual",
      ),
    )
    const prompt = requests[0]?.messages
      .flatMap((message) => message.content.map((part) => ("text" in part ? part.text : "")))
      .join("\n")
    return { compacted, published, prompt: prompt ?? "" }
  }

  test("prune reclaims from the folded transcript, and never rewrites the summarizer's request", async () => {
    const messages = transcript({ old: sixReads() }).messages
    const off = await drive({ prune: false, messages })
    const on = await drive({ prune: true, messages })

    expect(off.compacted).toBe(true)
    expect(on.compacted).toBe(true)
    for (const run of [off, on]) {
      expect(run.published.map((event) => event.type)).toEqual([
        "session.next.compaction.started",
        "session.next.compaction.granted",
        "session.next.compaction.delta",
        "session.next.compaction.ended",
      ])
    }
    expect(on.prompt).toBe(off.prompt)
  })

  test("prune never blocks or alters the summarize tier when it does not commit", async () => {
    const messages = transcript({ old: [tool({ tokens: 12_000 }), tool({ tokens: 12_000 })] }).messages
    const off = await drive({ prune: false, messages })
    const on = await drive({ prune: true, messages })
    expect(on.compacted).toBe(true)
    expect(on.prompt).toBe(off.prompt)
    expect(on.prompt).not.toContain(CompactionPrune.ERASED_NOTICE)
  })
})

describe("images are not mistaken for reclaimable bulk", () => {
  const IMAGE_B64 = readFileSync(
    path.join(import.meta.dir, "..", "..", "app", "public", "assets", "skin", "glyphs", "calendar.png"),
  ).toString("base64")

  const imageTool = (): SessionMessage.AssistantTool =>
    ({
      type: "tool",
      id: id("call"),
      name: "read",
      provider: { executed: false },
      state: {
        status: "completed",
        input: { filePath: "/corpus/icon.png" },
        content: [
          { type: "text", text: "Image read successfully" },
          { type: "file", uri: `data:image/png;base64,${IMAGE_B64}`, mime: "image/png", name: "icon.png" },
        ],
        structured: {},
      },
      time: { created: AT, completed: AT },
    }) as unknown as SessionMessage.AssistantTool

  const imageHistory = (count = 10) => [
    user("describe every icon"),
    ...Array.from({ length: count }, () => assistant("read one", [imageTool()])),
    user("carry on"),
    assistant("working"),
    user("and again"),
    assistant("still working"),
  ]

  test("🔴 ten real images do NOT trigger a prune — they are ~660 provider tokens, not over 70,000", async () => {
    const plan = CompactionPrune.plan(imageHistory())
    expect(plan.commit, "the old estimate committed here and erased the pictures").toBe(false)
    expect(plan.targets, "nothing may be selected for erasure").toEqual([])
  })

  test("a non-default route grid changes image-tool pruning by the same exact media delta", async () => {
    const image = imageTool()
    const defaultTokens = CompactionPrune.outputTokens(image)
    const fineGridTokens = CompactionPrune.outputTokens(image, 16)
    expect(fineGridTokens - defaultTokens).toBe(258 - 66)

    const messages = imageHistory(300)
    const defaultPlan = CompactionPrune.plan(messages)
    const fineGridPlan = CompactionPrune.plan(messages, 16)
    expect(defaultPlan.commit).toBe(false)
    expect(defaultPlan.targets).toEqual([])
    expect(fineGridPlan.commit).toBe(true)
    expect(fineGridPlan.targets.length).toBeGreaterThan(0)
  })

  test("but genuinely bulky TEXT output still is", async () => {
    const messages = [
      user("do the work"),
      ...Array.from({ length: 10 }, () => assistant("read one", [tool({ tokens: 12_000 })])),
      user("carry on"),
      assistant("working"),
      user("and again"),
      assistant("still working"),
    ]
    const plan = CompactionPrune.plan(messages)
    expect(plan.commit, "120,000 tokens of text is exactly what this exists to reclaim").toBe(true)
    expect(plan.targets.length).toBeGreaterThan(0)
  })
})
