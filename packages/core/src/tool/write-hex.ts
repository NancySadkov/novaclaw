export * as WriteHexTool from "./write-hex"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { LocationMutation } from "../location-mutation"
import { Access } from "../access"
import { displayPath } from "../util/path"
import { parseHexInput } from "./hex"
import { writePatch } from "./hex-io"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "write-hex"

export const Input = Schema.Struct({
  filename: Schema.String.annotate({
    description:
      "File to patch (created when missing, but only at offset 0). Relative paths resolve within the active Location.",
  }),
  offset: Schema.Number.annotate({
    description: "Byte offset to write at (default 0). At most the current file size — writing AT the size appends.",
  }).pipe(Schema.optional),
  data: Schema.String.annotate({
    description:
      'Hex bytes to write, e.g. "4d 5a 90 00 ; patched header". Anything after ";" on a line is a comment; blank lines and indentation are ignored; a byte may be written as 4d, 0x4d, 4dh or 4d-h.',
  }),
})

export const Output = Schema.Struct({
  bytesWritten: Schema.Number,
  offset: Schema.Number,
  size: Schema.Number,
  created: Schema.Boolean,
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  `${output.created ? "Created file and wrote" : "Patched"} ${output.bytesWritten} bytes @${output.offset}; file is now ${output.size} bytes`

export const metadata = {
  sideEffect: "idempotent-write",
  description:
    "Patch bytes in a BINARY file at a byte offset (in place — the rest of the file is untouched; writing at the file size appends; a missing file is created only at offset 0). `data` is hex text — canonical input example:\n" +
    "  4d 5a 90 00 03 00 00 00 ; first 8 bytes\n" +
    "  ff fe\n" +
    'Anything after ";" is a comment, blank lines and indentation are ignored, and a byte may be written as 4d, 0x4d, 4dh or 4d-h — so read-hex output can be edited and written back verbatim. Use this (not `write`) for any non-text file.',
  input: Input,
  output: Output,
} as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const mutation = yield* LocationMutation.Service
    const access = yield* Access.Service

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
            execute: (input, context) =>
              Effect.gen(function* () {
                const offset = Math.max(0, Math.floor(input.offset ?? 0))
                const bytes = yield* Effect.try({
                  try: () => parseHexInput(input.data),
                  catch: (error) =>
                    new ToolFailure({ message: error instanceof Error ? error.message : String(error) }),
                })
                if (bytes.length === 0)
                  return yield* new ToolFailure({ message: "No bytes to write — `data` parsed empty" })
                const target = yield* mutation.resolve({ path: input.filename, readsContent: false })
                yield* access.check({
                  sessionID: context.sessionID,
                  agent: context.agent,
                  need: "write",
                  subjects: [target.canonical],
                })
                const exists = yield* Effect.tryPromise(() =>
                  import("node:fs/promises").then((fs) =>
                    fs.stat(target.canonical).then(
                      () => true,
                      () => false,
                    ),
                  ),
                )
                const result = yield* Effect.tryPromise(() => writePatch(target.canonical, offset, bytes))
                return { bytesWritten: result.bytesWritten, offset, size: result.size, created: result.created }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const denial = Access.denialMessage(error)
                  if (denial) return new ToolFailure({ message: denial })
                  return new ToolFailure({
                    message: `Unable to write-hex ${displayPath(input.filename)}: ${error instanceof Error ? error.message : String(error)}`,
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
  name: "tool/write-hex",
  layer,
  deps: [ToolRegistry.node, LocationMutation.node, Access.node],
})
