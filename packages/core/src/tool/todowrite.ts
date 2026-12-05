export * as TodoWriteTool from "./todowrite"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { SessionTodo } from "../session/todo"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { Token } from "../util/token"

export const name = "todowrite"

export const MAX_ITEMS = 20
export const MAX_ITEM_TOKENS = 200

export const DEFAULT_PRIORITY = "medium"

const WrittenTodo = Schema.Struct({
  content: SessionTodo.Info.fields.content,
  status: SessionTodo.Info.fields.status,
  priority: Schema.optional(SessionTodo.Info.fields.priority),
})

export const Input = Schema.Struct({
  todos: Schema.Array(WrittenTodo).annotate({ description: "Full updated list" }),
})

export const settled = (written: ReadonlyArray<typeof WrittenTodo.Type>): ReadonlyArray<SessionTodo.Info> =>
  written.map((todo) => ({ ...todo, priority: todo.priority ?? DEFAULT_PRIORITY }))

export const Output = Schema.Struct({
  todos: Schema.Array(SessionTodo.Info),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) => JSON.stringify(output.todos, null, 2)

export const budgetRefusal = (todos: ReadonlyArray<SessionTodo.Info>): string | undefined => {
  if (todos.length > MAX_ITEMS) {
    const open = SessionTodo.openItems(todos).length
    return (
      `A checklist holds at most ${MAX_ITEMS} items and this one has ${todos.length}. ` +
      `Complete the open ones (${open} open now) and remove the finished or obsolete ones with ` +
      "`todowrite` before adding more."
    )
  }
  const oversized = todos.find((todo) => Token.estimate(todo.content) > MAX_ITEM_TOKENS)
  if (oversized !== undefined)
    return (
      `A checklist item holds at most ${MAX_ITEM_TOKENS} tokens and this one is about ` +
      `${Token.estimate(oversized.content)}: "${oversized.content.trim().slice(0, 80)}…". ` +
      "Keep each item to a one-line action; put the detail in a file and name it instead."
    )
  return undefined
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const todos = yield* SessionTodo.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description:
            "Maintain session task list for multi-step work; keep statuses current",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              const list = settled(input.todos)
              const refusal = budgetRefusal(list)
              if (refusal !== undefined) return yield* new ToolFailure({ message: refusal })
              yield* todos.update({ sessionID: context.sessionID, todos: list })
              return { todos: list }
            }).pipe(
              Effect.mapError((error) => {
                if (error instanceof ToolFailure) return error
                return new ToolFailure({ message: "Unable to update todos" })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/todowrite",
  layer,
  deps: [ToolRegistry.node, SessionTodo.node],
})