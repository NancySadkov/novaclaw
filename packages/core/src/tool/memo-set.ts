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
    "Keep one short named item in this session's memo area: the handful of facts that must survive a " +
    "context rewrite (a path that matters, a decision already made, what the user is waiting for). " +
    "Context space is extremely valuable, so the area is capped at " +
    `${Durable.DURABLE_ITEMS_MAX} items, a name at ${Durable.DURABLE_NAME_MAX} characters and a value at ` +
    `${Durable.DURABLE_VALUE_MAX}. Reusing a name replaces that item; nothing is evicted for you, so once ` +
    "the area is full call `memo_clear` before `memo_set`. The area is rebuilt into your system prompt " +
    "after each compaction, so a write here reaches the prompt from the next rewrite onwards — read it " +
    'back sooner with the `session` tool (`kind: "durable"`).',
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
