import { beforeEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import { Effect } from "effect"
import { LLMEvent } from "@novaclaw/llm"
import { Database } from "@novaclaw/core/database/database"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { ContinuationProbe } from "@novaclaw/core/session/runner/continuation-probe"
import { AgentConfigStore } from "@novaclaw/core/agent-config-store"
import { ConfigAgent } from "@novaclaw/core/config/agent"
import { AgentV2 } from "@novaclaw/core/agent"
import { SessionTable } from "@novaclaw/core/session/sql"
import { eq } from "drizzle-orm"
import { HARNESS_SESSION, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"
import { canonical } from "./lib/outcome"

const OFFICER = "sound_test"

const reply = (id: string, text: string): LLMEvent[] => [
  LLMEvent.stepStart({ index: 0 }),
  LLMEvent.textStart({ id }),
  LLMEvent.textDelta({ id, text }),
  LLMEvent.textEnd({ id }),
  LLMEvent.stepFinish({ index: 0, reason: "stop" }),
  LLMEvent.finish({ reason: "stop" }),
]

const playing = (settings: { readonly visceralSound?: boolean }, written: string, marker: string, later: readonly string[] = []) => {
  const harness = makeRunnerHarness({
    utilityTurns: [reply("probe", "nce is Paris.")] as never,
    turns: [reply("t1", written), ...later.map((text, index) => reply(`t${index + 2}`, text))] as never,
  })
  return drive(
    harness,
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* (yield* AgentConfigStore.Service).setLayers(OFFICER, [
        new ConfigAgent.Info({ name: "Elara", kind: "agent", mode: "primary", visceralMode: true, ...settings }),
      ])
      yield* (yield* AgentV2.Service).transform((editor) =>
        editor.update(AgentV2.ID.make(OFFICER), (info) => {
          info.name = "Elara"
          info.mode = "primary"
          Object.assign(info, { kind: "agent", visceralMode: true, ...settings })
        }),
      )
      yield* db.update(SessionTable).set({ agent: OFFICER }).where(eq(SessionTable.id, HARNESS_SESSION)).run().pipe(Effect.orDie)
      const session = yield* SessionV2.Service
      yield* session.prompt({ sessionID: HARNESS_SESSION, prompt: Prompt.make({ text: "It is 07:30" }), resume: false })
      yield* resumeUntil(marker)
      return { harness, context: yield* session.context(HARNESS_SESSION) }
    }),
    `claim — sound ${marker}`,
  )
}

describe("~sound~ through the real runner", () => {
  beforeEach(() => ContinuationProbe.forget())

  test("the alarm plays: the outcome is written after it, and the file stays on the message", async () => {
    const { harness, context } = await playing({}, "~sound alarm~ Up.", "Up.")
    const assistant = context.find((message) => message.type === "assistant" && (message.sounds?.length ?? 0) > 0)
    expect(assistant, "the sound is kept on its assistant message").toBeDefined()
    const sound = assistant!.type === "assistant" ? assistant!.sounds![0]! : undefined
    expect(sound?.name).toBe("alarm.wav")
    expect(fs.readFileSync(sound!.path).subarray(0, 4).toString("ascii")).toBe("RIFF")
    const parts = context.flatMap((message) => (message.type === "assistant" ? message.content : []))
    expect(canonical(JSON.stringify(parts))).toContain("~sound alarm~ Success.")
    expect(JSON.stringify(harness.requests.at(-1)!.system)).toContain("~sound <file>~")
  })

  test("switched off, ~sound~ is not offered, nothing is kept, and a written one is told it does not exist", async () => {
    const { harness, context } = await playing({ visceralSound: false }, "~sound alarm~ Up.", "Awake.", ["Awake."])
    expect(JSON.stringify(context)).toContain("there is no ~~sound~~")
    expect(context.some((message) => message.type === "assistant" && (message.sounds?.length ?? 0) > 0)).toBe(false)
    expect(JSON.stringify(harness.requests.at(-1)!.system)).not.toContain("~sound <file>~")
  })
})
