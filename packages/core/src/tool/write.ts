export * as WriteTool from "./write"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import fs from "fs/promises"
import { makeLocationNode } from "../effect/app-node"
import { FileMutation } from "../file-mutation"
import { FileObservation } from "../file-observation"
import { LocationMutation } from "../location-mutation"
import { Access } from "../access"
import { displayPath } from "../util/path"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "write"

export const Input = Schema.Struct({
  path: Schema.String.annotate({
    description:
      "File path to write. Relative paths resolve within the active Location. Absolute paths inside that Location are accepted; external absolute paths require external_directory approval.",
  }),
  content: Schema.String.annotate({ description: "Content to write to the file" }),
  observation: Schema.String.pipe(Schema.optional).annotate({
    description: "Opaque token returned by a complete read of this exact file in the current execution attempt",
  }),
})

export const Output = Schema.Struct({
  operation: Schema.Literal("write"),
  target: Schema.String,
  resource: Schema.String,
  existed: Schema.Boolean,
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  `${output.existed ? "Wrote" : "Created"} file successfully: ${output.resource}`


export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const mutation = yield* LocationMutation.Service
    const files = yield* FileMutation.Service
    const access = yield* Access.Service
    const observations = yield* FileObservation.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "idempotent-write",
          description:
            "Create or wholly replace one file. Replacing an existing file requires the observation token from a complete, current `read` of that exact file in this execution attempt; creation does not. Prefer `edit` for smaller changes. Model servers can truncate large calls: build a large NEW file in chunks from the first call and never retry a truncated whole-file write. Relative paths use the active location. You may write in your project folder and your scratch folder; anywhere else needs full access.",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) =>
            Effect.gen(function* () {
              const target = yield* mutation.resolve({ path: input.path, kind: "file", readsContent: false })
              yield* access.check({
                sessionID: context.sessionID,
                agent: context.agent,
                need: "write",
                subjects: [target.canonical],
              })
              const current = yield* Effect.promise(() =>
                fs.readFile(target.canonical).then(
                  (content) => content,
                  (error: NodeJS.ErrnoException) => {
                    if (error.code === "ENOENT") return undefined
                    throw error
                  },
                ),
              )
              const existed = current !== undefined
              const observedDigest = existed
                ? yield* observations.validate({
                    token: input.observation,
                    sessionID: context.sessionID,
                    target,
                  })
                : undefined
              const content = preserveBom(input.content, current)
              return yield* current
                ? files.writeIfObserved({ target, expectedDigest: observedDigest!, content })
                : files.create({ target, content })
            }).pipe(
              Effect.mapError((error) => {
                const denial = Access.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                if (error instanceof FileObservation.InvalidError) {
                  return new ToolFailure({
                    message:
                      "Whole-file replacement needs a complete, current read of this exact file. Read it fully and retry with the returned observation token, or use edit/apply_patch for a surgical change.",
                  })
                }
                if (error instanceof FileMutation.StaleContentError)
                  return new ToolFailure({
                    message:
                      "File changed since the observed version. Read it fully again before replacing it, or use edit/apply_patch for a surgical change.",
                  })
                if (error instanceof FileMutation.TargetExistsError)
                  return new ToolFailure({
                    message: "File appeared while this write was being prepared. Read it before replacing it.",
                  })
                return new ToolFailure({ message: `Unable to write ${displayPath(input.path)}` })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/write",
  layer,
  deps: [ToolRegistry.node, LocationMutation.node, FileMutation.node, FileObservation.node, Access.node],
})

function preserveBom(content: string, current: Uint8Array | undefined) {
  const stripped = content.replace(/^\uFEFF+/, "")
  const needsBom = stripped.length !== content.length || Boolean(current && hasUtf8Bom(current))
  return needsBom ? `\uFEFF${stripped}` : stripped
}

function hasUtf8Bom(content: Uint8Array) {
  return content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf
}
