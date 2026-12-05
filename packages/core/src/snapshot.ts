export * as Snapshot from "./snapshot"

import { Directory } from "./util/directory"
import { makeLocationNode } from "./effect/app-node"
import { randomUUID } from "node:crypto"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "path"
import { Context, Effect, Layer, Schema } from "effect"
import { Config } from "./config"
import { File } from "./file"
import { FSUtil } from "./fs-util"
import { Git } from "./git"
import { Global } from "./global"
import { Location } from "./location"
import { AbsolutePath, RelativePath } from "./schema"
import { Hash } from "./util/hash"
import { displayPath } from "./util/path"
import { Log } from "@novaclaw/schema/log"

export const ID = Schema.String.pipe(Schema.brand("Snapshot.ID"))
export type ID = typeof ID.Type

export class Error extends Schema.TaggedErrorClass<Error>()("Snapshot.Error", {
  operation: Schema.Literals(["capture", "files", "diff", "read", "preview", "restore"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const SHADOW_EXCLUDES = [
  "node_modules/",
  ".git/",
  "dist/",
  "build/",
  "out/",
  "target/",
  ".venv/",
  "venv/",
  "__pycache__/",
  ".cache/",
  "*.log",
].join("\n")

export interface CompareInput {
  readonly from: ID
  readonly to: ID
}

export interface DiffInput extends CompareInput {
  readonly context?: number
  readonly paths?: readonly RelativePath[]
}

export interface ReadInput {
  readonly snapshot: ID
  readonly path: RelativePath
}

export interface RestoreInput {
  readonly files: ReadonlyMap<RelativePath, ID>
}

export interface PreviewInput extends RestoreInput {
  readonly context?: number
}

export type CapturePhase = "repository" | Git.CapturePhase
export interface CaptureTiming {
  readonly start: (phase: CapturePhase) => void
  readonly end: (phase: CapturePhase) => void
}

export interface CaptureInput {
  readonly timing?: CaptureTiming
}

export interface Interface {
  readonly capture: (input?: CaptureInput) => Effect.Effect<ID | undefined>

  readonly files: (input: CompareInput) => Effect.Effect<readonly RelativePath[], Error>

  readonly diff: (input: DiffInput) => Effect.Effect<readonly File.Diff[], Error>

  readonly read: (input: ReadInput) => Effect.Effect<{ readonly content: Uint8Array; readonly mime: string }, Error>

  readonly preview: (input: PreviewInput) => Effect.Effect<readonly File.Diff[], Error>

  readonly restore: (input: RestoreInput) => Effect.Effect<void, Error>

  readonly checkout: (snapshot: ID) => Effect.Effect<void, Error>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/Snapshot") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const fs = yield* FSUtil.Service
    const git = yield* Git.Service
    const global = yield* Global.Service
    const location = yield* Location.Service
    const source = yield* git.repo.discover(location.root)
    const worktree = source
      ? AbsolutePath.make(yield* fs.realPath(source.worktree).pipe(Effect.orDie))
      : AbsolutePath.make(location.directory)
    const gitDirectory = AbsolutePath.make(path.join(global.data, "snapshot", location.origin, Hash.fast(worktree)))

    const scope = Effect.fnUntraced(function* () {
      const relative = path.relative(worktree, location.directory)
      if (relative.startsWith("..") || path.isAbsolute(relative))
        return yield* new Error({ operation: "capture", message: "Location is outside the project" })
      return RelativePath.make(relative.replaceAll("\\", "/") || ".")
    })

    const unsafeShadowWorktree =
      path.parse(worktree).root === worktree || path.resolve(worktree) === path.resolve(os.homedir())

    const excludes = () => {
      const lines = [SHADOW_EXCLUDES]
      const dataRelative = path.relative(worktree, global.data)
      if (dataRelative && !dataRelative.startsWith("..") && !path.isAbsolute(dataRelative)) {
        lines.push("/" + dataRelative.replaceAll("\\", "/") + "/")
      }
      return lines.join("\n")
    }

    const writeExcludes = (into: string) =>
      Effect.promise(async () => {
        await Directory.ensure(path.join(into, "info"))
        await fsp.writeFile(path.join(into, "info", "exclude"), excludes())
      })

    const ready = () => new Git.Repository({ worktree, gitDirectory, commonDirectory: gitDirectory })

    const publish = (staging: AbsolutePath) =>
      Effect.promise(async () => {
        await Directory.ensure(path.dirname(gitDirectory))
        const moved = await fsp.rename(staging, gitDirectory).then(
          () => true,
          () => false,
        )
        if (!moved) await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined)
      })

    const repository = Effect.fnUntraced(function* () {
      if (yield* fs.existsSafe(path.join(gitDirectory, "HEAD"))) return ready()
      if (!source && unsafeShadowWorktree)
        return yield* new Error({
          operation: "capture",
          message: `Refusing to shadow-track ${worktree} (filesystem root / home directory)`,
        })
      const staging = AbsolutePath.make(`${gitDirectory}.${randomUUID()}.partial`)
      yield* git.repo
        .create({ worktree, gitDirectory: staging, ...(source ? { seed: source } : {}) })
        .pipe(
          Effect.mapError((cause) => failure("capture", cause)),
          Effect.tapError(() => Effect.promise(() => fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined))),
        )
      yield* writeExcludes(staging)
      yield* publish(staging)
      return ready()
    })

    const enabled = Effect.fnUntraced(function* () {
      if (Config.latest(yield* config.entries(), "snapshots") === false) return false
      if (location.vcs?.type === "git") return true
      return !unsafeShadowWorktree
    })

    const capture = Effect.fn("Snapshot.capture")(function* (input?: CaptureInput) {
      if (!(yield* enabled())) return undefined
      return yield* Effect.gen(function* () {
        input?.timing?.start("repository")
        const repo = yield* repository().pipe(
          Effect.ensuring(Effect.sync(() => input?.timing?.end("repository"))),
        )
        return ID.make(
          yield* git.tree.capture({
            repository: repo,
            scopes: [yield* scope()],
            ignores: source,
            maximumUntrackedFileBytes: 2 * 1024 * 1024,
            timing: input?.timing,
          }),
        )
      }).pipe(
        Effect.catch((cause) =>
          Log.event("snapshot.capture.failed", { "snapshot.cause": Log.fault(cause) }).pipe(Effect.as(undefined)),
        ),
      )
    })

    const compare = Effect.fnUntraced(function* (operation: "files" | "diff", input: CompareInput) {
      const repo = yield* repository().pipe(Effect.mapError((cause) => failure(operation, cause)))
      return { repository: repo, from: Git.TreeID.make(input.from), to: Git.TreeID.make(input.to) }
    })

    const files = Effect.fn("Snapshot.files")(function* (input: CompareInput) {
      const comparison = yield* compare("files", input)
      const files = yield* git.tree.files(comparison).pipe(Effect.mapError((cause) => failure("files", cause)))
      if (!source) return files
      const ignored = yield* git.index
        .ignored({ repository: source, paths: files })
        .pipe(Effect.mapError((cause) => failure("files", cause)))
      return files.filter((file) => !ignored.has(file))
    })

    const diff = Effect.fn("Snapshot.diff")(function* (input: DiffInput) {
      const comparison = yield* compare("diff", input)
      const files = yield* git.tree.files(comparison).pipe(Effect.mapError((cause) => failure("diff", cause)))
      const ignored = source
        ? yield* git.index
            .ignored({ repository: source, paths: files })
            .pipe(Effect.mapError((cause) => failure("diff", cause)))
        : new Set<RelativePath>()
      return yield* git.tree
        .diff({
          ...comparison,
          context: input.context,
          paths: (input.paths ?? files).filter((file) => !ignored.has(file)),
        })
        .pipe(Effect.mapError((cause) => failure("diff", cause)))
    })

    const read = Effect.fn("Snapshot.read")(function* (input: ReadInput) {
      const repo = yield* repository().pipe(Effect.mapError((cause) => failure("read", cause)))
      return {
        content: yield* git.tree
          .read({ repository: repo, tree: Git.TreeID.make(input.snapshot), path: input.path })
          .pipe(Effect.mapError((cause) => failure("read", cause))),
        mime: FSUtil.mimeType(input.path),
      }
    })

    const plan = Effect.fnUntraced(function* (operation: "preview" | "restore", input: RestoreInput) {
      const files = new Map<RelativePath, Git.TreeID>()
      for (const [file, snapshot] of input.files) {
        const absolute = path.resolve(worktree, file)
        if (!FSUtil.contains(worktree, absolute))
          return yield* new Error({ operation, message: `Path escapes the project: ${displayPath(file)}` })
        files.set(file, Git.TreeID.make(snapshot))
      }
      return files
    })

    const preview = Effect.fn("Snapshot.preview")(function* (input: PreviewInput) {
      if (!(yield* enabled())) return yield* new Error({ operation: "preview", message: "Snapshots are disabled" })
      const repo = yield* repository().pipe(Effect.mapError((cause) => failure("preview", cause)))
      const files = yield* plan("preview", input)
      const current = yield* git.tree
        .capture({
          repository: repo,
          scopes: Array.from(files.keys()),
          ignores: source,
          maximumUntrackedFileBytes: 2 * 1024 * 1024,
        })
        .pipe(Effect.mapError((cause) => failure("preview", cause)))
      return yield* git.tree
        .preview({
          repository: repo,
          current,
          files,
          context: input.context,
        })
        .pipe(Effect.mapError((cause) => failure("preview", cause)))
    })

    const restore = Effect.fn("Snapshot.restore")(function* (input: RestoreInput) {
      if (!(yield* enabled())) return yield* new Error({ operation: "restore", message: "Snapshots are disabled" })
      const repo = yield* repository().pipe(Effect.mapError((cause) => failure("restore", cause)))
      yield* git.tree
        .restore({ repository: repo, files: yield* plan("restore", input) })
        .pipe(Effect.mapError((cause) => failure("restore", cause)))
    })

    const checkout = Effect.fn("Snapshot.checkout")(function* (snapshot: ID) {
      const repo = yield* repository().pipe(Effect.mapError((cause) => failure("restore", cause)))
      yield* git.tree
        .checkout({ repository: repo, tree: Git.TreeID.make(snapshot) })
        .pipe(Effect.mapError((cause) => failure("restore", cause)))
    })

    return Service.of({ capture, files, diff, read, preview, restore, checkout })
  }),
)

export const locationLayer = layer.pipe(Layer.provideMerge(Config.locationLayer))

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Config.node, FSUtil.node, Git.node, Global.node, Location.node],
})

export const noopLayer = Layer.succeed(
  Service,
  Service.of({
    capture: () => Effect.succeed(undefined),
    files: () => Effect.succeed([]),
    diff: () => Effect.succeed([]),
    read: () =>
      Effect.fail(
        new Error({
          operation: "read",
          message: "Snapshots are unavailable",
        }),
      ),
    preview: () => Effect.succeed([]),
    restore: () => Effect.void,
    checkout: () => Effect.void,
  }),
)

function failure(operation: Error["operation"], cause: unknown) {
  if (cause instanceof Error && cause.operation === operation) return cause
  return new Error({
    operation,
    message: cause instanceof globalThis.Error ? cause.message : String(cause),
    cause,
  })
}

export type LegacyFileDiff = {
  file?: string
  patch?: string
  patchUnavailableReason?: "binary" | "too_large" | "metadata_only"
  additions: number
  deletions: number
  status?: "added" | "deleted" | "modified"
}
