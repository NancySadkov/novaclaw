export * as MediaCreateTool from "./media-create"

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
  "Make pictures, video, music, sound effects or speech with NovaGarb, the user's local media studio (it runs on their own GPU; nothing leaves their network). " +
  "Give `items`, one per thing to make; several items run as one batch, in order. Kinds: " +
  "`image` (prompt: what to draw; `loras`: names of trained avatars or styles, e.g. your own trained face), " +
  "`edit` (image: the picture to change, prompt: the change), " +
  "`video` (prompt: what happens, picture and sound; optional `image` as the first frame and `last_image` as the last), " +
  "`music` (prompt: the style: genre, instruments, voice, mood; `lyrics` with [Verse] / [Chorus] marks, or none for an instrumental), " +
  "`cover` (a cover or variation of a theme: `audio`, the recording that carries it; prompt: the new style; optional `tempo` in beats per minute, `seconds` (longer than the theme extends it) and `lyrics`. The melody and chords are kept, everything else may change: use it for the same leitmotif at different moments of a story, or when the user asks for a cover, a remix, a variation or another version of a tune), " +
  "`sound` (prompt: what is heard, one event or ambience), " +
  "`speech` (prompt: the text to speak; `voice`: a voice name). " +
  "Results are saved as files in your working folder (under `media/` unless `save_to` says otherwise) and their full paths are returned. " +
  "To show one to the user, put its full path in your reply: a picture as a markdown image, audio and video as a markdown link (the user plays it in the chat). " +
  "Look at a picture yourself with `read`. " +
  "NovaGarb makes each kind with the model its user picked for that job, so there is no model to choose. " +
  "Call with no items to learn what is available right now (trained LoRAs, voices). " +
  "A job that is still running when this call must return is reported with its number: collect it later with `jobs: [number]`, never by starting it again."

const Item = Schema.Struct({
  kind: Schema.Literals(["image", "edit", "video", "music", "cover", "sound", "speech"]).annotate({ description: "What to make" }),
  prompt: Schema.String.annotate({
    description:
      "image: what to draw. edit: the change to make. video: what happens. music: the style. cover: the new style. sound: what is heard. speech: the text to speak",
  }),
  lyrics: Schema.optional(Schema.String).annotate({ description: "music, cover: the lyrics; leave out for an instrumental" }),
  audio: Schema.optional(Schema.String).annotate({ description: "cover: the recording that carries the theme. A file path" }),
  tempo: Schema.optional(Schema.Finite.check(Schema.isBetween({ minimum: 30, maximum: 300 }))).annotate({
    description: "cover: beats per minute of the new version (default: as the recording)",
  }),
  image: Schema.optional(Schema.String).annotate({
    description: "edit: the picture to change. video: the first frame. A file path",
  }),
  last_image: Schema.optional(Schema.String).annotate({ description: "video: the last frame. A file path" }),
  loras: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "image, music: names of trained LoRAs to use (avatars, styles); their trigger words are added for you",
  }),
  voice: Schema.optional(Schema.String).annotate({ description: "speech: the voice to speak in" }),
  count: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(8))).annotate({
    description: "image, music, cover, sound: how many takes (default 1)",
  }),
  width: Schema.optional(PositiveInt).annotate({ description: "image, edit, video: width in pixels" }),
  height: Schema.optional(PositiveInt).annotate({ description: "image, edit, video: height in pixels" }),
  seconds: Schema.optional(Schema.Finite).annotate({
    description:
      "video (up to 20), music and cover (up to 360), sound (up to 20): length in seconds. A cover longer than its theme extends it: the theme is played through again until it fills the length",
  }),
  seed: Schema.optional(Schema.Int).annotate({ description: "Repeat a result exactly by giving its seed" }),
})
type Item = typeof Item.Type

export const Input = Schema.Struct({
  items: Schema.optional(Schema.Array(Item).check(Schema.isMaxLength(MAX_ITEMS))).annotate({
    description: `What to make, up to ${MAX_ITEMS} items in one batch`,
  }),
  jobs: Schema.optional(Schema.Array(Schema.Int)).annotate({
    description: "Numbers of earlier jobs to collect instead of starting new ones",
  }),
  save_to: Schema.optional(Schema.String).annotate({
    description: "Folder for the results, relative to your working folder (default media)",
  }),
})

export const Output = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, type: Schema.String })),
})
export type Output = typeof Output.Type

export const metadata = { sideEffect: "non-idempotent", description, input: Input, output: Output } as const

const toRequest = (
  item: Item,
  paths: { readonly image?: string; readonly last?: string; readonly audio?: string },
): { readonly kind: NovaGarbClient.Kind; readonly request: Record<string, unknown> } => {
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
