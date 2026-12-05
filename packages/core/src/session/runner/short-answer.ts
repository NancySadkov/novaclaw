export * as ShortAnswer from "./short-answer"

import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, SystemPart } from "@novaclaw/llm"
import type { LLMRequest } from "@novaclaw/llm"
import { ConfigProviderConnection } from "../../config/provider-connection"
import { ProviderDispatch } from "./provider-dispatch"
import { ProviderStreamLiveness } from "./provider-stream-liveness"
import { PromptEstimate } from "./prompt-estimate"
import { ReasoningBudget } from "./reasoning-budget"
import { SessionScheduler } from "../scheduler"
import type { SessionRunnerModel } from "./model"

export type Liveness = {
  readonly stallTimeoutMs: number
  readonly attemptTimeoutMs: number
  readonly prefillTimeoutMs: number
}

export const shippedLiveness: Liveness = {
  stallTimeoutMs: ConfigProviderConnection.DEFAULT_STALL_TIMEOUT_MS,
  attemptTimeoutMs: ConfigProviderConnection.DEFAULT_ATTEMPT_TIMEOUT_MS,
  prefillTimeoutMs: ConfigProviderConnection.DEFAULT_PREFILL_TIMEOUT_MS,
}

type GenerateInput<E, R> = (
  | {
      readonly model: Parameters<typeof LLM.request>[0]["model"]
      readonly system: string
      readonly text: string
      readonly maxTokens: number
    }
  | {
      readonly request: LLMRequest
    }
) & {
  readonly llm: { readonly stream: (request: ReturnType<typeof LLM.request>) => Stream.Stream<LLMEvent, E, R> }
  readonly reasoningBudget: number
  readonly guard: SessionRunnerModel.DispatchGuard
  readonly liveness?: Liveness
  readonly answerTool?: { readonly name: string; readonly field: string }
}

const toolAnswer = (input: unknown, field: string): string => {
  const value = typeof input === "object" && input !== null ? (input as Record<string, unknown>)[field] : undefined
  return typeof value === "string" ? value : ""
}

export const complete = <E, R>(input: GenerateInput<E, R>) =>
  Effect.gen(function* () {
    const chunks: string[] = []
    const called: string[] = []
    const asked =
      "request" in input
        ? input.request
        : LLM.request({
            model: input.model,
            system: [SystemPart.make(input.system)],
            messages: [Message.user(input.text)],
            tools: [],
            generation: { maxTokens: input.maxTokens },
          })
    const request = input.reasoningBudget <= 0 ? ProviderDispatch.answerQuestion(asked) : asked
    const answerInReasoning = ProviderDispatch.answeringNow(request)
    const guardedStream = (next: ReturnType<typeof LLM.request>) =>
      Stream.unwrap(input.guard(Effect.sync(() => input.llm.stream(next))))
    const stream =
      input.reasoningBudget <= 0
        ? guardedStream(request)
        : ReasoningBudget.stream({
            request,
            stream: guardedStream,
            budget: input.reasoningBudget,
          })
    const bounds = input.liveness ?? shippedLiveness
    let arrived = false
    yield* ProviderStreamLiveness.runForEach(
      stream,
      bounds.stallTimeoutMs,
      () => arrived,
      (event) => {
        arrived = true
        if (LLMEvent.is.textDelta(event) || (answerInReasoning && LLMEvent.is.reasoningDelta(event)))
          chunks.push(event.text)
        else if (input.answerTool !== undefined && LLMEvent.is.toolCall(event) && event.name === input.answerTool.name)
          called.push(toolAnswer(event.input, input.answerTool.field))
        return Effect.void
      },
      bounds.attemptTimeoutMs,
      ProviderStreamLiveness.prefillBoundForPrompt(bounds.prefillTimeoutMs, PromptEstimate.whole(request)),
    )
    return called.find((answer) => answer.trim() !== "") ?? chunks.join("")
  })

export const generate = <E, R>(
  input: GenerateInput<E, R> & {
    readonly scheduler: SessionScheduler.Interface
    readonly seat: SessionScheduler.AdmitInput
    readonly after?: "mid-turn" | "idle"
  },
) =>
  SessionScheduler.onSeat(input.scheduler, input.seat, complete(input), {
    after: input.after ?? "mid-turn",
    onRevoked: Effect.succeed(""),
  })
