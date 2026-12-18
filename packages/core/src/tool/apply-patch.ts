export * as ApplyPatchTool from "./apply-patch"

import { FailureCause } from "./failure-cause"
import { ToolFailure } from "@novaclaw/llm"
import { FileDiff } from "@novaclaw/schema/file-diff"
import { createTwoFilesPatch, diffLines } from "diff"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { FileMutation } from "../file-mutation"
import { FileObservation } from "../file-observation"
import { FSUtil } from "../fs-util"
import { LocationMutation } from "../location-mutation"
import { Patch } from "../patch"
import { Access } from "../access"
import { displayPath } from "../util/path"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "apply_patch"

const PATCH_FORMAT_HELP =
  'Format: "*** Begin Patch", hunks like "*** Add File: path" with "+" lines, "*** End Patch". Small new file: use `write`'

export const Input = Schema.Struct({
  patchText: Schema.String.annotate({
    description: `Full patch text. ${PATCH_FORMAT_HELP}`,
  }),
})

export const Applied = Schema.Struct({
  type: Schema.Literals(["add", "update", "delete"]),
  resource: Schema.String,
  target: Schema.String,
})

export const Output = Schema.Struct({
  applied: Schema.Array(Applied),
  files: Schema.Array(FileDiff.Info),
})
export type Output = typeof Output.Type

export const toModelOutput = (output: Output) =>
  [
    "Applied patch sequentially:",
    ...output.applied.map(
      (item) => `${item.type === "add" ? "A" : item.type === "delete" ? "D" : "M"} ${displayPath(item.resource)}`,
    ),
  ].join("\n")

type Prepared =
  | (Extract<Patch.Hunk, { readonly type: "add" | "delete" }> & {
      readonly target: LocationMutation.Target
      readonly before: string
      readonly after: string
    })
  | (Extract<Patch.Hunk, { readonly type: "update" }> & {
      readonly target: LocationMutation.Target
      readonly source: Uint8Array
      readonly content: string
      readonly before: string
      readonly after: string
    })

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const mutation = yield* LocationMutation.Service
    const files = yield* FileMutation.Service
    const observations = yield* FileObservation.Service
    const fs = yield* FSUtil.Service
    const access = yield* Access.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "idempotent-write",
          description: `Apply one patch of add, update, delete file operations. ${PATCH_FORMAT_HELP}. Sequential, no rollback: on failure earlier operations stay applied and are reported. No moves`,
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => [{ type: "text", text: toModelOutput(output) }],
          execute: (input, context) => {
            const applied: Array<typeof Applied.Type> = []
            const fail = (path: string, error: unknown) => {
              const prefix =
                applied.length === 0
                  ? `Unable to apply patch at ${displayPath(path)}`
                  : `Patch partially applied before failing at ${displayPath(path)}. Applied: ${applied.map((item) => displayPath(item.resource)).join(", ")}`
              return new ToolFailure({ message: FailureCause.sentence(prefix, error) })
            }
            return Effect.gen(function* () {
              if (!input.patchText.trim()) return yield* new ToolFailure({ message: "patchText is required" })
              const hunks = yield* Effect.try({
                try: () => Patch.parse(input.patchText),
                catch: (cause) =>
                  new ToolFailure({
                    message: `apply_patch verification failed: ${String(cause)}. ${PATCH_FORMAT_HELP} Do not retry the same malformed patch.`,
                  }),
              })
              if (hunks.length === 0) return yield* new ToolFailure({ message: "patch rejected: empty patch" })
              const move = hunks.find((hunk) => hunk.type === "update" && hunk.movePath !== undefined)
              if (move) return yield* new ToolFailure({ message: "apply_patch moves are not supported yet" })

              const targets: Array<{ readonly hunk: Patch.Hunk; readonly target: LocationMutation.Target }> = []
              for (const hunk of hunks)
                targets.push({ hunk, target: yield* mutation.resolve({ path: hunk.path, kind: "file" }) })
              yield* access.check({
                sessionID: context.sessionID,
                agent: context.agent,
                need: "write",
                subjects: [...new Set(targets.map(({ target }) => target.canonical))],
              })

              const prepared: Prepared[] = []
              for (const { hunk, target } of targets) {
                yield* Effect.gen(function* () {
                  if (hunk.type === "add") {
                    prepared.push({
                      ...hunk,
                      target,
                      before: "",
                      after:
                        hunk.contents.endsWith("\n") || hunk.contents === "" ? hunk.contents : `${hunk.contents}\n`,
                    })
                    return
                  }
                  if ((yield* fs.stat(target.canonical)).type !== "File") yield* fail(hunk.path, new Error(`${displayPath(hunk.path)} is not a file`))
                  const source = yield* fs.readFile(target.canonical)
                  const original = new TextDecoder("utf-8", { ignoreBOM: true }).decode(source)
                  const before = original.replace(/^\uFEFF/, "")
                  if (hunk.type === "delete") {
                    prepared.push({ ...hunk, target, before, after: "" })
                    return
                  }
                  const update = Patch.derive(hunk.path, hunk.chunks, original)
                  prepared.push({
                    ...hunk,
                    target,
                    source,
                    content: Patch.joinBom(update.content, update.bom),
                    before,
                    after: update.content,
                  })
                }).pipe(Effect.mapError((error) => fail(hunk.path, error)))
              }

              const patchFiles = prepared.map(patchFile)
              yield* Effect.forEach(
                prepared,
                (change) =>
                  Effect.gen(function* () {
                    if (change.type === "add") {
                      const result = yield* files.create({
                        target: change.target,
                        content:
                          change.contents.endsWith("\n") || change.contents === ""
                            ? change.contents
                            : `${change.contents}\n`,
                      })
                      applied.push({ type: change.type, resource: result.resource, target: result.target })
                      return
                    }
                    if (change.type === "delete") {
                      const result = yield* files.remove({ target: change.target })
                      applied.push({ type: change.type, resource: result.resource, target: result.target })
                      return
                    }
                    const result = yield* files.writeIfUnchanged({
                      target: change.target,
                      expected: change.source,
                      content: change.content,
                    })
                    applied.push({ type: change.type, resource: result.resource, target: result.target })
                  }).pipe(
                    Effect.tap(() => observations.wrote({ sessionID: context.sessionID, messageID: context.assistantMessageID, target: change.target })),
                    Effect.mapError((error) => fail(change.path, error)),
                  ),
                { discard: true },
              )
              return { applied, files: patchFiles }
            }).pipe(
              Effect.mapError((error) => {
                if (error instanceof ToolFailure) return error
                const denial = Access.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                return fail("patch", error)
              }),
            )
          },
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/apply-patch",
  layer,
  deps: [ToolRegistry.node, LocationMutation.node, FileMutation.node, FileObservation.node, FSUtil.node, Access.node],
})

function patchFile(change: Prepared): typeof FileDiff.Info.Type {
  const counts = diffLines(change.before, change.after).reduce(
    (result, item) => ({
      additions: result.additions + (item.added ? (item.count ?? 0) : 0),
      deletions: result.deletions + (item.removed ? (item.count ?? 0) : 0),
    }),
    { additions: 0, deletions: 0 },
  )
  return {
    file: change.target.resource,
    patch: createTwoFilesPatch(change.target.resource, change.target.resource, change.before, change.after),
    status: change.type === "add" ? "added" : change.type === "delete" ? "deleted" : "modified",
    ...counts,
  }
}
