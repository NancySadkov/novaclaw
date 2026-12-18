export * as WriteTool from "./write"

import { FailureCause } from "./failure-cause"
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
      "File path; relative to active Location; external absolute path needs external_directory approval",
  }),
  content: Schema.String.annotate({ description: "File content" }),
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
            "Create or replace whole file. Replacing an existing file needs a complete `read` of it earlier in this turn; creation does not. Prefer `edit` for smaller changes. Large calls may truncate: build large new file in chunks from first call; never retry truncated whole-file write. Writable: project and scratch folders; elsewhere needs full access",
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
                    sessionID: context.sessionID,
                    target,
                  })
                : undefined
              const content = preserveBom(input.content, current)
              const written = yield* current
                ? files.writeIfObserved({ target, expectedDigest: observedDigest!, content })
                : files.create({ target, content })
              yield* observations.wrote({ sessionID: context.sessionID, messageID: context.assistantMessageID, target })
              return written
            }).pipe(
              Effect.mapError((error) => {
                const denial = Access.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                if (error instanceof FileObservation.InvalidError) {
                  return new ToolFailure({
                    message:
                      error.reason === "partial"
                        ? "Only part of this file was read in this turn. Read the rest of it (page on with offset), then write again, or use edit/apply_patch for a surgical change."
                        : "Whole-file replacement needs a complete read of this exact file earlier in this same turn. Read all of it, then write again, or use edit/apply_patch for a surgical change.",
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
                return new ToolFailure({ message: FailureCause.sentence(`Unable to write ${displayPath(input.path)}`, error) })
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
