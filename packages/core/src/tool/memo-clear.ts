export * as MemoClearTool from "./memo-clear"

import { Effect, Layer } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { SessionComponentRegistry } from "../session/component-registry"
import { MemoTool } from "./memo"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const name = "memo_clear"

export const metadata = {
  description:
    "Remove memo item by name; only way to free room when full. Leaves shadow at once, system prompt at next compaction",
  input: MemoTool.ClearInput,
  output: MemoTool.Output,
} as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const components = yield* SessionComponentRegistry.Service
    const deps: MemoTool.Deps = { components }

    yield* tools
      .register({
        [name]: Tool.make({
          ...metadata,
          toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
          execute: (input, context) =>
            MemoTool.clearMemo(deps, input, context).pipe(Effect.mapError(MemoTool.toFailure)),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/memo-clear",
  layer,
  deps: [ToolRegistry.node, SessionComponentRegistry.node],
})
