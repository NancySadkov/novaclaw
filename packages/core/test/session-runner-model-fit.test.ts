import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { AgentModelFit } from "@novaclaw/core/agent/model-fit"
import { SessionV2 } from "@novaclaw/core/session"
import { Prompt } from "@novaclaw/core/session/prompt"
import { HARNESS_SESSION, completeTurn, drive, makeRunnerHarness, resumeUntil } from "./fixture/runner-harness"


const HARNESS_MODEL_NAME = "harness-model"

const withFloor = (needs: "smart" | "usual" | "fast" | undefined) =>
  Effect.gen(function* () {
    const agents = yield* AgentV2.Service
    yield* agents.transform((draft) => {
      draft.update(AgentV2.NOVA_ID, (item) => {
        item.needsTaxonomy = needs
      })
    })
  })

const transcriptOf = (context: { readonly messages?: readonly unknown[] }): string =>
  JSON.stringify(context.messages ?? context)

describe("SessionRunnerLLM — role/model fit", () => {
  test("a colleague whose model is BENEATH its declared class is told, in its own chat", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("call_1", "Working on it"), completeTurn("call_2", "Noted, carrying on")] })
    harness.controls.modelTaxonomy = "fast"

    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* withFloor("smart")
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Take on the quarterly close" }),
          resume: false,
        })
        yield* resumeUntil("Noted, carrying on")
        return yield* session.context(HARNESS_SESSION)
      }),
      "fit — a colleague beneath its class is told",
    )

    const transcript = transcriptOf(context as never)
    console.log("DEBUG", transcript.slice(-1500))
    expect(transcript).toContain(AgentModelFit.opening(HARNESS_MODEL_NAME))
    expect(transcript.toLowerCase()).toContain("carry on")
  })

  test("a colleague with NO declared class is never told anything", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("call_1", "Working on it")] })
    harness.controls.modelTaxonomy = "fast"

    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* withFloor(undefined)
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Take on the quarterly close" }),
          resume: false,
        })
        yield* resumeUntil("Working on it")
        return yield* session.context(HARNESS_SESSION)
      }),
      "fit — no class declared, no notice",
    )

    expect(transcriptOf(context as never)).not.toContain(AgentModelFit.opening(HARNESS_MODEL_NAME))
  })

  test("an UNRESOLVED model class is not treated as a low one", async () => {
    const harness = makeRunnerHarness({ turns: [completeTurn("call_1", "Working on it")] })
    harness.controls.modelTaxonomy = undefined

    const context = await drive(
      harness,
      Effect.gen(function* () {
        yield* withFloor("smart")
        const session = yield* SessionV2.Service
        yield* session.prompt({
          sessionID: HARNESS_SESSION,
          prompt: Prompt.make({ text: "Take on the quarterly close" }),
          resume: false,
        })
        yield* resumeUntil("Working on it")
        return yield* session.context(HARNESS_SESSION)
      }),
      "fit — unresolved class says nothing",
    )

    expect(transcriptOf(context as never)).not.toContain(AgentModelFit.opening(HARNESS_MODEL_NAME))
  })
})
