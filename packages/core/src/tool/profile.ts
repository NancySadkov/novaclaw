export * as ProfileTool from "./profile"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { Config } from "../config"
import { UserProfile } from "../user-profile"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { sharingEnabled } from "./profile-availability"
export { sharingEnabled as available } from "./profile-availability"

export const name = "profile"

export const description = `Look up the user's own profile — the name and background ("about me") they have made available to you. Call this when you need to know who you are helping (to address them by name, or to tailor an answer to their role, expertise, or stated preferences). The user controls what is here; treat it as trusted context they volunteered.`

export const Input = Schema.Struct({})

export const Output = Schema.Struct({
  name: Schema.optional(Schema.String),
  about: Schema.optional(Schema.String),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  UserProfile.resolve(output, {}) ?? "The user has not filled in any profile details yet."

export const metadata = { description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const config = yield* Config.Service


    yield* tools
      .register({
        [name]: ToolRegistry.withAvailability(
          Tool.withDeferred(
            Tool.make({
              ...metadata,
              toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
              execute: () =>
                config.entries().pipe(
                  Effect.map((current) => {
                    const p = Config.latest(current, "user_profile")
                    const profileName = p?.name?.trim() || Config.latest(current, "username")?.trim() || undefined
                    const about = p?.about?.trim() || undefined
                    return { name: profileName, about }
                  }),
                  Effect.mapError(() => new ToolFailure({ message: "Unable to read the user profile" })),
                ),
            }),
          ),
          sharingEnabled.pipe(Effect.provideService(Config.Service, config)),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/profile",
  layer,
  deps: [ToolRegistry.node, Config.node],
})
