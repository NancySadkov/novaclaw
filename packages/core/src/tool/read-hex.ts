export * as ReadHexTool from "./read-hex"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { LocationMutation } from "../location-mutation"
import { Access } from "../access"
import { displayPath } from "../util/path"
import { detectFileType, hexDump } from "./hex"
import { DEFAULT_HEX_BYTES, MAX_HEX_BYTES, readWindow } from "./hex-io"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "read-hex"

export const Input = Schema.Struct({
  filename: Schema.String.annotate({
    description: "File; relative to active Location",
  }),
  offset: Schema.Number.annotate({
    description: "Start byte, default 0",
  }).pipe(Schema.optional),
  length: Schema.Number.annotate({
    description: `Bytes, default ${DEFAULT_HEX_BYTES}, max ${MAX_HEX_BYTES}; page with \`offset\``,
  }).pipe(Schema.optional),
})

export const Output = Schema.Struct({
  content: Schema.String,
  offset: Schema.Number,
  bytes: Schema.Number,
  size: Schema.Number,
  next: Schema.Number.pipe(Schema.optional),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) => {
  const head = `# ${output.bytes} bytes @${output.offset} of ${output.size} total`
  const tail = output.next === undefined ? "" : `\n# more follows — call read-hex again with offset=${output.next}`
  return `${head}\n${output.content}${tail}`
}

export const metadata = {
  sideEffect: "read",
  description:
    "Hex dump of binary file, 16 bytes per line, `;` comment with offset and ascii. Pages by offset, fine on multi-GB files. Output is valid `write-hex` input. Use instead of `read` for non-text files",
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
                const length = Math.min(Math.max(1, Math.floor(input.length ?? DEFAULT_HEX_BYTES)), MAX_HEX_BYTES)
                const target = yield* mutation.resolve({ path: input.filename })
                yield* access.check({
                  sessionID: context.sessionID,
                  agent: context.agent,
                  need: "read",
                  subjects: [target.canonical],
                  attachments: [...(context.attachmentPaths ?? [])],
                })
                const window = yield* Effect.tryPromise(() => readWindow(target.canonical, offset, length))
                const end = offset + window.bytes.length
                const type = offset === 0 ? detectFileType(window.bytes) : undefined
                const header = type ? `; ${type.format} — ${type.description}\n` : ""
                return {
                  content: header + hexDump(window.bytes, offset),
                  offset,
                  bytes: window.bytes.length,
                  size: window.size,
                  ...(end < window.size ? { next: end } : {}),
                }
              }).pipe(
                Effect.mapError((error) => {
                  if (error instanceof ToolFailure) return error
                  const denial = Access.denialMessage(error)
                  if (denial) return new ToolFailure({ message: denial })
                  return new ToolFailure({
                    message: `Unable to read-hex ${displayPath(input.filename)}: ${error instanceof Error ? error.message : String(error)}`,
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
  name: "tool/read-hex",
  layer,
  deps: [ToolRegistry.node, LocationMutation.node, Access.node],
})
