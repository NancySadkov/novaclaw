export * as MediaListenTool from "./media-listen"

import { Effect, Layer, Schema } from "effect"
import { Access } from "../access"
import { makeLocationNode } from "../effect/app-node"
import { LocationMutation } from "../location-mutation"
import { NovaGarb } from "../novagarb/service"
import { MediaShared } from "./media-shared"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { LISTEN_KINDS, listenAvailable } from "./media-availability"
export { listenAvailable as available } from "./media-availability"

export const name = "media_listen"

export const description =
  "Hear audio or video file via local NovaGarb. " +
  "transcribe: timed spoken or sung words. describe: measured report; music: tempo, key, loudness, tone, texture; " +
  "voice: pitch, intonation, pace, words. Never names instruments or moods"

export const Input = Schema.Struct({
  audio: Schema.String.annotate({ description: "Audio or video path" }),
  mode: Schema.optional(Schema.Literals(["describe", "transcribe"])).annotate({
    description: "Default describe",
  }),
  focus: Schema.optional(Schema.Literals(["auto", "music", "speech"])).annotate({
    description: "describe: default auto",
  }),
  language: Schema.optional(Schema.String).annotate({
    description: "Two-letter speech language; omit to detect",
  }),
  question: Schema.optional(Schema.String).annotate({
    description: "describe: question quoted in report",
  }),
})

export const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
export type Output = typeof Output.Type

export const metadata = { sideEffect: "read", description, input: Input, output: Output } as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const services: MediaShared.Services = {
      novaGarb: yield* NovaGarb.Service,
      mutation: yield* LocationMutation.Service,
      access: yield* Access.Service,
    }

    yield* tools
      .register({
        [name]: ToolRegistry.withAvailability(
          Tool.withDeferred(
            Tool.make({
              ...metadata,
              toModelOutput: ({ output }) => [{ type: "text", text: output.message }],
              execute: (input, context) =>
                Effect.gen(function* () {
                  const connection = yield* MediaShared.connect(services)
                  const kind = input.mode === "transcribe" ? "transcribe" : "describe"
                  const capability = connection.status.capabilities?.[kind]
                  if (!capability?.ready)
                    return yield* Effect.fail(
                      MediaShared.fail(
                        [
                          `NovaGarb cannot ${kind} right now. ${capability?.reason ?? ""}`.trim(),
                          ...MediaShared.capabilityLines(connection.status, LISTEN_KINDS),
                        ].join("\n"),
                      ),
                    )
                  const local = yield* MediaShared.inputFile(services, context, input.audio, "The recording")
                  const audio = yield* MediaShared.forNovaGarb(connection, local)
                  const [job] = yield* MediaShared.submit(connection, context, [
                    {
                      kind,
                      request: {
                        audio,
                        language: input.language,
                        ...(kind === "describe" ? { focus: input.focus, question: input.question } : {}),
                      },
                    },
                  ])
                  const [finished] = yield* MediaShared.waitFor(connection, [job!.id], MediaShared.deadlineAt(context))
                  return {
                    ok: finished!.status === "done",
                    message: MediaShared.jobLines(finished!, []).join("\n"),
                  } satisfies Output
                }).pipe(MediaShared.mapFailure("NovaGarb could not listen to this recording.")),
            }),
          ),
          listenAvailable.pipe(Effect.provideService(NovaGarb.Service, services.novaGarb)),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/media-listen",
  layer,
  deps: [ToolRegistry.node, NovaGarb.node, LocationMutation.node, Access.node],
})
