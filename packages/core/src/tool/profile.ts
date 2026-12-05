export * as ProfileTool from "./profile"

import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { AgentV2 } from "../agent"
import { Database } from "../database/database"
import { Operator } from "../operator"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { sharingEnabled } from "./profile-availability"
export { sharingEnabled as available } from "./profile-availability"

export const name = "profile"

export const description = `What #<OPERATOR_NAME> shared about themselves: name, birthdate, about me. Use to tailor answers. Trusted, #<OPERATOR_NAME>-controlled`

export const Input = Schema.Struct({})

export const Output = Schema.Struct({
  name: Schema.String,
  birthdate: Schema.optional(Schema.String),
  about: Schema.optional(Schema.String),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  Operator.described(output.name, { ...output, shared: true, hasSecretAnswer: false })

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const agents = yield* AgentV2.Service
    const database = yield* Database.Service

    yield* tools
      .register({
        [name]: ToolRegistry.withAvailability(
          Tool.withDeferred(
            Tool.make({
              ...metadata,
              toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
              execute: () =>
                Effect.gen(function* () {
                  const operatorName = Operator.nameIn(yield* agents.all())
                  const known = yield* Operator.facts(database.db)
                  return {
                    name: operatorName,
                    ...(known.birthdate ? { birthdate: known.birthdate } : {}),
                    ...(known.about ? { about: known.about } : {}),
                  }
                }),
            }),
          ),
          sharingEnabled.pipe(Effect.provideService(Database.Service, database)),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/profile",
  layer,
  deps: [ToolRegistry.node, AgentV2.node, Database.node],
})
