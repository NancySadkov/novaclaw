export * as ExitTool from "./exit"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { ExitAnswer } from "./exit-answer"
import { SessionTodo } from "../session/todo"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"


export const name = "exit"

export const Input = Schema.Struct({
  result: Schema.String.annotate({ description: ExitAnswer.RESULT_DESCRIPTION }),
})

const StructuredOutput = Schema.Struct({ completed: Schema.Boolean })
const Output = Schema.Struct({ ...StructuredOutput.fields, message: Schema.String })
type Output = typeof Output.Type

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const todos = yield* SessionTodo.Service
    yield* tools
      .register({
        [name]: Tool.make({
          description: ExitAnswer.DESCRIPTION,
          input: Input,
          output: Output,
          structured: StructuredOutput,
          toStructuredOutput: ({ output }) => ({ completed: output.completed }),
          toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
          execute: (input, context) =>
            Effect.gen(function* () {
              if (input.result.trim() === "") return yield* new ToolFailure({ message: ExitAnswer.BLANK_REFUSAL })
              const open = SessionTodo.openItems(yield* todos.get(context.sessionID))
              if (open.length > 0) {
                const list = open.map((todo) => `- [${todo.status}] ${todo.content.trim()}`).join("\n")
                return yield* new ToolFailure({
                  message:
                    `Exiting is refused: the checklist still holds ${open.length} unfinished ` +
                    `${open.length === 1 ? "item" : "items"}.\n${list}\n` +
                    "Finish them, or rewrite the list with `todowrite` to drop the ones that are obsolete or " +
                    "no longer valid, then call this tool again.",
                })
              }
              return {
                completed: false,
                message: "Completion requested; NovaClaw is reviewing the result before ending this session.",
              }
            }),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/exit",
  layer,
  deps: [ToolRegistry.node, SessionTodo.node],
})
