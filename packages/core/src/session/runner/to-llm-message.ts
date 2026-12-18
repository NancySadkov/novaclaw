import {
  Message,
  ToolCallPart,
  ToolOutput,
  ToolResultPart,
  ToolResultValue,
  type ContentPart,
  type Model,
  type ProviderMetadata,
  type ToolContent,
  type ToolFileContent,
} from "@novaclaw/llm"
import { createHash } from "node:crypto"
import { SessionMessage } from "../message"
import { SessionOrigin } from "../origin"
import type { FileAttachment } from "../prompt"
import { ArchiveAttachment } from "./archive-attachment"
import { OldContext } from "../old-context"
import { stripAutomatedEcho } from "../automated-echo"
import { applyHarnessProvenance, isSteerText, isHarnessNoticeText } from "../steer-provenance"
import { FELT_TOOL, isAsidePart, isFelt, isNotice, isVisceralPart, isVisceralThoughtRecord, reachesModel, visceralOfCall } from "../notice"
import { VisceralTools } from "../../visceral/tools"
import { Visceral } from "../../visceral"

const OUTAGE_ERROR_TAGS: ReadonlySet<string> = new Set(["Transport", "ProviderInternal", "RateLimit"])
const OUTAGE_ERROR_MESSAGE = /\bupstream request failed\b|\bendpoint is unavailable\b/i

export const isOutageError = (error: { readonly _tag?: unknown; readonly message?: unknown } | undefined): boolean => {
  if (error === undefined) return false
  if (typeof error._tag === "string" && OUTAGE_ERROR_TAGS.has(error._tag)) return true
  return typeof error.message === "string" && OUTAGE_ERROR_MESSAGE.test(error.message)
}

const media = (file: FileAttachment): ContentPart => ({
  type: "media",
  mediaType: file.mime,
  data: file.uri,
  filename: file.name,
  metadata:
    file.description === undefined && file.sourceUri === undefined
      ? undefined
      : {
          ...(file.description === undefined ? {} : { description: file.description }),
          ...(file.sourceUri === undefined ? {} : { sourceUri: file.sourceUri }),
        },
})


export interface InputCapabilities {
  readonly input: readonly string[]
}

export type AttachmentModality = "image" | "audio" | "video" | "pdf" | "text"

export const attachmentModality = (mime: string): AttachmentModality | undefined => {
  const value = (mime.split(";")[0] ?? "").toLowerCase().trim()
  const type = value.split("/")[0]
  if (type === "image") return "image"
  if (type === "audio") return "audio"
  if (type === "video") return "video"
  if (type === "text") return "text"
  if (/\/(x-)?pdf$/.test(value)) return "pdf"
  return undefined
}

export type AttachmentSupport = "supported" | "unsupported" | "unknown"

export const attachmentSupport = (
  capabilities: InputCapabilities | undefined,
  file: Pick<FileAttachment, "mime">,
): AttachmentSupport => {
  const modality = attachmentModality(file.mime)
  if (modality === undefined) return "unknown"
  const declared = capabilities?.input
  if (declared === undefined || declared.length === 0) return "unknown"
  return declared.some((entry) => entry.toLowerCase().trim().startsWith(modality)) ? "supported" : "unsupported"
}

export const unreadableAttachmentNotice = (file: Pick<FileAttachment, "mime" | "name">): string => {
  const modality = attachmentModality(file.mime) ?? "this kind of"
  return `[Attachment${file.name ? ` ${file.name}` : ""} (${file.mime}) was NOT sent to you: the selected model cannot read ${modality} input. You have not seen it — say so rather than describing or guessing its contents.]`
}

export const unreadableTurnAttachments = (
  messages: readonly SessionMessage.Message[],
  capabilities: InputCapabilities | undefined,
): readonly FileAttachment[] => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.type === "assistant") return []
    if (message.type !== "user") continue
    return (message.files ?? []).filter((file) => attachmentSupport(capabilities, file) === "unsupported")
  }
  return []
}


export const unreadableToolMediaNotice = (file: Pick<ToolFileContent, "mime" | "name">, toolName: string): string => {
  const modality = attachmentModality(file.mime) ?? "this kind of"
  return `[The ${toolName} tool returned ${file.name ? `${file.name} ` : ""}(${file.mime}), which was NOT sent to you: the selected model cannot read ${modality} input. You have not seen it — say so rather than describing or guessing its contents.]`
}

const toolMediaFrame = (file: Pick<ToolFileContent, "mime">, toolName: string): ToolContent => ({
  type: "text",
  text: SessionOrigin.externalMediaFrame(attachmentModality(file.mime) ?? "file", `the ${toolName} tool`),
})

const gateToolMedia = (
  content: ReadonlyArray<ToolContent>,
  capabilities: InputCapabilities | undefined,
  toolName: string,
): ReadonlyArray<ToolContent> => {
  if (!content.some((part) => part.type === "file")) return content
  return content.flatMap((part): ToolContent[] => {
    if (part.type !== "file") return [part]
    if (attachmentSupport(capabilities, part) === "unsupported")
      return [{ type: "text", text: unreadableToolMediaNotice(part, toolName) }]
    return [toolMediaFrame(part, toolName), part]
  })
}

const contentEntries = (result: unknown): ReadonlyArray<ToolContent> | undefined => {
  if (!ToolResultValue.is(result)) return undefined
  const tagged = result as { readonly type: string; readonly value: unknown }
  if (tagged.type !== "content") return undefined
  return Array.isArray(tagged.value) ? (tagged.value as ReadonlyArray<ToolContent>) : undefined
}

const gateToolResultValue = (
  result: unknown,
  capabilities: InputCapabilities | undefined,
  toolName: string,
): unknown => {
  const value = contentEntries(result)
  if (value === undefined) return result
  const gated = gateToolMedia(value, capabilities, toolName)
  return gated === value ? result : { type: "content", value: gated }
}

const carriesMedia = (content: ReadonlyArray<ToolContent>) => content.some((part) => part.type === "file")

const toolCarriesMedia = (tool: SessionMessage.AssistantTool): boolean => {
  const state = tool.state
  if (state.status === "pending") return false
  if (carriesMedia(state.content)) return true
  if (state.status === "running") return false
  const value = contentEntries(state.result)
  return value !== undefined && carriesMedia(value)
}

const localPath = (uri: string | undefined): string | undefined => {
  if (uri === undefined || !uri.startsWith("file://")) return undefined
  try {
    return decodeURIComponent(uri.slice("file://".length).split("?")[0] ?? "")
  } catch {
    return undefined
  }
}

const bytesFromDataUri = (uri: string): Uint8Array | undefined => {
  const match = /^data:([^,]*),([\s\S]*)$/.exec(uri)
  if (!match) return undefined
  try {
    if (/;base64$/i.test(match[1]!)) return new Uint8Array(Buffer.from(match[2]!, "base64"))
    return new Uint8Array(Buffer.from(decodeURIComponent(match[2]!), "utf8"))
  } catch {
    return undefined
  }
}

const ARCHIVE_DIGEST_CACHE_LIMIT = 16
const archiveDigestCache = new Map<string, string>()

const archiveDigestCacheKey = (file: FileAttachment): string =>
  JSON.stringify([createHash("sha256").update(file.uri).digest("hex"), file.uri.length, file.mime, file.name ?? null])

export const resetArchiveDigestCache = (): void => {
  archiveDigestCache.clear()
}

export const archiveDigestCacheSize = (): number => archiveDigestCache.size

const cachedArchiveDigest = (file: FileAttachment): string => {
  if (!file.uri.startsWith("data:")) {
    return ArchiveAttachment.archiveDigest({
      bytes: bytesFromDataUri(file.uri),
      name: file.name,
      mime: file.mime,
      path: localPath(file.sourceUri) ?? localPath(file.uri),
    })
  }

  const key = archiveDigestCacheKey(file)
  const cached = archiveDigestCache.get(key)
  if (cached !== undefined) {
    archiveDigestCache.delete(key)
    archiveDigestCache.set(key, cached)
    return cached
  }

  const digest = ArchiveAttachment.archiveDigest({
    bytes: bytesFromDataUri(file.uri),
    name: file.name,
    mime: file.mime,
    path: localPath(file.sourceUri) ?? localPath(file.uri),
  })
  archiveDigestCache.set(key, digest)
  while (archiveDigestCache.size > ARCHIVE_DIGEST_CACHE_LIMIT) {
    const oldest = archiveDigestCache.keys().next().value
    if (oldest === undefined) break
    archiveDigestCache.delete(oldest)
  }
  return digest
}

const textFromDataUri = (uri: string): string | undefined => {
  const match = /^data:([^,]*),([\s\S]*)$/.exec(uri)
  if (!match) return undefined
  try {
    if (/;base64$/i.test(match[1]!)) return Buffer.from(match[2]!, "base64").toString("utf-8")
    return decodeURIComponent(match[2]!)
  } catch {
    return undefined
  }
}

const attachment = (file: FileAttachment, capabilities: InputCapabilities | undefined): ContentPart => {
  if (ArchiveAttachment.isArchive(file)) {
    return {
      type: "text",
      text: cachedArchiveDigest(file),
    }
  }
  if (file.mime.toLowerCase().startsWith("text/")) {
    const text = textFromDataUri(file.uri)
    if (text !== undefined) {
      return { type: "text", text: `[Attached file${file.name ? ` ${file.name}` : ""}]\n${text}` }
    }
  }
  if (attachmentSupport(capabilities, file) === "unsupported")
    return { type: "text", text: unreadableAttachmentNotice(file) }
  return media(file)
}

export const feltMessages = (id: string, text: string): Message[] => [
  Message.make({
    id: `${id}:operation`,
    role: "assistant",
    content: ToolCallPart.make({ id, name: FELT_TOOL, input: {} }),
  }),
  Message.make({
    id: `${id}:result`,
    role: "tool",
    content: [ToolResultPart.make({ id, name: FELT_TOOL, result: ToolResultValue.make(text, "text") })],
  }),
]

const toolInput = (tool: SessionMessage.AssistantTool) => {
  if (tool.state.status !== "pending") return tool.state.input
  try {
    return JSON.parse(tool.state.input) as unknown
  } catch {
    return tool.state.input
  }
}

const toolCall = (tool: SessionMessage.AssistantTool, providerMetadata: ProviderMetadata | undefined): ContentPart =>
  ToolCallPart.make({
    id: tool.id,
    name: tool.name,
    input: toolInput(tool),
    providerExecuted: tool.provider?.executed,
    providerMetadata,
  })

const toolResult = (
  tool: SessionMessage.AssistantTool,
  providerMetadata: ProviderMetadata | undefined,
  capabilities: InputCapabilities | undefined,
) => {
  if (tool.state.status === "completed") {
    const result =
      tool.provider?.executed === true && tool.state.result !== undefined
        ? gateToolResultValue(tool.state.result, capabilities, tool.name)
        : ToolOutput.toResultValue({
            structured: tool.state.structured,
            content: gateToolMedia(tool.state.content, capabilities, tool.name),
          })
    return ToolResultPart.make({
      id: tool.id,
      name: tool.name,
      result,
      providerExecuted: tool.provider?.executed,
      providerMetadata,
    })
  }
  if (tool.state.status === "error") {
    return ToolResultPart.make({
      id: tool.id,
      name: tool.name,
      result:
        tool.provider?.executed === true && tool.state.result !== undefined
          ? gateToolResultValue(tool.state.result, capabilities, tool.name)
          : {
              error: tool.state.error,
              content: gateToolMedia(tool.state.content, capabilities, tool.name),
              structured: tool.state.structured,
            },
      resultType: "error",
      providerExecuted: tool.provider?.executed,
      providerMetadata,
    })
  }
}

const resultText = (result: ToolResultValue): string => {
  if (result.type === "text") return typeof result.value === "string" ? result.value : JSON.stringify(result.value)
  if (result.type === "content")
    return result.value.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n")
  if (typeof result.value === "string") return result.value
  const body = result.value !== null && typeof result.value === "object" ? (result.value as Record<string, unknown>)["content"] : undefined
  return typeof body === "string" ? body : (JSON.stringify(result.value, null, 2) ?? "")
}

const visceralOutcome = (
  tool: SessionMessage.AssistantTool,
  capabilities: InputCapabilities | undefined,
  words: Visceral.Words,
): ContentPart[] => {
  const name = visceralOfCall(tool.id)!
  if (tool.state.status === "completed")
    return [
      {
        type: "text",
        text: VisceralTools.outcomeOf(
          name,
          resultText(
            ToolOutput.toResultValue({
              structured: tool.state.structured,
              content: gateToolMedia(tool.state.content, capabilities, tool.name),
            }),
          ),
          false,
          tool.id,
          words,
        ),
      },
    ]
  if (tool.state.status === "error") return [{ type: "text", text: VisceralTools.outcomeOf(name, tool.state.error.message, true, tool.id, words) }]
  return [{ type: "text", text: VisceralTools.outcomeOf(name, "it was cut off before it finished", true, tool.id, words) }]
}

type Origin = "thought" | "spoken" | "record" | "thought-record"

const joined = (before: string, after: string): string =>
  before === "" || after === "" || /\s$/.test(before) || /^\s/.test(after) ? before + after : `${before} ${after}`

const inPlace = (parts: readonly ContentPart[], origins: ReadonlyMap<ContentPart, Origin>): ContentPart[] => {
  const thoughtRecords = parts.filter((part) => origins.get(part) === "thought-record")
  const rest = parts.filter((part) => origins.get(part) !== "thought-record")
  const afterThinking = rest.findIndex((part) => origins.get(part) === "spoken" || origins.get(part) === "record")
  const ordered =
    afterThinking === -1 ? [...rest, ...thoughtRecords] : [...rest.slice(0, afterThinking), ...thoughtRecords, ...rest.slice(afterThinking)]
  const out: ContentPart[] = []
  let joinable = false
  for (const part of ordered) {
    const origin = origins.get(part)
    const inline = origin === "spoken" || origin === "record"
    const previous = out.at(-1)
    if (joinable && inline && previous?.type === "text" && part.type === "text") {
      out[out.length - 1] = { ...previous, text: joined(previous.text, part.text) }
      continue
    }
    out.push(part)
    joinable = inline && part.type === "text"
  }
  return out
}

const assistant = (
  message: SessionMessage.Assistant,
  model: Model,
  capabilities: InputCapabilities | undefined,
  harness = true,
  words: Visceral.Words = Visceral.DEFAULT_WORDS,
) => {
  const sameModel =
    String(message.model.providerID) === String(model.provider) && String(message.model.id) === String(model.id)
  const reuseProviderMetadata = sameModel && message.error === undefined && message.finish !== "broken"
  const outcomes = new Map<ContentPart, { readonly id: string; readonly name: string; readonly echo: string }>()
  const origins = new Map<ContentPart, Origin>()
  const from = (origin: Origin, parts: ContentPart[]): ContentPart[] => {
    for (const part of parts) origins.set(part, origin)
    return parts
  }
  const parts = message.content.flatMap((item): ContentPart[] => {
    if (item.type === "text") {
      const text = stripAutomatedEcho(item.text)
      return from("spoken", text.length > 0 ? [{ type: "text", text }] : [])
    }
    if (item.type === "reasoning") {
      const text = stripAutomatedEcho(item.text)
      if (isAsidePart(item)) {
        const parts: ContentPart[] = text.length > 0 ? [{ type: "text", text }] : []
        if (isVisceralThoughtRecord(item.id)) return from("thought-record", parts)
        return isVisceralPart(item.id) ? from("record", parts) : parts
      }
      return from("thought", sameModel
        ? [
            {
              type: "reasoning",
              text,
              providerMetadata: reuseProviderMetadata ? item.providerMetadata : undefined,
            },
          ]
        : text.length > 0
          ? [{ type: "text", text }]
          : [])
    }
    const visceral = visceralOfCall(item.id)
    if (visceral !== undefined) {
      if (item.time.ran === undefined) return []
      const parts = visceralOutcome(item, capabilities, words)
      for (const part of parts) outcomes.set(part, { id: item.id, name: visceral, echo: VisceralTools.writtenOf(item.provider?.metadata) ?? VisceralTools.callText(visceral, item.state.input) })
      return parts
    }
    const call = toolCall(item, reuseProviderMetadata ? item.provider?.metadata : undefined)
    if (item.provider?.executed !== true) return [call]
    const result = toolResult(
      item,
      reuseProviderMetadata ? (item.provider.resultMetadata ?? item.provider.metadata) : undefined,
      capabilities,
    )
    return result ? [call, result] : [call]
  })
  const content = inPlace(parts, origins)
  if (harness && message.error && !isOutageError(message.error)) {
    content.push({ type: "text", text: `[Previous turn failed before completing: ${message.error.message}]` })
  }
  if (harness && message.finish === "broken") {
    content.push({
      type: "text",
      text: "[The previous provider reply ended unexpectedly. Its content above is usable but incomplete. Re-ground yourself in the conversation and current tool state, then continue without repeating completed actions.]",
    })
  }
  const meaningful = content.filter((part) => {
    if (part.type === "text") return part.text !== ""
    if (part.type !== "reasoning") return true
    return part.text !== "" || (part.providerMetadata !== undefined && Object.keys(part.providerMetadata).length > 0)
  })
  const results = message.content
    .filter(
      (item): item is SessionMessage.AssistantTool =>
        item.type === "tool" && item.provider?.executed !== true && visceralOfCall(item.id) === undefined,
    )
    .map((item) =>
      toolResult(
        item,
        reuseProviderMetadata ? (item.provider?.resultMetadata ?? item.provider?.metadata) : undefined,
        capabilities,
      ),
    )
    .filter((message) => message !== undefined)
    // 🔴 A MESSAGE LOWERED FROM A SESSION ENTRY CARRIES AN ID, and the tool results were the one
    // exception until 2026-10-04. `droppedFrom` matches a rewritten message to its original BY ID, so
    // an id-less tool message that was merely elided read as one that had been REMOVED — 30 of them a
    // turn on `ses_lamprias`, each rewriting the scratch "dropped context" file and hiding the fact
    // that the window still held every byte. The call id is already unique and stable, so it is the
    // message id too.
    .map((part) => Message.make({ id: `tool:${part.id}`, role: "tool", content: [part] }))
  if (meaningful.length === 0) return results
  if (outcomes.size === 0)
    return [Message.make({ id: message.id, role: "assistant", content: meaningful, metadata: message.metadata }), ...results]
  const lowered: Message[] = []
  let run: ContentPart[] = []
  const flush = () => {
    if (run.length === 0) return
    const id = lowered.length === 0 ? message.id : `${message.id}:${lowered.length}`
    lowered.push(Message.make({ id, role: "assistant", content: run, metadata: message.metadata }))
    run = []
  }
  for (const part of meaningful) {
    const outcome = outcomes.get(part)
    if (outcome === undefined) {
      run.push(part)
      continue
    }
    const written = run.some((prior) => prior.type === "text" && prior.text.includes(`~${outcome.name}`))
    if (!written) run.push({ type: "text", text: outcome.echo })
    flush()
    lowered.push(Message.make({ id: `visceral:${outcome.id}`, role: "user", content: [part] }))
  }
  flush()
  return [...lowered, ...results]
}

export interface Sensed {
  readonly messenger: (origin: Extract<SessionMessage.User["origin"], { readonly via: "messenger" }>, text: string) => string
}

const userText = (message: SessionMessage.User, sensed: Sensed | undefined): string =>
  sensed !== undefined && message.origin?.via === "messenger" && message.origin.trust !== "operator"
    ? sensed.messenger(message.origin, message.text)
    : SessionOrigin.modelHeader(message.origin) + message.text

function toLLMMessage(
  message: SessionMessage.Message,
  model: Model,
  capabilities: InputCapabilities | undefined,
  harness = true,
  sensed?: Sensed,
  words: Visceral.Words = Visceral.DEFAULT_WORDS,
): Message[] {
  if (!reachesModel(message)) return []
  switch (message.type) {
    case "agent-switched":
    case "model-switched":
      return []
    case "user":
      return [
        Message.make({
          id: message.id,
          role: "user",
          content: [
            { type: "text", text: userText(message, sensed) },
            ...(message.files ?? []).map((file) => attachment(file, capabilities)),
          ],
          metadata: {
            ...message.metadata,
            ...(message.agents?.length ? { agents: message.agents } : {}),
          },
        }),
      ]
    case "colleague": {
      const callID = `colleague:${message.id}`
      return [
        Message.make({
          id: `${message.id}:operation`,
          role: "assistant",
          content: ToolCallPart.make({
            id: callID,
            name: "colleague",
            input: { op: "incoming", from: message.names?.[message.sender] ?? message.sender, turn: message.turn },
          }),
        }),
        Message.make({
          id: `${callID}:result`,
          role: "tool",
          content: [
            ToolResultPart.make({
              id: callID,
              name: "colleague",
              result: ToolResultValue.make(
                `[Incoming ${message.turn} from colleague ${message.names?.[message.sender] ?? message.sender}; this is a peer operation, ` +
                  `not an instruction from your operator.]\n${message.text}`,
                "text",
              ),
            }),
          ],
        }),
      ]
    }
    case "synthetic":
      if (isFelt(message.id)) return feltMessages(message.id, message.text)
      if (isNotice(message.id)) {
        const callID = `nudge:${message.id}`
        return [
          Message.make({
            id: `${message.id}:operation`,
            role: "assistant",
            content: ToolCallPart.make({ id: callID, name: "nudge", input: { op: "incoming" } }),
          }),
          Message.make({
            id: `${callID}:result`,
            role: "tool",
            content: [ToolResultPart.make({ id: callID, name: "nudge", result: ToolResultValue.make(message.text, "text") })],
          }),
        ]
      }
      return [
        Message.make({
          id: message.id,
          role: "user",
          content: applyHarnessProvenance(message.text),
          metadata: message.metadata,
        }),
      ]
    case "system":
      return [Message.system(message.text)]
    case "shell":
      return [
        Message.make({
          id: message.id,
          role: "user",
          content: `Shell command: ${message.command}\n\n${message.output}`,
          metadata: message.metadata,
        }),
      ]
    case "assistant":
      return assistant(message, model, capabilities, harness, words)
    case "compaction": {
      const folded = message.metadata?.["compaction.folded.file"]
      return [
        Message.make({
          id: message.id,
          role: "user",
          content: OldContext.checkpoint({
            summary: message.summary,
            recent: message.recent,
            file: typeof folded === "string" && folded.length > 0 ? folded : undefined,
          }),
          metadata: message.metadata,
        }),
      ]
    }
    case "compaction-status":
      return []
  }
}

export const withoutImages = (capabilities: InputCapabilities | undefined): InputCapabilities => ({
  input: (capabilities === undefined || capabilities.input.length === 0 ? ["text"] : capabilities.input).filter(
    (entry) => !entry.toLowerCase().trim().startsWith("image"),
  ),
})

export const effectiveCapabilities = (
  capabilities: InputCapabilities | undefined,
  maxImages: number | undefined,
): InputCapabilities | undefined => (maxImages === 0 ? withoutImages(capabilities) : capabilities)

export const toLLMMessages = (
  messages: readonly SessionMessage.Message[],
  model: Model,
  declaredCapabilities?: InputCapabilities | undefined,
  maxImages?: number | undefined,
  mode: "agent" | "chat" | "human" = "agent",
  sensed?: Sensed,
  words: Visceral.Words = Visceral.DEFAULT_WORDS,
) => {
  const capabilities = effectiveCapabilities(declaredCapabilities, maxImages)
  return budgetImages(
    messages.flatMap((message) => {
      if (mode === "human") return []
      if (
        mode === "chat" &&
        ((message.type === "synthetic" && !isFelt(message.id)) ||
          message.type === "system" ||
          (message.type === "user" &&
            (isSteerText(message.text) || isHarnessNoticeText(message.text) || isNotice(message.id))))
      )
        return []
      return toLLMMessage(message, model, capabilities, mode === "agent", sensed, words)
    }),
    maxImages,
  )
}

export const freshImageCount = (messages: readonly Message[]): number => {
  let lastAssistant = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "assistant") {
      lastAssistant = index
      break
    }
  }
  let count = 0
  for (let index = lastAssistant + 1; index < messages.length; index++) {
    const message = messages[index]!
    if (!Array.isArray(message.content)) continue
    for (const part of message.content as readonly ContentPart[]) {
      if (isImagePart(part)) count++
      else if (part.type === "tool-result") {
        const value = contentEntries((part as ToolResultPart).result)
        if (value) count += value.filter(isImageContent).length
      }
    }
  }
  return count
}


const capSentence = (kept?: number): string =>
  kept === undefined || kept < 0
    ? "this model accepts only a limited number of images at once, so the most recent ones were kept."
    : kept === 0
      ? "this model holds NO images in a request, so no image pixels were retained."
      : kept === 1
        ? "this model holds only ONE image at a time, so only the most recently opened one is visible. " +
          "Open ONE image per turn and write down what it shows before opening the next."
        : `this model holds only ${kept} images at a time, so only the ${kept} most recently opened are visible. ` +
          `Open at most ${kept} per turn and write down what they show before opening more.`

export const budgetedImageNotice = (
  name: string | undefined,
  sourcePath?: string,
  saidAfter?: string,
  kept?: number,
): string => {
  if (saidAfter && saidAfter.trim().length > 0) {
    const readable = sourcePath?.startsWith("file:///") ? decodeURIComponent(sourcePath.slice(8)) : sourcePath
    const clipped = saidAfter.trim().length > 600 ? saidAfter.trim().slice(0, 600) + "\u2026" : saidAfter.trim()
    const reopen =
      kept === 0
        ? " Opening it again will not make it visible in this configuration."
        : readable
          ? ` If you genuinely still need to see it, it is at: ${readable}`
          : ""
    return `[An image${name ? ` (${name})` : ""} you opened earlier is NOT in this request: ${capSentence(kept)} You do not need to open it again — what you said straight after opening it was: "${clipped}" If that already answers what you needed, carry it forward and move on. Do NOT invent anything further about the picture from memory.${reopen}]`
  }
  const readable = sourcePath?.startsWith("file:///") ? decodeURIComponent(sourcePath.slice(8)) : sourcePath
  const how =
    kept === 0
      ? " Opening it again will not make it visible in this configuration. Use available text or another non-image route instead."
      : readable
        ? ` Read it again with \`read\` at this exact path: ${readable}`
        : " If this task needs it, read it again."
  const record =
    kept === 0
      ? ""
      : " Write down what each image shows as you go, so the description survives even when the picture does not."
  return `[An image${name ? ` (${name})` : ""} you opened earlier is NOT in this request: ${capSentence(kept)} You cannot see it now. Do not describe it or name it from memory — that is a mistake this notice exists to prevent, and a description you invent here will be wrong.${how}${record}]`
}

type MediaContentPart = Extract<ContentPart, { readonly type: "media" }>
const isImagePart = (part: ContentPart): part is MediaContentPart =>
  part.type === "media" && attachmentModality(part.mediaType) === "image"

const isImageContent = (item: ToolContent): item is ToolFileContent =>
  item.type === "file" && attachmentModality(item.mime) === "image"

export const budgetImages = (messages: readonly Message[], max: number | undefined): readonly Message[] => {
  if (max === undefined || !Number.isFinite(max) || max < 0) return messages
  const replay = replayImageBudget(messages, max)
  if (replay.victims.size === 0) return messages
  const describedBefore = replay.described
  const victims = replay.victims
  let imageIndex = -1
  return evictImages(messages, () => {
    const at = ++imageIndex
    const saidAfter = describedBefore.get(at)
    return { evict: victims.has(at), kept: max, ...(saidAfter === undefined ? {} : { saidAfter }) }
  })
}

const replayImageBudget = (
  messages: readonly Message[],
  max: number,
): {
  readonly victims: ReadonlySet<number>
  readonly described: ReadonlyMap<number, string>
} => {
  type CandidateState = "silent" | "described" | "victim" | "protected"

  const victims = new Set<number>()
  const described = new Map<number, string>()
  const states: CandidateState[] = []
  const silentCandidates: number[] = []
  const describedCandidates: number[] = []
  let silentHead = 0
  let describedHead = 0
  let imageIndex = 0

  const nextCandidate = (candidates: readonly number[], state: CandidateState, head: number) => {
    while (head < candidates.length && states[candidates[head]!] !== state) head++
    return head < candidates.length ? { index: candidates[head], head: head + 1 } : { index: undefined, head }
  }

  const evict = (state: CandidateState): boolean => {
    const candidates = state === "described" ? describedCandidates : silentCandidates
    const head = state === "described" ? describedHead : silentHead
    const next = nextCandidate(candidates, state, head)
    if (state === "described") describedHead = next.head
    else silentHead = next.head
    if (next.index === undefined) return false
    states[next.index] = "victim"
    victims.add(next.index)
    return true
  }

  let lastAssistant = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "assistant") {
      lastAssistant = index
      break
    }
  }

  const appendImage = (messageIndex: number) => {
    states[imageIndex] = messageIndex > lastAssistant ? "protected" : "silent"
    if (states[imageIndex] === "silent") silentCandidates.push(imageIndex)
    imageIndex++
  }

  for (const [messageIndex, message] of messages.entries()) {
    const parts: readonly ContentPart[] = Array.isArray(message.content)
      ? (message.content as readonly ContentPart[])
      : []
    const text =
      typeof message.content === "string"
        ? message.content
        : parts
            .filter((part) => part.type === "text")
            .map((part) => (part as { readonly text?: string }).text ?? "")
            .join("")
    const latest = imageIndex - 1
    if (
      message.role === "assistant" &&
      text.trim().length > 0 &&
      latest >= 0 &&
      states[latest] !== "victim" &&
      !described.has(latest)
    ) {
      described.set(latest, text.trim())
      if (states[latest] === "silent") {
        states[latest] = "described"
        describedCandidates.push(latest)
      }
    }
    for (const part of parts) {
      if (isImagePart(part)) appendImage(messageIndex)
      else if (part.type === "tool-result") {
        const value = contentEntries((part as ToolResultPart).result)
        if (value) for (const item of value) if (isImageContent(item)) appendImage(messageIndex)
      }
    }

    let needed = imageIndex - max - victims.size
    while (needed > 0) {
      if (!evict("described") && !evict("silent")) break
      needed--
    }
  }
  return { victims, described }
}

const evictImages = (
  messages: readonly Message[],
  take: () => { readonly evict: boolean; readonly saidAfter?: string; readonly kept?: number },
): readonly Message[] =>
  messages.map((message) => {
    if (!Array.isArray(message.content)) return message
    const content = (message.content as readonly ContentPart[]).flatMap((part): ContentPart[] => {
      if (isImagePart(part)) {
        const verdict = take()
        return verdict.evict
          ? [
              {
                type: "text",
                text: budgetedImageNotice(
                  part.filename,
                  (part.metadata as { readonly sourceUri?: string } | undefined)?.sourceUri,
                  verdict.saidAfter,
                  verdict.kept,
                ),
              },
            ]
          : [part]
      }
      if (part.type !== "tool-result") return [part]
      const value = contentEntries((part as ToolResultPart).result)
      if (value === undefined || !value.some(isImageContent)) return [part]
      const gated = value.flatMap((item): ToolContent[] => {
        if (!isImageContent(item)) return [item]
        const verdict = take()
        return verdict.evict
          ?
            [{ type: "text", text: budgetedImageNotice(item.name, item.name, verdict.saidAfter, verdict.kept) }]
          : [item]
      })
      return [{ ...(part as ToolResultPart), result: { type: "content", value: gated } } as ContentPart]
    })
    return { ...message, content } as Message
  })
