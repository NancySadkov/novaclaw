export * as MediaCreateTool from "./media-create"

import { Lenient } from "./lenient"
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
import { CREATE_KINDS, createAvailable } from "./media-availability"
export { createAvailable as available } from "./media-availability"

export const name = "media_create"

export const MAX_ITEMS = 16

export const description =
  "Make image, video, music, sound or speech on #<OPERATOR_NAME>'s local NovaGarb studio (own GPU, offline). " +
  "`items` run as one ordered batch. cover: new version of `audio` theme keeping melody and chords; use for leitmotif reuse, remix, variation. " +
  "Model fixed per kind. Files saved under `media/` or `save_to`; full paths returned. " +
  "Show #<OPERATOR_NAME>: full path in reply, image as markdown image, audio/video as markdown link. View image with `read`. " +
  "No items: list LoRAs and voices. Unfinished job returns its number: collect with `jobs`, never restart"

const Item = Schema.Struct({
  kind: Schema.Literals(["image", "edit", "video", "music", "cover", "sound", "speech"]).annotate({ description: "Kind" }),
  prompt: Schema.String.annotate({
    description:
      "image: scene. edit: change. video: action, picture, sound. music, cover: style (genre, instruments, voice, mood). sound: event or ambience. speech: text",
  }),
  lyrics: Schema.optional(Schema.String).annotate({ description: "music, cover: [Verse]/[Chorus] marks; omit for instrumental" }),
  audio: Schema.optional(Schema.String).annotate({ description: "cover: theme recording path" }),
  tempo: Schema.optional(Schema.Finite).annotate({
    description: "cover: BPM, default as recording",
  }),
  image: Schema.optional(Schema.String).annotate({
    description: "edit: source image path. video: first frame path",
  }),
  last_image: Schema.optional(Schema.String).annotate({ description: "video: last frame path" }),
  loras: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "image, music: trained LoRA names (avatars, styles); trigger words auto-added",
  }),
  voice: Schema.optional(Schema.String).annotate({ description: "speech: voice name" }),
  count: Schema.optional(Schema.Number).annotate({
    description: "image, music, cover, sound: takes, default 1",
  }),
  width: Schema.optional(PositiveInt).annotate({ description: "image, edit, video: px" }),
  height: Schema.optional(PositiveInt).annotate({ description: "image, edit, video: px" }),
  seconds: Schema.optional(Schema.Finite).annotate({
    description: "Length: video, sound max 20; music, cover max 360. Cover longer than theme repeats theme",
  }),
  seed: Schema.optional(Schema.Int).annotate({ description: "Reproduce result" }),
})
type Item = typeof Item.Type

export const Input = Schema.Struct({
  items: Schema.optional(Schema.Array(Item).check(Schema.isMaxLength(MAX_ITEMS))).annotate({
    description: `Max ${MAX_ITEMS}`,
  }),
  jobs: Schema.optional(Schema.Array(Schema.Int)).annotate({
    description: "Earlier job numbers to collect",
  }),
  save_to: Schema.optional(Schema.String).annotate({
    description: "Output folder relative to working folder, default media",
  }),
})

export const Output = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String })),
})
export type Output = typeof Output.Type

export const metadata = { sideEffect: "non-idempotent", description, input: Input, output: Output } as const

const MAX_TAKES = 8

const toRequest = (
  asked: Item,
  paths: { readonly image?: string; readonly last?: string; readonly audio?: string },
): { readonly kind: NovaGarbClient.Kind; readonly request: Record<string, unknown> } => {
  const item = {
    ...asked,
    count: asked.count === undefined ? undefined : Lenient.clampInt(asked.count, 1, MAX_TAKES, 1),
    tempo: Lenient.clamp(asked.tempo, 30, 300),
  }
  const common = { seed: item.seed }
  if (item.kind === "image")
    return {
      kind: "image",
      request: { ...common, prompt: item.prompt, count: item.count, width: item.width, height: item.height, loras: item.loras },
    }
  if (item.kind === "edit")
    return {
      kind: "edit",
      request: { ...common, image: paths.image, instruction: item.prompt, count: item.count, width: item.width, height: item.height },
    }
  if (item.kind === "video")
    return {
      kind: "video",
      request: {
        ...common,
        prompt: item.prompt,
        first: paths.image,
        last: paths.last,
        width: item.width,
        height: item.height,
        seconds: item.seconds,
      },
    }
  if (item.kind === "music")
    return {
      kind: "music",
      request: { ...common, style: item.prompt, lyrics: item.lyrics, seconds: item.seconds, count: item.count, loras: item.loras },
    }
  if (item.kind === "cover")
    return {
      kind: "cover",
      request: {
        ...common,
        audio: paths.audio,
        style: item.prompt,
        lyrics: item.lyrics,
        tempo: item.tempo,
        seconds: item.seconds,
        count: item.count,
        loras: item.loras,
      },
    }
  if (item.kind === "sound")
    return { kind: "sound", request: { ...common, prompt: item.prompt, seconds: item.seconds, count: item.count } }
  return { kind: "speak", request: { text: item.prompt, voice: item.voice, seed: item.seed } }
}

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
                  const items = input.items ?? []
                  const earlier = input.jobs ?? []
                  if (items.length === 0 && earlier.length === 0)
                    return {
                      ok: true,
                      message: [
                        "What NovaGarb can make right now:",
                        ...MediaShared.capabilityLines(connection.status, CREATE_KINDS),
                      ].join("\n"),
                      files: [],
                    } satisfies Output
                  const requests: { kind: NovaGarbClient.Kind; request: Record<string, unknown> }[] = []
                  for (const [index, item] of items.entries()) {
                    if (item.kind === "edit" && !item.image)
                      return yield* Effect.fail(
                        MediaShared.fail(`Item ${index + 1}: an edit needs \`image\`, the picture to change.`),
                      )
                    if (item.kind === "cover" && !item.audio)
                      return yield* Effect.fail(
                        MediaShared.fail(`Item ${index + 1}: a cover needs \`audio\`, the recording that carries the theme.`),
                      )
                    const image = item.image
                      ? yield* MediaShared.inputFile(services, context, item.image, "The picture").pipe(
                          Effect.flatMap((file) => MediaShared.forNovaGarb(connection, file)),
                        )
                      : undefined
                    const last = item.last_image
                      ? yield* MediaShared.inputFile(services, context, item.last_image, "The last frame").pipe(
                          Effect.flatMap((file) => MediaShared.forNovaGarb(connection, file)),
                        )
                      : undefined
                    const audio = item.audio
                      ? yield* MediaShared.inputFile(services, context, item.audio, "The recording").pipe(
                          Effect.flatMap((file) => MediaShared.forNovaGarb(connection, file)),
                        )
                      : undefined
                    requests.push(toRequest(item, { image, last, audio }))
                  }
                  const started = requests.length > 0 ? yield* MediaShared.submit(connection, context, requests) : []
                  const ids = [...earlier, ...started.map((job) => job.id)]
                  const finished = yield* MediaShared.waitFor(connection, ids, MediaShared.deadlineAt(context))
                  const folder = input.save_to?.trim() || MediaShared.DEFAULT_FOLDER
                  const lines: string[] = []
                  const files: MediaShared.Saved[] = []
                  for (const job of finished) {
                    const saved =
                      job.status === "done" ? yield* MediaShared.save(services, context, connection, job, folder) : []
                    files.push(...saved)
                    lines.push(...MediaShared.jobLines(job, saved))
                  }
                  return {
                    ok: finished.every((job) => job.status === "done"),
                    message: lines.join("\n"),
                    files,
                  } satisfies Output
                }).pipe(MediaShared.mapFailure("NovaGarb could not make this. Nothing was created.")),
            }),
          ),
          createAvailable.pipe(Effect.provideService(NovaGarb.Service, services.novaGarb)),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/media-create",
  layer,
  deps: [ToolRegistry.node, NovaGarb.node, LocationMutation.node, Access.node],
})
