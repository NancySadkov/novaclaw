export * as TrashTool from "./trash"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { LocationMutation } from "../location-mutation"
import { Access } from "../access"
import { displayPath } from "../util/path"
import { trashPath } from "../trash"
import { TrashSettings } from "../trash-settings"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "trash"

export const Input = Schema.Struct({
  path: Schema.String.annotate({
    description:
      "File or directory; relative to active Location",
  }),
})

export const Output = Schema.Struct({
  id: Schema.String,
  originalPath: Schema.String,
  type: Schema.Literals(["file", "directory"]),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  `Moved ${output.type} to trash (restorable for about ${TrashSettings.retentionDays()} days): ${output.id}`

export const metadata = {
  sideEffect: "idempotent-write",
  description:
    "Delete file or directory into restorable Trash for retention period; always prefer over bash rm/del. #<OPERATOR_NAME> or you can restore. Returns trash id for restore",
  input: Input,
  output: Output,
} as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const mutation = yield* LocationMutation.Service
    const access = yield* Access.Service

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const target = yield* mutation.resolve({ path: input.path, readsContent: false })
                yield* access.check({
                  sessionID: context.sessionID,
                  agent: context.agent,
                  need: "write",
                  subjects: [target.canonical],
                })
                const entry = yield* Effect.tryPromise(() => trashPath(target.canonical))
                return { id: entry.id, originalPath: entry.originalPath, type: entry.type }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const denial = Access.denialMessage(error)
                  if (denial) return new ToolFailure({ message: denial })
                  return new ToolFailure({
                    message: `Unable to trash ${displayPath(input.path)}: ${error instanceof Error ? error.message : String(error)}`,
                  })
                }),
              ),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/trash",
  layer,
  deps: [ToolRegistry.node, LocationMutation.node, Access.node],
})
