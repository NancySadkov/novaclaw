export * as TextClassifyTool from "./text-classify"

import { Effect, Layer, Schema } from "effect"
import { Access } from "../access"
import { makeLocationNode } from "../effect/app-node"
import { LocationMutation } from "../location-mutation"
import { NovaGarbClient } from "../novagarb/client"
import { NovaGarb } from "../novagarb/service"
import { MediaShared } from "./media-shared"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { CLASSIFY_KINDS, classifyAvailable } from "./media-availability"
export { classifyAvailable as available } from "./media-availability"

export const name = "classify_text"

export const description =
  "Zero-shot classify texts into labels via NovaGarb, probability per label. " +
  "Faster and steadier than own reasoning over many items; check doubtful ones"

export const Input = Schema.Struct({
  texts: Schema.Array(Schema.String).annotate({ description: "1-64" }),
  labels: Schema.Array(Schema.String).annotate({ description: "Min 2" }),
  mode: Schema.optional(Schema.Literals(["one", "each"])).annotate({
    description: "one (default): best label, scores sum to 1. each: every label scored independently",
  }),
  question: Schema.optional(Schema.String).annotate({
    description: "one: question labels answer. each: statement with {label}, e.g. \"This review mentions {label}.\"",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Default NovaGarb's. laya: most accurate. thx-01: non-English, faster. mini-jev: few tool or action choices",
  }),
  top: Schema.optional(Schema.Number).annotate({ description: "Labels shown per text, default 3" }),
})

export const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
export type Output = typeof Output.Type

export const metadata = { sideEffect: "read", description, input: Input, output: Output } as const

const DEFAULT_TOP = 3
const QUOTE_CHARS = 80

export const lines = (texts: readonly string[], answer: NovaGarbClient.ClassifiedMany, top: number): string[] => {
  const shown = Math.max(1, Math.min(50, Math.round(top)))
  return [
    `${answer.model}${answer.mode ? `, mode ${answer.mode}` : ""}:`,
    ...texts.map((text, index) => {
      const quoted = text.length > QUOTE_CHARS ? `${text.slice(0, QUOTE_CHARS - 1)}…` : text
      const scores = (answer.results[index] ?? []).slice(0, shown).map((item) => `${item.label} ${item.score.toFixed(2)}`)
      return `${index + 1}. "${quoted.replace(/\s+/g, " ")}" → ${scores.join(", ") || "no scores"}`
    }),
  ]
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const services: MediaShared.Services = {
      novaGarb: yield* NovaGarb.Service,
      mutation: yield* LocationMutation.Service,
      access: yield* Access.Service,
    }

    yield* tools
      .register({
        [name]: ToolRegistry.withAvailability(
          Tool.withDeferred(
            Tool.make({
              ...metadata,
              toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
              execute: (input) =>
                Effect.gen(function* () {
                  const texts = input.texts.map((text) => text.trim()).filter((text) => text !== "")
                  if (texts.length === 0) return yield* Effect.fail(MediaShared.fail("Give at least one text to classify."))
                  if (texts.length > NovaGarbClient.MAX_CLASSIFY_TEXTS)
                    return yield* Effect.fail(
                      MediaShared.fail(`At most ${NovaGarbClient.MAX_CLASSIFY_TEXTS} texts at once; split the rest into another call.`),
                    )
                  const connection = yield* MediaShared.connect(services)
                  const capability = connection.status.capabilities?.classify
                  if (!capability?.ready)
                    return yield* Effect.fail(
                      MediaShared.fail(
                        [
                          `NovaGarb cannot classify right now. ${capability?.reason ?? ""}`.trim(),
                          ...MediaShared.capabilityLines(connection.status, CLASSIFY_KINDS),
                        ].join("\n"),
                      ),
                    )
                  const labels = [...new Set(input.labels.map((label) => label.trim()).filter((label) => label !== ""))]
                  if (labels.length < 2) return yield* Effect.fail(MediaShared.fail("Give at least two labels to choose among."))
                  const answer = yield* Effect.tryPromise({
                    try: (signal) =>
                      connection.client.classifyMany(texts, {
                        ...(input.model ? { model: input.model } : {}),
                        labels,
                        mode: input.mode,
                        question: input.question,
                        signal,
                      }),
                    catch: (error) => MediaShared.fail(error instanceof Error ? error.message : String(error)),
                  })
                  return { ok: true, message: lines(texts, answer, input.top ?? DEFAULT_TOP).join("\n") } satisfies Output
                }).pipe(MediaShared.mapFailure("NovaGarb could not classify these texts.")),
            }),
          ),
          classifyAvailable.pipe(Effect.provideService(NovaGarb.Service, services.novaGarb)),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/text-classify",
  layer,
  deps: [ToolRegistry.node, NovaGarb.node, LocationMutation.node, Access.node],
})
