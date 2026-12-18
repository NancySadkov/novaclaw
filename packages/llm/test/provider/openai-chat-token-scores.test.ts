import { describe, expect } from "bun:test"
import { Effect, Schema, Stream } from "effect"
import { LLM, LLMEvent, TokenScores } from "../../src"
import { Auth, LLMClient } from "../../src/route"
import * as OpenAICompatibleChat from "../../src/protocols/openai-compatible-chat"
import { it } from "../lib/effect"
import { dynamicResponse } from "../lib/http"
import { sseEvents } from "../lib/sse"

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))

const model = OpenAICompatibleChat.route
  .with({ provider: "spark", endpoint: { baseURL: "https://spark.test/v1/" }, auth: Auth.bearer("test-key") })
  .model({ id: "qwen" })

const chunk = (delta: object, logprobs: object | null, finishReason: string | null = null) => ({
  id: "chatcmpl_fixture",
  choices: [{ delta, logprobs, finish_reason: finishReason }],
  usage: null,
})

const entry = (token: string, logprob: number, genes?: ReadonlyArray<readonly [string, number]>) => ({
  token,
  logprob,
  bytes: [],
  top_logprobs: [],
  ...(genes === undefined ? {} : { genes }),
})

describe("OpenAI chat token scores", () => {
  it.effect("a body overlay asks for them, and each delta carries the scores of its own tokens", () =>
    Effect.gen(function* () {
      let sent: unknown
      const request = LLM.request({
        id: "req_scores",
        model,
        prompt: "17 * 23?",
        http: { body: { logprobs: true, top_logprobs: 0, gene_statistics: true } },
      })
      const events = yield* LLMClient.stream(request).pipe(
        Stream.runCollect,
        Effect.map((collected) => Array.from(collected)),
        Effect.provide(
          dynamicResponse((input) =>
            Effect.sync(() => {
              sent = decodeJson(input.text)
              return input.respond(
                sseEvents(
                  chunk({ role: "assistant", reasoning_content: "Easy sum" }, { content: [entry("Easy", -0.5), entry(" sum", -1.5)] }),
                  chunk({}, { content: [entry("</think>", -0.01)] }),
                  chunk({ content: "391" }, { content: [entry("3", -0.25, [["math", 204], ["identity", 51]]), entry("91", -2, [["math", 300]])] }),
                  chunk({}, null, "stop"),
                ),
                { headers: { "content-type": "text/event-stream" } },
              )
            }),
          ),
        ),
      )

      expect(sent).toMatchObject({ logprobs: true, top_logprobs: 0, gene_statistics: true })
      const reasoning = events.filter(LLMEvent.is.reasoningDelta)
      const text = events.filter(LLMEvent.is.textDelta)
      expect(TokenScores.read(reasoning[0]?.providerMetadata)).toEqual({ token: ["Easy", " sum"], logprob: [-0.5, -1.5] })
      expect(TokenScores.read(text[0]?.providerMetadata)).toEqual({
        token: ["3", "91"],
        logprob: [-0.25, -2],
        genes: [
          [
            ["math", 204],
            ["identity", 51],
          ],
          [["math", 255]],
        ],
      })
      const finish = events.find(LLMEvent.is.stepFinish)
      expect(TokenScores.read(finish?.providerMetadata)).toEqual({ token: ["</think>"], logprob: [-0.01] })
    }),
  )

  it.effect("a context chunk without choices carries the scores of the tokens the model read", () =>
    Effect.gen(function* () {
      const events = yield* LLMClient.stream(LLM.request({ id: "req_context", model, prompt: "hi", http: { body: { context_logprobs: true } } })).pipe(
        Stream.runCollect,
        Effect.map((collected) => Array.from(collected)),
        Effect.provide(
          dynamicResponse((input) =>
            Effect.succeed(
              input.respond(
                sseEvents(
                  { id: "chatcmpl-1", object: "chat.completion.chunk", choices: [], context_logprobs: { token: ["Hel", "lo"], logprob: [-3.5, -0.25] } },
                  chunk({ role: "assistant", content: "Hi" }, { content: [entry("Hi", -0.5)] }),
                  chunk({}, null, "stop"),
                ),
                { headers: { "content-type": "text/event-stream" } },
              ),
            ),
          ),
        ),
      )
      const finish = events.find(LLMEvent.is.stepFinish)
      expect(TokenScores.readContext(finish?.providerMetadata)).toEqual({ token: ["Hel", "lo"], logprob: [-3.5, -0.25] })
      expect(TokenScores.read(finish?.providerMetadata)).toBeUndefined()
      expect(events.filter(LLMEvent.is.textDelta).map((event) => TokenScores.read(event.providerMetadata))).toEqual([{ token: ["Hi"], logprob: [-0.5] }])
    }),
  )

  it.effect("a server that sends no log-probabilities yields deltas without scores", () =>
    Effect.gen(function* () {
      const events = yield* LLMClient.stream(LLM.request({ id: "req_plain", model, prompt: "hi" })).pipe(
        Stream.runCollect,
        Effect.map((collected) => Array.from(collected)),
        Effect.provide(
          dynamicResponse((input) =>
            Effect.succeed(
              input.respond(sseEvents(chunk({ role: "assistant", content: "Hello" }, null), chunk({}, null, "stop")), {
                headers: { "content-type": "text/event-stream" },
              }),
            ),
          ),
        ),
      )
      expect(events.filter(LLMEvent.is.textDelta).map((event) => TokenScores.read(event.providerMetadata))).toEqual([undefined])
      expect(TokenScores.read(events.find(LLMEvent.is.stepFinish)?.providerMetadata)).toBeUndefined()
      expect(TokenScores.readContext(events.find(LLMEvent.is.stepFinish)?.providerMetadata)).toBeUndefined()
    }),
  )
})
