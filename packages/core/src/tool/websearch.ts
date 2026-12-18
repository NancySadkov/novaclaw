export * as WebSearchTool from "./websearch"

import { Lenient } from "./lenient"
import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { SessionOrigin } from "../session/origin"
import { WebSearch } from "../websearch/service"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { ToolRegistry } from "./registry"
import { FailureCause } from "./failure-cause"


export const name = "websearch"

export const MAX_NUM_RESULTS = 20

export const DEFAULT_NUM_RESULTS = 8

export const resultCount = (requested: number | undefined): number =>
  Lenient.clampInt(requested, 1, MAX_NUM_RESULTS, DEFAULT_NUM_RESULTS)

export const Input = Schema.Struct({
  query: Schema.String.annotate({ description: "Query" }),
  numResults: Schema.optional(Schema.Number).annotate({
    description: `Result count, default 8, max ${MAX_NUM_RESULTS}`,
  }),
})

const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
type Output = typeof Output.Type

export const formatResults = (
  results: readonly {
    readonly title: string
    readonly url: string
    readonly snippet?: string
    readonly engine: string
  }[],
): string => {
  if (results.length === 0) return ""
  const body = results
    .map((result, index) => {
      const snippet =
        result.snippet === undefined || result.snippet.length === 0 ? "" : `\n   ${result.snippet.slice(0, 400)}`
      return `${index + 1}. ${result.title}\n   ${result.url} [${result.engine}]${snippet}`
    })
    .join("\n\n")
  return SessionOrigin.externalContentFrame("web search results") + body
}

export const description = "Search web; returns titles, URLs, snippets"

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const search = yield* WebSearch.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "read",
          description,
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
          execute: (input, context) =>
            Effect.gen(function* () {
              const outcome = yield* search.search(input.query, {
                limit: resultCount(input.numResults),
                sessionID: context.sessionID,
              })
              if (!outcome.ok) return { ok: false, message: outcome.reason ?? "Search failed." } satisfies Output
              if (outcome.results.length === 0)
                return { ok: true, message: outcome.reason ?? "No results found for that query." } satisfies Output
              const degraded =
                outcome.degraded === undefined || outcome.degraded.length === 0
                  ? ""
                  : `\n\n(Partial: ${outcome.degraded.join(", ")} did not answer.)`
              return { ok: true, message: `${formatResults(outcome.results)}${degraded}` } satisfies Output
            }).pipe(
              Effect.mapError(
                (error) => new ToolFailure({ message: FailureCause.sentence(`Unable to search the web for ${input.query}`, error) }),
              ),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/websearch",
  layer,
  deps: [ToolRegistry.node, WebSearch.node],
})
