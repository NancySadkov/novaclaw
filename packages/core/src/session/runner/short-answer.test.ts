import { describe, expect, test } from "bun:test"
import { Cause, Effect, Exit, Fiber, Option, Stream } from "effect"
import { LLM, LLMEvent, LLMError, Message, Model, SystemPart } from "@novaclaw/llm"
import type { LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { make } from "../scheduler"
import { generate } from "./short-answer"
import { ModelUnavailableError } from "./model"
import { ModelV2 } from "../../model"
import { ProviderV2 } from "../../provider"

const model = Model.make({ id: "utility", provider: "test", route: OpenAIChat.route })
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe("ShortAnswer interactive-idle admission", () => {
  test("a switched-off model is refused before a utility stream can start", async () => {
    const scheduler = make()
    let requests = 0
    const blocked = await Effect.runPromise(
      Effect.flip(
        generate({
          model,
          guard: () =>
            Effect.fail(
              new ModelUnavailableError({
                providerID: ProviderV2.ID.make("test"),
                modelID: ModelV2.ID.make("utility"),
              }),
            ),
          llm: {
            stream: () => {
              requests++
              return Stream.empty
            },
          },
          system: "Return one label.",
          text: "A long conversation",
          reasoningBudget: 0,
          maxTokens: 512,
          scheduler,
          seat: { sessionID: "owner", deviceKey: "device", sessionClass: "goal-oriented" },
        }),
      ),
    )

    expect(blocked._tag).toBe("SessionRunnerModel.ModelUnavailableError")
    expect(requests).toBe(0)
  })

  test("the provider stream cannot start while an interactive turn holds the same device", async () => {
    const scheduler = make()
    await run(scheduler.admit({ sessionID: "ui", deviceKey: "device", sessionClass: "interactive-focused" }))
    let requests = 0
    const answer = Effect.runFork(
      generate({
        model,
        guard: (attempt) => attempt,
        llm: {
          stream: () => {
            requests++
            return Stream.fromIterable([
              LLMEvent.textDelta({ id: "answer", text: "Concise label" }),
              LLMEvent.finish({ reason: "stop" }),
            ])
          },
        },
        system: "Return one label.",
        text: "A long conversation",
        reasoningBudget: 128,
        maxTokens: 512,
        scheduler,
        seat: { sessionID: "owner", deviceKey: "device", sessionClass: "goal-oriented" },
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(requests).toBe(0)
    expect((await run(scheduler.snapshot()))[0]!.waiting).toEqual(["owner"])

    await run(scheduler.release({ sessionID: "ui", deviceKey: "device" }))
    expect(await run(Fiber.join(answer))).toBe("Concise label")
    expect(requests).toBe(1)
    expect((await run(scheduler.snapshot()))[0]!.inFlightBatch).toEqual(["owner"])
  })

  test("🔴 zero budget closes thinking in the reply, never switches the server's thinking off", async () => {
    const scheduler = make()
    let sent: LLMRequest | undefined
    const answer = await run(
      generate({
        model,
        guard: (attempt) => attempt,
        llm: {
          stream: (request) => {
            sent = request
            return Stream.fromIterable([
              LLMEvent.reasoningDelta({ id: "answer", text: "Search the project" }),
              LLMEvent.finish({ reason: "stop" }),
            ])
          },
        },
        system: "Return one label.",
        text: "rg -n hello packages",
        reasoningBudget: 0,
        maxTokens: 512,
        scheduler,
        seat: { sessionID: "owner", deviceKey: "device", sessionClass: "goal-oriented" },
      }),
    )

    expect(answer, "with thinking closed in the prompt the server files the answer as reasoning").toBe(
      "Search the project",
    )
    expect(sent?.http?.body?.["chat_template_kwargs"]).toBeUndefined()
    expect(sent?.http?.body).toMatchObject({ continue_final_message: true, add_generation_prompt: false })
    expect(sent?.messages.at(-1)).toMatchObject({ role: "assistant" })
  })

  test("🔴 a caller-owned request goes out BYTE-FOR-BYTE: the officer's prefix is the audit's prefix", async () => {
    const scheduler = make()
    const prefix = LLM.request({
      model,
      system: [SystemPart.make("The officer's own system prompt.")],
      messages: [Message.user("do the work"), Message.assistant("working")],
      tools: [{ name: "bash", description: "Run a shell command.", inputSchema: { type: "object" } } as never],
      generation: { maxTokens: 4096 },
    })
    let seen: ReturnType<typeof LLM.request> | undefined
    const answer = await run(
      generate({
        request: LLM.updateRequest(prefix, { messages: [...prefix.messages, Message.user("Answer YES or NO.")] }),
        guard: (attempt) => attempt,
        llm: {
          stream: (request) => {
            seen = request
            return Stream.fromIterable([
              LLMEvent.textDelta({ id: "answer", text: "YES" }),
              LLMEvent.finish({ reason: "stop" }),
            ])
          },
        },
        reasoningBudget: 128,
        scheduler,
        seat: { sessionID: "owner", deviceKey: "device", sessionClass: "goal-oriented" },
      }),
    )

    expect(answer).toBe("YES")
    const sent = LLM.requestInput(seen!)
    const before = sent.messages ?? []
    expect(sent.system).toEqual(LLM.requestInput(prefix).system)
    expect(sent.tools).toEqual(LLM.requestInput(prefix).tools)
    expect([...before.slice(0, -1)]).toEqual([...(LLM.requestInput(prefix).messages ?? [])])
    expect(before.at(-1)).toEqual(Message.user("Answer YES or NO."))
  })

  test("an endpoint that never begins replying fails a utility call instead of hanging it", async () => {
    const scheduler = make()
    const exit = await run(
      Effect.exit(
        generate({
          model,
          guard: (attempt) => attempt,
          llm: { stream: () => Stream.never },
          system: "Return one label.",
          text: "A long conversation",
          reasoningBudget: 0,
          maxTokens: 512,
          scheduler,
          seat: { sessionID: "owner", deviceKey: "device", sessionClass: "goal-oriented" },
          liveness: { stallTimeoutMs: 3_600_000, attemptTimeoutMs: 0, prefillTimeoutMs: 200 },
        }),
      ),
    )

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    expect(error).toBeInstanceOf(LLMError)
    expect((error as LLMError).reason).toMatchObject({ _tag: "Transport", kind: "Timeout" })
    expect((error as LLMError).reason.message).toContain("had not started replying")
  })

  test("a utility reply that starts and stops is closed as an incomplete reply, not waited out", async () => {
    const scheduler = make()
    const exit = await run(
      Effect.exit(
        generate({
          model,
          guard: (attempt) => attempt,
          llm: {
            stream: () =>
              Stream.concat(
                Stream.fromIterable([LLMEvent.textDelta({ id: "answer", text: "part" })]),
                Stream.never,
              ),
          },
          system: "Return one label.",
          text: "A long conversation",
          reasoningBudget: 0,
          maxTokens: 512,
          scheduler,
          seat: { sessionID: "owner", deviceKey: "device", sessionClass: "goal-oriented" },
          liveness: { stallTimeoutMs: 200, attemptTimeoutMs: 0, prefillTimeoutMs: 3_600_000 },
        }),
      ),
    )

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) return
    const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    expect(error).toBeInstanceOf(LLMError)
    expect((error as LLMError).reason).toMatchObject({ _tag: "InvalidProviderOutput" })
    expect((error as LLMError).reason.message).toContain("continue safely")
  })
})
