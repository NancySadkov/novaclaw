export * as ContinuationProbe from "./continuation-probe"

import { Duration, Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, type LLMClientShape, type LLMRequest } from "@novaclaw/llm"

type ProbedModel = LLMRequest["model"]

export const ASKED = "Repeat this sentence exactly: The capital of France is Paris."
export const HALF_WRITTEN = "The capital of Fra"
const REST = /^nce\b/
const PROBE_TIMEOUT_MS = 45_000
const MAX_REMEMBERED = 200

const remembered = new Map<string, boolean>()

export const keyOf = (model: ProbedModel): string =>
  `${String(model.route.endpoint?.baseURL ?? "")}|${String(model.provider)}|${String(model.id)}`

export const request = (model: ProbedModel): LLMRequest =>
  LLM.request({
    model,
    messages: [Message.user(ASKED), Message.assistant(HALF_WRITTEN)],
    tools: [],
    generation: { maxTokens: 12, temperature: 0 },
    http: { body: { continue_final_message: true, add_generation_prompt: false } },
  })

export const carriesOn = (written: string): boolean => REST.test(written)

export const continues = (input: { readonly llm: LLMClientShape; readonly model: ProbedModel }): Effect.Effect<boolean> => {
  const key = keyOf(input.model)
  const known = remembered.get(key)
  if (known !== undefined) return Effect.succeed(known)
  return input.llm.stream(request(input.model)).pipe(
    Stream.runFold(
      () => ({ spoken: "", thought: "" }),
      (written, event) =>
        LLMEvent.is.textDelta(event)
          ? { ...written, spoken: written.spoken + event.text }
          : LLMEvent.is.reasoningDelta(event)
            ? { ...written, thought: written.thought + event.text }
            : written,
    ),
    Effect.map((written) => {
      const answer = carriesOn(written.spoken) || carriesOn(written.thought)
      if (remembered.size >= MAX_REMEMBERED) remembered.clear()
      remembered.set(key, answer)
      return answer
    }),
    Effect.timeoutOrElse({ duration: Duration.millis(PROBE_TIMEOUT_MS), orElse: () => Effect.succeed(false) }),
    Effect.catchCause(() => Effect.succeed(false)),
  )
}

export const forget = (): void => remembered.clear()
