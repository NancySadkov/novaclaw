export * as MemoTool from "./memo"

import { Effect, Layer, Schema } from "effect"
import { ToolFailure } from "@novaclaw/llm"
import { makeLocationNode } from "../effect/app-node"
import { Durable } from "../session/durable"
import { SessionComponentRegistry } from "../session/component-registry"
import { SessionSchema } from "../session/schema"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const SetInput = Schema.Struct({
  name: Schema.String.annotate({
    description: `The item's short name — at most ${Durable.DURABLE_NAME_MAX} characters, one line. Reusing a name replaces that item.`,
  }),
  value: Schema.String.annotate({
    description: `The item's value — at most ${Durable.DURABLE_VALUE_MAX} characters, one line. Too long? Write the text to a file in your scratch folder and put that path here.`,
  }),
})
export type SetInput = typeof SetInput.Type

export const ClearInput = Schema.Struct({
  name: Schema.String.annotate({ description: "The name of the item to clear." }),
})
export type ClearInput = typeof ClearInput.Type

export const Output = Schema.Struct({ message: Schema.String })
export type Output = typeof Output.Type

const failure = (message: string) => new ToolFailure({ message })

const kind = "durable" as const

const describeArea = (items: readonly Durable.Item[]): string =>
  items.length === 0
    ? "The memo area is empty."
    : `The memo area now holds ${items.length} of ${Durable.DURABLE_ITEMS_MAX}:\n${Durable.nameMenu(items)}`

export interface Deps {
  readonly components: SessionComponentRegistry.Interface
}

const readItems = (deps: Deps, context: { readonly sessionID: SessionSchema.ID }) =>
  Effect.gen(function* () {
    const rows = yield* deps.components
      .list({ sessionID: context.sessionID, kind })
      .pipe(Effect.orElseSucceed((): readonly { readonly value: unknown }[] => []))
    return Durable.itemsOf(rows)
  })

export const setMemo = (deps: Deps, input: SetInput, context: Tool.Context) =>
  Effect.gen(function* () {
    const components = deps.components
    const ctx = context
    const itemName = input.name.trim()
    const itemValue = input.value.trim()
    if (itemName.length === 0) return yield* failure("A memo item needs a name.")
    if (itemName.length > Durable.DURABLE_NAME_MAX) return yield* failure(Durable.nameTooLongNotice(itemName))
    if (itemValue.length === 0) return yield* failure("A memo item needs a value.")
    if (itemValue.length > Durable.DURABLE_VALUE_MAX)
      return yield* failure(Durable.overLongValueNotice(itemName, itemValue.length))
    if (/[\r\n]/u.test(itemName) || /[\r\n]/u.test(itemValue))
      return yield* failure(
        "A memo item is one line of `Name: value`, so neither half may contain a line break. If the text " +
          "needs several lines, write it to a file and set the value to that path.",
      )

    const id = Durable.keyOf(itemName)
    const items = yield* readItems(deps, ctx)
    const existing = items.find((item) => item.id === id)
    if (existing === undefined && items.length >= Durable.DURABLE_ITEMS_MAX)
      return yield* failure(Durable.areaFullNotice(items))

    const value = yield* components
      .validate({ sessionID: ctx.sessionID, kind, id, value: { name: itemName, value: itemValue } })
      .pipe(Effect.mapError((error) => failure(error.message)))
    yield* components
      .put({ sessionID: ctx.sessionID, kind, id, value })
      .pipe(Effect.mapError((error) => failure(error.message)))

    const after = existing === undefined ? [...items, { id, name: itemName, value: itemValue }] : items
    return {
      message:
        `${existing === undefined ? "Kept" : "Replaced"} \`${itemName}\` in the memo area — your memo ` +
        `will appear in system prompt after the compaction. ${describeArea(after)}`,
    }
  })

export const clearMemo = (deps: Deps, input: ClearInput, context: Tool.Context) =>
  Effect.gen(function* () {
    const components = deps.components
    const ctx = context
    const itemName = input.name.trim()
    const id = Durable.keyOf(itemName)
    const previous = yield* components
      .get({ sessionID: ctx.sessionID, kind, id })
      .pipe(Effect.orElseSucceed(() => undefined))

    if (previous !== undefined) {
      yield* components
        .validateRemoval({ sessionID: ctx.sessionID, kind, id })
        .pipe(Effect.mapError((error) => failure(error.message)))
      yield* components
        .remove({ sessionID: ctx.sessionID, kind, id })
        .pipe(Effect.mapError((error) => failure(error.message)))
    }

    const items = (yield* readItems(deps, ctx)).filter((item) => item.id !== id)
    return {
      message:
        previous === undefined
          ? `There is no memo item named \`${itemName}\`. ${describeArea(items)}`
          : `Cleared \`${itemName}\` from the memo area — it will leave system prompt after the compaction. ${describeArea(items)}`,
    }
  })

export const toFailure = (error: unknown): ToolFailure => {
  if (error instanceof ToolFailure) return error
  if (error instanceof SessionComponentRegistry.InvalidValueError)
    return failure(`Invalid memo item: ${error.message}`)
  return failure(error instanceof Error ? error.message : String(error))
}

