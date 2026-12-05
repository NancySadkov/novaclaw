export * as MemoSetTool from "./memo-set"

import { Effect, Layer } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { Durable } from "../session/durable"
import { SessionComponentRegistry } from "../session/component-registry"
import { MemoTool } from "./memo"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const name = "memo_set"

export const metadata = {
  description:
    "Keep named item in session memo area; survives context rewrite (key path, decision, what #<OPERATOR_NAME> awaits). " +
    `Max ${Durable.DURABLE_ITEMS_MAX} items, name ${Durable.DURABLE_NAME_MAX} chars, value ${Durable.DURABLE_VALUE_MAX} chars; keep only ${Durable.DURABLE_ITEMS_MAX} most important. ` +
    "Value too big: save to file, filename as value. Same name replaces; no auto-eviction, when full `memo_clear` first. " +
    'Reaches system prompt after next compaction; read sooner via `session` kind "durable". Clear chat empties it; not for memory beyond this chat',
  input: MemoTool.SetInput,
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
            MemoTool.setMemo(deps, input, context).pipe(Effect.mapError(MemoTool.toFailure)),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/memo-set",
  layer,
  deps: [ToolRegistry.node, SessionComponentRegistry.node],
})
