export * as RegisterAppTool from "./register-app"

import { ToolFailure } from "@novaclaw/llm"
import { AppEvent } from "@novaclaw/schema/app-event"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { Access } from "../access"
import { EventV2 } from "../event"
import { saveApp, type ManifestOpen } from "../app-registry"
import { MANIFEST_ROUTE_IDS } from "../app-route"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "register-app"

const RouteId = Schema.Literals(MANIFEST_ROUTE_IDS)

export const Input = Schema.Struct({
  title: Schema.String.annotate({ description: "Tile title" }),
  id: Schema.optional(Schema.String).annotate({
    description: "Slug a-z 0-9 - _, default from title; existing id updates",
  }),
  subtitle: Schema.optional(Schema.String).annotate({ description: "Tile line" }),
  icon: Schema.optional(Schema.String).annotate({ description: "Sprite icon name" }),
  accent: Schema.optional(Schema.String).annotate({
    description: "CSS color, e.g. #38bdf8",
  }),
  open_type: Schema.Literals(["route", "url", "prompt"]).annotate({
    description: "route: built-in app; url: http(s) page; prompt: new chat prefilled",
  }),
  route_id: Schema.optional(RouteId).annotate({
    description: `route: ${MANIFEST_ROUTE_IDS.join(", ")}`,
  }),
  open_value: Schema.optional(Schema.String).annotate({
    description: "url: URL. prompt: prompt text",
  }),
})

type OpenInput = Pick<typeof Input.Type, "open_type" | "route_id" | "open_value">

export function openFromInput(input: OpenInput): ManifestOpen {
  if (input.open_type === "route") {
    if (!input.route_id)
      throw new Error(`open_type "route" requires route_id. Choose one of: ${MANIFEST_ROUTE_IDS.join(", ")}`)
    return { type: "route", value: input.route_id }
  }
  if (!input.open_value?.trim()) throw new Error(`open_type "${input.open_type}" requires open_value`)
  return { type: input.open_type, value: input.open_value }
}

export const Output = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  `Registered home app "${output.title}" (id: ${output.id}). It appears on the operator's home screen.`

export const metadata = {
  description: "Add or update launcher tile on #<OPERATOR_NAME>'s home screen. open_type prompt makes repeatable request one-tap",
  input: Input,
  output: Output,
} as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const events = yield* EventV2.Service
    const access = yield* Access.Service

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
            execute: (input, context) =>
              Effect.gen(function* () {
                yield* access.check({
                  sessionID: context.sessionID,
                  agent: context.agent,
                  need: "privileged",
                  subjects: [`a Home tile named "${input.title}"`],
                })
                const manifest = yield* Effect.tryPromise(() =>
                  saveApp({
                    id: input.id,
                    title: input.title,
                    icon: input.icon,
                    accent: input.accent,
                    subtitle: input.subtitle,
                    open: openFromInput(input),
                  }),
                )
                yield* events.publish(AppEvent.Registered, { id: manifest.id, title: manifest.title })
                return { id: manifest.id, title: manifest.title }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const denial = Access.denialMessage(error)
                  if (denial) return new ToolFailure({ message: denial })
                  return new ToolFailure({
                    message: `Unable to register app: ${
                      error instanceof Error && error.cause instanceof Error
                        ? error.cause.message
                        : error instanceof Error
                          ? error.message
                          : String(error)
                    }`,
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
  name: "tool/register-app",
  layer,
  deps: [ToolRegistry.node, EventV2.node, Access.node],
})
