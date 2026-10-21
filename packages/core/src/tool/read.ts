export * as ReadTool from "./read"


import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { FileSystem } from "../filesystem"
import { FileObservation } from "../file-observation"
import { Image } from "../image"
import { LocationMutation } from "../location-mutation"
import { PermissionV2 } from "../permission"
import { AbsolutePath } from "../schema"
import { SessionSchema } from "../session/schema"
import { displayPath } from "../util/path"
import { binaryNote } from "./hex"
import { ReadGuidance } from "./read-guidance"
import { ReadToolFileSystem } from "./read-filesystem"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "read"

const SHARED_TAIL =
  "Prefer this over bash cat/head/tail. Continue paged reads with `offset` until complete; never conclude from a partial view. A complete lossless text read returns the observation token `write` needs to replace that existing file; pages accumulate only while its version is unchanged. Binary files give a `read-hex` hint. Relative paths use the current location; absolute paths may read anywhere the host account permits. An observation proves freshness, not write permission."

export const readFailureMessage = (error: unknown, path: string): string => {
  const shownPath = displayPath(path)
  const reason = String((error as { readonly reason?: unknown } | undefined)?.reason ?? "")
  const code = String((error as { readonly code?: unknown } | undefined)?.code ?? "")
  const text = String((error as { readonly message?: unknown } | undefined)?.message ?? "")
  const matches = (pattern: RegExp, ...literals: readonly string[]) =>
    literals.includes(reason) || literals.includes(code) || pattern.test(text)

  if (matches(/\bENOENT\b|\bNotFound\b/, "NotFound", "ENOENT"))
    return (
      `${shownPath} does not exist. If you have not listed this folder yet, list it (\`glob\` or ` +
      `\`bash ls\`) and read one of the names it returns — do not guess or invent a filename.`
    )

  if (matches(/\bEACCES\b|\bEPERM\b|permission denied/i, "PermissionDenied", "EACCES", "EPERM"))
    return (
      `${shownPath} exists but could not be opened: permission denied. Check whether this session is ` +
      `allowed to read that location before trying again — re-reading it will fail the same way.`
    )

  if (matches(/\bEBUSY\b|\bETXTBSY\b|being used by another process/i, "Busy", "EBUSY", "ETXTBSY"))
    return `${shownPath} is locked by another process. Wait a moment and read it again, or continue with another file.`

  if (matches(/\bENOTDIR\b/, "non_directory_ancestor", "ENOTDIR"))
    return (
      `${shownPath} cannot exist: something on the way to it is a file, not a folder. List the folder you ` +
      `meant (\`glob\` or \`bash ls\`) and read a name it returns.`
    )

  if (matches(/\bEISDIR\b/, "EISDIR")) return `${shownPath} is a directory, not a file. List it instead to see what it holds.`

  return (
    `Unable to read ${shownPath}${text ? ` (${text})` : ""}. The cause is not one this tool recognises: ` +
    `check that the path exists by listing its folder, and that this session may read that location.`
  )
}

export const DESCRIPTION =
  "Read a file, LOOK AT an image, page through large UTF-8 text, or list a directory. An image (png/jpeg/gif/webp) arrives as a picture you can see — use it for what a file LOOKS like. " +
  SHARED_TAIL

export const DESCRIPTION_TEXT_ONLY = "Read a file, page through large UTF-8 text, or list a directory. " + SHARED_TAIL

export const heldImageNotice = (path: string, limit: number): string =>
  `[Not opened: ${displayPath(path)}. This model accepts only ${limit} image${limit === 1 ? "" : "s"} per request, and you are already holding ${limit} that you have not described yet. Opening another would push one of them out of this conversation, and it would be gone. FIRST write down what each image you are holding shows — one line each is enough — then read this file again; the pictures you have described survive as your own text even after the pixels go.]`

export const IMAGE_NOTE =
  "Image read successfully. Write one line now saying what it shows, before you read anything else — " +
  "images are dropped from context once this model's per-request limit is reached, and only what you " +
  "wrote down survives. If you are working through several images, describe each as you open it."
const SUPPORTED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"])
const LocationInput = Schema.Struct({
  path: Schema.String,
  offset: ReadToolFileSystem.PageInput.fields.offset.annotate({
    description: "The 1-based directory entry or text line offset to start reading from",
  }),
  limit: ReadToolFileSystem.PageInput.fields.limit.annotate({
    description: "The maximum number of directory entries or text lines to read",
  }),
})
const Input = LocationInput
const Observation = Schema.Struct({
  token: Schema.String,
  coverage: Schema.Literals(["partial", "full"]),
})
const Output = Schema.Union([
  Schema.Struct({ ...FileSystem.Content.fields, observation: Observation.pipe(Schema.optional) }),
  Schema.Struct({ ...ReadToolFileSystem.TextPage.fields, observation: Observation.pipe(Schema.optional) }),
  ReadToolFileSystem.ListPage,
])

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const reader = yield* ReadToolFileSystem.Service
    const mutation = yield* LocationMutation.Service
    const image = yield* Image.Service
    const permission = yield* PermissionV2.Service
    const observations = yield* FileObservation.Service

    yield* tools
      .register({
        [name]: Tool.make({
          sideEffect: "read",
          description:
            DESCRIPTION,
          input: Input,
          output: Output,
          toModelOutput: ({ input, output }) => {
            if (!("encoding" in output) || output.encoding !== "base64" || !SUPPORTED_IMAGE_MIMES.has(output.mime))
              return []
            return [
              { type: "text", text: IMAGE_NOTE },
              { type: "file", data: output.content, mime: output.mime, name: input.path },
            ]
          },
          execute: (input, context) => {
            return Effect.gen(function* () {
              const source = {
                type: "tool" as const,
                messageID: context.assistantMessageID,
                callID: context.toolCallID,
              }
              const target = yield* mutation.resolve({ path: input.path, kind: "directory" })
              const external = target.externalDirectory
              if (external)
                yield* permission.assert({
                  ...LocationMutation.externalDirectoryPermission(external, "read"),
                  sessionID: context.sessionID,
                  agent: context.agent,
                  source,
                })
              const resource = target.resource
              const absolute = AbsolutePath.make(target.canonical)
              const type = yield* reader.inspect(absolute)
              yield* permission.assert({
                action: name,
                resources: [resource],
                save: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source,
              })
              if (type === "directory")
                return yield* reader.list(absolute, { offset: input.offset, limit: input.limit })
              const content = yield* reader.read(absolute, resource, {
                offset: input.offset,
                limit: input.limit,
              })
              const observation = yield* observeText(observations, context.sessionID, target, content)
              if ("encoding" in content && content.encoding === "base64" && SUPPORTED_IMAGE_MIMES.has(content.mime)) {
                const budget = context.imageBudget
                if (budget !== undefined && budget.held >= budget.limit)
                  return {
                    uri: resource,
                    name: input.path,
                    content: heldImageNotice(input.path, budget.limit),
                    encoding: "utf8" as const,
                    mime: "text/plain",
                  }
                return yield* image
                  .normalize(resource, { ...content, encoding: "base64" })
                  .pipe(Effect.catchTag("Image.ResizerUnavailableError", () => Effect.succeed(content)))
              }
              if ("encoding" in content && content.encoding === "base64")
                return yield* Effect.fail(
                  new ReadToolFileSystem.BinaryFileError({
                    resource,
                    note: binaryNote(resource, Math.floor((content.content.length * 3) / 4), undefined),
                  }),
                )
              if (content instanceof ReadToolFileSystem.TextPage) {
                const note = ReadGuidance.forText({
                  text: content.content,
                  truncated: content.truncated,
                  offset: content.offset,
                  ...(content.next === undefined ? {} : { next: content.next }),
                })
                return {
                  ...content,
                  ...(observation ? { observation } : {}),
                  ...(note ? { content: `${content.content}\n\n[read] ${note}` } : {}),
                }
              }
              if (content.encoding === "utf8") {
                const note = ReadGuidance.forText({ text: content.content, truncated: false, offset: 1 })
                return {
                  ...content,
                  ...(observation ? { observation } : {}),
                  ...(note ? { content: `${content.content}\n\n[read] ${note}` } : {}),
                }
              }
              return content
            }).pipe(
              Effect.mapError((error) => {
                const denial = PermissionV2.denialMessage(error)
                if (denial) return new ToolFailure({ message: denial })
                const message =
                  error instanceof FileObservation.ChangedDuringReadError
                    ? "File changed while it was being read. Read it again before relying on its contents."
                    : error instanceof ReadToolFileSystem.BinaryFileError ||
                  error instanceof ReadToolFileSystem.MediaIngestLimitError ||
                  error instanceof Image.DecodeError ||
                  error instanceof Image.SizeError
                    ? error.message
                    :
                      readFailureMessage(error, input.path)
                return new ToolFailure({ message })
              }),
            )
          },
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/read",
  layer,
  deps: [
    ToolRegistry.node,
    ReadToolFileSystem.node,
    LocationMutation.node,
    FileObservation.node,
    Image.node,
    PermissionV2.node,
  ],
})

const observeText = Effect.fn("ReadTool.observeText")(function* (
  observations: FileObservation.Interface,
  sessionID: SessionSchema.ID,
  target: FileObservation.Target,
  content: FileSystem.Content | ReadToolFileSystem.TextPage,
) {
  if (!(content instanceof ReadToolFileSystem.TextPage) && content.encoding !== "utf8") return undefined
  const version = yield* observations.snapshot(target)
  const coverage =
    content instanceof ReadToolFileSystem.TextPage
      ? ReadToolFileSystem.pageCoverage(version.text, content)
      : version.text === content.content
        ? { start: 0, end: version.totalLength, total: version.totalLength, full: true }
        : undefined
  if (!coverage) return yield* new FileObservation.ChangedDuringReadError({ path: target.resource })
  if ("lossless" in coverage && !coverage.lossless) return undefined
  return yield* observations.record({ sessionID, target, version, coverage })
})
