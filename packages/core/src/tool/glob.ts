export * as GlobTool from "./glob"

import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import path from "path"
import { makeLocationNode } from "../effect/app-node"
import { FileSystem } from "../filesystem"
import { Location } from "../location"
import { LocationMutation } from "../location-mutation"
import { Ripgrep } from "../ripgrep"
import { RelativePath } from "../schema"
import { Access } from "../access"
import { displayPath } from "../util/path"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "glob"

export const Input = Schema.Struct({
  pattern: FileSystem.GlobInput.fields.pattern.annotate({ description: "Glob pattern to match files against" }),
  path: RelativePath.pipe(Schema.optional).annotate({
    description: "Relative directory to search. Defaults to the active Location.",
  }),
  limit: FileSystem.GlobInput.fields.limit.annotate({
    description: "Maximum results to return",
  }),
})

export const Output = Schema.Struct({
  entries: Schema.Array(FileSystem.Entry),
  withheld: Schema.optional(Schema.Number),
  excludedBy: Schema.optional(Schema.String),
})
type ModelOutput = typeof Output.Encoded

export const toModelOutput = (output: ModelOutput) => {
  const lines = output.entries.length === 0 ? ["No files found"] : output.entries.map((item) => displayPath(item.path))
  return lines.join("\n")
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const ripgrep = yield* Ripgrep.Service
    const location = yield* Location.Service
    const access = yield* Access.Service
    const mutation = yield* LocationMutation.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "read",
          outputPreview: "earliest",
          description:
            "Find files by glob pattern within the active Location. Returns concise relative file resources. Use a relative path to narrow the search and limit to bound the result count.",
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [
            {
              type: "text",
              text: toModelOutput({
                ...output,
                entries: output.entries.map((entry) => ({
                  ...entry,
                  path: displayPath(path.resolve(location.directory, entry.path)),
                })),
              }),
            },
          ],
          execute: (input, context) =>
            Effect.gen(function* () {
              const target = yield* mutation.resolve({ path: input.path ?? ".", kind: "directory" })
              yield* access.check({
                sessionID: context.sessionID,
                agent: context.agent,
                need: "read",
                subjects: [target.canonical],
              })
              const cwd = target.canonical
              return yield* ripgrep
                .glob({
                  cwd,
                  pattern: input.pattern,
                  limit: input.limit ?? Number.MAX_SAFE_INTEGER,
                })
                .pipe(
                  Effect.map((result) => ({
                    entries: result.map((entry) =>
                      FileSystem.Entry.make({
                        ...entry,
                        path: RelativePath.make(path.relative(location.directory, path.resolve(cwd, entry.path))),
                      }),
                    ),
                    withheld: 0,
                  })),
                )
            }).pipe(
              Effect.mapError((error) => {
                const denial = Access.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                return new ToolFailure({ message: `Unable to find files matching ${input.pattern}` })
              }),
            ),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/glob",
  layer,
  deps: [ToolRegistry.node, LocationMutation.node, Ripgrep.node, Location.node, Access.node],
})
