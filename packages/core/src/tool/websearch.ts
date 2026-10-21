export * as WebSearchTool from "./websearch"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { PermissionV2 } from "../permission"
import { PositiveInt } from "../schema"
import { SessionOrigin } from "../session/origin"
import { WebSearch } from "../websearch/service"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { ToolRegistry } from "./registry"


export const name = "websearch"

export const MAX_NUM_RESULTS = 20

export const Input = Schema.Struct({
  query: Schema.String.annotate({ description: "What to search the web for" }),
  numResults: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(MAX_NUM_RESULTS))).annotate({
    description: `How many results to return (default 8, maximum ${MAX_NUM_RESULTS})`,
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

export const description =
  "Search the web for current information — anything past your knowledge cutoff, or that you should not guess at. " +
  "Uses the user's own SearXNG instance if they configured one, otherwise NovaClaw's built-in search. " +
  "Returns titles, URLs and short snippets; follow a URL with the webfetch tool when you need the page itself. " +
  "When a result points INTO a chat platform — a Telegram channel (t.me), a Discord announcement channel, a " +
  "subreddit — webfetch will usually return an empty JavaScript shell. Read those through the `messenger` tool " +
  "instead (the user's own connected account reading a public channel), which is a real source, not a dead end. " +
  `The current year is ${new Date().getFullYear()} — say so in queries about recent events. ` +
  "If search is unavailable the result says why in plain words (offline mode, every engine throttled) — pass that on rather than inventing an answer."

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const search = yield* WebSearch.Service
    const permission = yield* PermissionV2.Service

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
              yield* permission.assert({
                action: name,
                resources: [input.query],
                save: ["*"],
                metadata: input,
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.assistantMessageID, callID: context.toolCallID },
              })
              const outcome = yield* search.search(input.query, {
                limit: input.numResults ?? 8,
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
              Effect.mapError((error) => {
                const denial = PermissionV2.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                return new ToolFailure({ message: `Unable to search the web for ${input.query}` })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/websearch",
  layer,
  deps: [ToolRegistry.node, WebSearch.node, PermissionV2.node],
})
