export * as DefineToolTool from "./define-tool"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { MAX_DESCRIPTION_CHARS, MAX_MANUAL_CHARS, saveSessionRecipe, storeRootIn } from "../adhoc-tools"
import { makeLocationNode } from "../effect/app-node"
import { Global } from "../global"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "define_tool"

export const Input = Schema.Struct({
  name: Schema.String.annotate({
    description: "Tool name: a lowercase slug (a-z, 0-9, -, _), max 64 chars",
  }),
  description: Schema.String.annotate({
    description: `One-line description (max ${MAX_DESCRIPTION_CHARS} chars) — shown beside the name in tool listings`,
  }),
  manual: Schema.String.annotate({
    description: `The manual (max ${MAX_MANUAL_CHARS} chars): the API shape + 1-2 working curl/shell examples. NEVER embed secrets — a host/URL is fine, a password/API key is not.`,
  }),
})

export const Output = Schema.Struct({
  name: Schema.String,
  scope: Schema.Literal("session"),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  `Defined ad-hoc tool "${output.name}" for THIS session. Recall its manual any time with tool_manual("${output.name}"). The user can promote it to project or global config to make it permanent.`

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const sessionStoreRoot = storeRootIn((yield* Global.Service).data)

    yield* tools
      .register({
        [name]: Tool.make({
          description:
            "Define (or update) a named ad-hoc tool recipe for this session: {name, description, manual}. Use it when you have worked out a reusable command or API call — the manual should carry the API shape and 1-2 working examples so you (or the user) can rerun it later via tool_manual. Session-scoped; never embed secrets in the manual.",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              const recipe = yield* Effect.tryPromise({
                try: () =>
                  saveSessionRecipe(
                    context.sessionID,
                    {
                      name: input.name,
                      description: input.description,
                      manual: input.manual,
                    },
                    { root: sessionStoreRoot },
                  ),
                catch: (error) => new ToolFailure({ message: error instanceof Error ? error.message : String(error) }),
              })
              return { name: recipe.name, scope: "session" as const }
            }),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/define-tool",
  layer,
  deps: [ToolRegistry.node, Global.node],
})
