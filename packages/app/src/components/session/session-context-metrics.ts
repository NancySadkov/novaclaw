import type {
  SessionMessage,
  SessionMessageAssistant,
  SessionV2Info as Session,
} from "@novaclaw/sdk/v2/client"
import { Token } from "@novaclaw/core/util/token"

type Provider = {
  id: string
  name?: string
}

type Model = {
  name?: string
  limit: {
    context: number
  }
}

export type ModelLookup = (providerID: string, modelID: string) => Model | undefined

type Context = {
  message: SessionMessageAssistant
  provider?: Provider
  model?: Model
  modelLabel: string
  limit: number | undefined
  input: number
  total: number
  usage: number | null
}

const AFTER_TOKENS = "compaction.after.tokens"
const COMPACTION_WINDOW = "compaction.window"

const tokenTotal = (msg: SessionMessageAssistant) => {
  const t = msg.tokens
  return t ? t.input + t.output + t.reasoning + t.cache.read + t.cache.write : 0
}

const contextInput = (msg: SessionMessageAssistant) =>
  msg.context?.promptAnchor?.reportedTokens ??
  msg.context?.estimatedTokens ??
  (msg.tokens ? msg.tokens.input + msg.tokens.cache.read + msg.tokens.cache.write : 0)

const streamedChars = (msg: SessionMessageAssistant) =>
  msg.content.reduce((chars, part) => {
    if (part.type === "text" || part.type === "reasoning") return chars + part.text.length
    if (part.type !== "tool") return chars
    const input = part.state.input
    return chars + (typeof input === "string" ? input.length : (JSON.stringify(input) ?? "").length)
  }, 0)

const contextTotal = (msg: SessionMessageAssistant) => {
  const input = contextInput(msg)
  if (msg.time.completed === undefined) return input + Token.estimateFromChars(streamedChars(msg))
  const tokens = msg.tokens
  return input + (tokens?.output ?? 0) + (tokens?.reasoning ?? 0)
}

const positiveNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined

const lastAssistantWithContextIndex = (messages: readonly SessionMessage[]) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg?.type !== "assistant") continue
    if (tokenTotal(msg) <= 0 && (msg.context?.estimatedTokens ?? 0) <= 0) continue
    return i
  }
}

// A compaction rewrites everything before it, so an assistant receipt older than the newest
// compaction describes a context that no longer exists. Reporting it is how a fresh rewrite
// reads as if it never happened: on a live 256K session the ring showed 82% for minutes after a
// compaction had already taken the same session to 21%, which reads as a failed compaction.
const newestCompaction = (messages: readonly SessionMessage[]) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg?.type !== "compaction") continue
    const after = positiveNumber(msg.metadata?.[AFTER_TOKENS])
    if (after === undefined) continue
    return { index: i, after, window: positiveNumber(msg.metadata?.[COMPACTION_WINDOW]) }
  }
}

// Everything before the newest compaction is in the archive, not in the context. Any view that
// derives a context figure from the raw message list starts at this boundary, so the rewrite is
// applied once, by `newestCompaction`, and every consumer asks the same question.
export const liveContextMessages = (messages: readonly SessionMessage[]): readonly SessionMessage[] => {
  const compaction = newestCompaction(messages)
  return compaction === undefined ? messages : messages.slice(compaction.index)
}

const build = (
  messages: readonly SessionMessage[] = [],
  providers: Provider[] = [],
  model_: ModelLookup = () => undefined,
): Context | undefined => {
  const index = lastAssistantWithContextIndex(messages)
  if (index === undefined) return undefined
  const message = messages[index] as SessionMessageAssistant

  const provider = providers.find((item) => item.id === message.model.providerID)
  const model = model_(message.model.providerID, message.model.id)
  const compaction = newestCompaction(messages)
  // The next assistant receipt carries the post-rewrite prompt and takes over as soon as it lands,
  // so the checkpoint only has to cover the window between the rewrite and the next turn.
  const superseded = compaction !== undefined && compaction.index > index

  const limit = (superseded ? compaction.window : undefined) ?? message.context?.window ?? model?.limit.context
  const input = superseded ? compaction.after : contextInput(message)
  const total = superseded ? compaction.after : contextTotal(message)

  return {
    message,
    provider,
    model,
    modelLabel: model?.name ?? message.model.id,
    limit,
    input,
    total,
    usage: limit ? Math.round((total / limit) * 100) : null,
  }
}

export function getSessionContext(
  messages: readonly SessionMessage[] = [],
  providers: Provider[] = [],
  model: ModelLookup = () => undefined,
) {
  return build(messages, providers, model)
}

export function getSessionTokenTotal(tokens: Session["tokens"] | undefined) {
  if (!tokens) return undefined
  return tokens.input + tokens.output + tokens.reasoning + tokens.cache.read + tokens.cache.write
}
