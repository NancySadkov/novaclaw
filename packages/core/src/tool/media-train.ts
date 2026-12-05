export * as MediaTrainTool from "./media-train"

import { Effect, Layer, Schema } from "effect"
import { Access } from "../access"
import { makeLocationNode } from "../effect/app-node"
import { LocationMutation } from "../location-mutation"
import { PositiveInt } from "../schema"
import type { NovaGarbClient } from "../novagarb/client"
import { NovaGarb } from "../novagarb/service"
import { MediaShared } from "./media-shared"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { TRAIN_KINDS, trainAvailable } from "./media-availability"
export { trainAvailable as available } from "./media-availability"

export const name = "media_train"

export const description =
  "Train named LoRA or voice on #<OPERATOR_NAME>'s local NovaGarb studio. " +
  "image: one character or style, ideally 8-40 pictures; use via media_create `loras`. " +
  "voice: few minutes of one speaker; use via media_create `voice`. music: one style, experimental. " +
  "Takes minutes to hours and holds GPU: only when #<OPERATOR_NAME> asked, only voices and likenesses #<OPERATOR_NAME> may use. " +
  "Returns while running; poll with `job`"

export const Input = Schema.Struct({
  kind: Schema.optional(Schema.Literals(["image", "voice", "music"])).annotate({ description: "Kind" }),
  name: Schema.optional(Schema.String).annotate({
    description: "Letters, digits, dashes",
  }),
  files: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "Paths. image: min 4 pictures. voice, music: recordings",
  }),
  trigger: Schema.optional(Schema.String).annotate({
    description: "image, music: prompt trigger words, default name",
  }),
  caption: Schema.optional(Schema.String).annotate({
    description: "image, music: line true of every file",
  }),
  steps: Schema.optional(PositiveInt).annotate({ description: "Omit for default" }),
  language: Schema.optional(Schema.String).annotate({ description: "voice: two-letter code" }),
  job: Schema.optional(Schema.Int).annotate({
    description: "Earlier run number: progress or result",
  }),
})

export const Output = Schema.Struct({ ok: Schema.Boolean, message: Schema.String })
export type Output = typeof Output.Type

export const metadata = { sideEffect: "non-idempotent", description, input: Input, output: Output } as const

const QUICK_LOOK_MS = 20_000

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
                  const until = Math.min(MediaShared.deadlineAt(context), Date.now() + QUICK_LOOK_MS)
                  if (input.job !== undefined) {
                    const [job] = yield* MediaShared.waitFor(connection, [input.job], until)
                    return {
                      ok: job!.status !== "failed",
                      message: MediaShared.jobLines(job!, []).join("\n"),
                    } satisfies Output
                  }
                  if (!input.kind || !input.name?.trim() || !input.files?.length)
                    return {
                      ok: true,
                      message: [
                        "What NovaGarb can train right now (give kind, name and files to start a run):",
                        ...MediaShared.capabilityLines(connection.status, TRAIN_KINDS),
                      ].join("\n"),
                    } satisfies Output
                  const kind: NovaGarbClient.Kind = `train-${input.kind}`
                  const capability = connection.status.capabilities?.[kind]
                  if (!capability?.ready)
                    return yield* Effect.fail(
                      MediaShared.fail(`NovaGarb cannot train a ${input.kind} right now. ${capability?.reason ?? ""}`.trim()),
                    )
                  const files: string[] = []
                  for (const [index, file] of input.files.entries()) {
                    const local = yield* MediaShared.inputFile(services, context, file, `File ${index + 1}`)
                    files.push(yield* MediaShared.forNovaGarb(connection, local))
                  }
                  const request =
                    input.kind === "image"
                      ? { name: input.name, images: files, trigger: input.trigger, caption: input.caption, steps: input.steps }
                      : input.kind === "voice"
                        ? { name: input.name, clips: files, steps: input.steps, language: input.language }
                        : { name: input.name, clips: files, trigger: input.trigger, caption: input.caption, steps: input.steps }
                  const [started] = yield* MediaShared.submit(connection, context, [{ kind, request }])
                  const [job] = yield* MediaShared.waitFor(connection, [started!.id], until)
                  return {
                    ok: job!.status !== "failed",
                    message: MediaShared.jobLines(job!, []).join("\n"),
                  } satisfies Output
                }).pipe(MediaShared.mapFailure("NovaGarb could not start this training run.")),
            }),
          ),
          trainAvailable.pipe(Effect.provideService(NovaGarb.Service, services.novaGarb)),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/media-train",
  layer,
  deps: [ToolRegistry.node, NovaGarb.node, LocationMutation.node, Access.node],
})
