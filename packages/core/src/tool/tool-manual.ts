export * as ToolManualTool from "./tool-manual"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { AdhocGuidance } from "../adhoc-tools/guidance"
import { makeLocationNode } from "../effect/app-node"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "tool_manual"

export const Input = Schema.Struct({
  name: Schema.String.annotate({
    description: "Exact ad-hoc tool name",
  }),
})

export const Output = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  manual: Schema.String,
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  `# ${output.name} — ${output.description}\n\n${output.manual}\n\nRun the recipe through bash/curl as documented above.`

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const guidance = yield* AdhocGuidance.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description:
            "Ad-hoc tool manual; read BEFORE first use, then run via bash/curl",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              const recipes = yield* guidance.forSession(context.sessionID)
              const recipe = recipes.find((item) => item.name === input.name.trim())
              if (!recipe) {
                const names = recipes.map((item) => item.name).join(", ") || "(none)"
                return yield* new ToolFailure({
                  message: `No ad-hoc tool named "${input.name}". Available: ${names}`,
                })
              }
              return { name: recipe.name, description: recipe.description, manual: recipe.manual }
            }).pipe(
              Effect.mapError((error: unknown) =>
                error instanceof ToolFailure
                  ? error
                  : new ToolFailure({
                      message: `Unable to load the manual for ${input.name}: ${error instanceof Error ? error.message : String(error)}`,
                    }),
              ),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/tool-manual",
  layer,
  deps: [ToolRegistry.node, AdhocGuidance.node],
})
