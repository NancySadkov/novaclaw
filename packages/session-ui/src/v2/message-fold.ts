import type {
  SessionMessage,
  SessionMessageAssistant,
  SessionMessageAssistantReasoning,
  SessionMessageAssistantText,
  SessionMessageAssistantTool,
  SessionMessageShell,
  V2Event,
} from "@novaclaw/sdk/v2"
import * as Timestamp from "@novaclaw/schema/time"
import { isNotice } from "@novaclaw/core/session/notice"


export const OPTIMISTIC_METADATA_KEY = "novaclawOptimistic"

export function isOptimistic(message: SessionMessage | undefined): boolean {
  return (message as { metadata?: Record<string, unknown> } | undefined)?.metadata?.[OPTIMISTIC_METADATA_KEY] === true
}

function stamp(
  message: { time?: { created?: number; ran?: number; completed?: number } },
  field: "ran" | "completed",
  at: number,
): void {
  const time = (message.time ??= { created: at })
  time[field] = at
}

export function appendMessage(messages: SessionMessage[], item: SessionMessage): void {
  if (messages.some((existing) => existing.id === item.id)) return
  messages.push(item)
}

export function activeAssistant(messages: SessionMessage[]): SessionMessageAssistant | undefined {
  const item = messages.findLast((message) => message.type === "assistant")
  return item?.type === "assistant" && !item.time?.completed ? item : undefined
}

export function findAssistant(messages: SessionMessage[], messageID: string): SessionMessageAssistant | undefined {
  const item = messages.findLast((message) => message.type === "assistant" && message.id === messageID)
  return item?.type === "assistant" ? item : undefined
}

export function activeShell(messages: SessionMessage[], callID: string): SessionMessageShell | undefined {
  const item = messages.findLast((message) => message.type === "shell" && message.callID === callID)
  return item?.type === "shell" ? item : undefined
}

export function latestTool(
  assistant: SessionMessageAssistant | undefined,
  callID?: string,
): SessionMessageAssistantTool | undefined {
  return assistant?.content.findLast(
    (item): item is SessionMessageAssistantTool => item.type === "tool" && (callID === undefined || item.id === callID),
  )
}

export function latestText(
  assistant: SessionMessageAssistant | undefined,
  textID: string,
): SessionMessageAssistantText | undefined {
  return assistant?.content.findLast(
    (item): item is SessionMessageAssistantText => item.type === "text" && item.id === textID,
  )
}

export function latestReasoning(
  assistant: SessionMessageAssistant | undefined,
  reasoningID: string,
): SessionMessageAssistantReasoning | undefined {
  return assistant?.content.findLast(
    (item): item is SessionMessageAssistantReasoning => item.type === "reasoning" && item.id === reasoningID,
  )
}

const mergeIncrement = (current: string, offset: number | undefined, delta: string): string =>
  offset === undefined ? current + delta : mergeCheckpoint(current, offset, delta)

function mergeCheckpoint(current: string, offset: number, delta: string): string {
  if (offset > current.length) return current
  const overlap = current.length - offset
  if (overlap >= delta.length) return current
  return current + delta.slice(Math.max(0, overlap))
}

export function applySessionNextEvent(messages: SessionMessage[], event: V2Event): void {
  switch (event.type) {
    case "session.next.agent.switched":
      appendMessage(messages, {
        id: event.data.messageID,
        type: "agent-switched",
        agent: event.data.agent,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.model.switched":
      appendMessage(messages, {
        id: event.data.messageID,
        type: "model-switched",
        model: event.data.model,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.prompted":
      if (isNotice(event.data.messageID)) {
        appendMessage(messages, {
          id: event.data.messageID,
          type: "synthetic",
          sessionID: event.data.sessionID,
          text: event.data.prompt.text,
          time: { created: event.data.timestamp },
        })
        break
      }
      if (event.data.prompt.origin?.via === "agent" && event.data.prompt.origin.relation === "peer") {
        const origin = event.data.prompt.origin
        appendMessage(messages, {
          id: event.data.messageID,
          type: "colleague",
          sender: origin.label ?? origin.sessionID,
          senderSessionID: origin.sessionID,
          turn: origin.turn ?? (origin.announce === true ? "announce" : "ask"),
          text: event.data.prompt.text,
          hops: origin.hops,
          path: origin.path,
          conversation: origin.conversation,
          participants: origin.participants,
          time: { created: event.data.timestamp },
        })
        break
      }
      appendMessage(messages, {
        id: event.data.messageID,
        type: "user",
        text: event.data.prompt.text,
        files: event.data.prompt.files,
        agents: event.data.prompt.agents,
        origin: event.data.prompt.origin,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.context.updated":
      appendMessage(messages, {
        id: event.data.messageID,
        type: "system",
        text: event.data.text,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.synthetic":
      appendMessage(messages, {
        id: event.data.messageID,
        type: "synthetic",
        sessionID: event.data.sessionID,
        text: event.data.text,
        repair: event.data.repair,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.shell.started":
      appendMessage(messages, {
        id: event.data.messageID,
        type: "shell",
        callID: event.data.callID,
        command: event.data.command,
        output: "",
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.shell.ended": {
      const match = activeShell(messages, event.data.callID)
      if (!match) break
      match.output = event.data.output
      stamp(match, "completed", event.data.timestamp)
      break
    }
    case "session.next.step.started": {
      if (messages.some((message) => message.id === event.data.assistantMessageID)) break
      const current = activeAssistant(messages)
      if (current) stamp(current, "completed", event.data.timestamp)
      appendMessage(messages, {
        id: event.data.assistantMessageID,
        type: "assistant",
        agent: event.data.agent,
        model: event.data.model,
        content: [],
        snapshot: event.data.snapshot ? { start: event.data.snapshot } : undefined,
        time: { created: event.data.timestamp },
      })
      break
    }
    case "session.next.step.ended": {
      const assistant = findAssistant(messages, event.data.assistantMessageID)
      if (!assistant) break
      stamp(assistant, "completed", event.data.timestamp)
      assistant.finish = event.data.finish
      assistant.cost = event.data.cost
      assistant.tokens = event.data.tokens
      if (event.data.snapshot || event.data.files)
        assistant.snapshot = {
          ...assistant.snapshot,
          end: event.data.snapshot,
          files: event.data.files ? [...event.data.files] : undefined,
        }
      break
    }
    case "session.next.step.failed": {
      const assistant = findAssistant(messages, event.data.assistantMessageID)
      if (!assistant) break
      stamp(assistant, "completed", event.data.timestamp)
      assistant.finish = "error"
      assistant.error = event.data.error
      break
    }
    case "session.next.text.started":
      findAssistant(messages, event.data.assistantMessageID)?.content.push({
        type: "text",
        id: event.data.textID,
        text: "",
      })
      break
    case "session.next.text.delta": {
      const match = latestText(findAssistant(messages, event.data.assistantMessageID), event.data.textID)
      if (match) match.text = mergeIncrement(match.text, event.data.offset, event.data.delta)
      break
    }
    case "session.next.text.progress": {
      const match = latestText(findAssistant(messages, event.data.assistantMessageID), event.data.textID)
      if (match) match.text = mergeCheckpoint(match.text, event.data.offset, event.data.delta)
      break
    }
    case "session.next.text.ended": {
      const match = latestText(findAssistant(messages, event.data.assistantMessageID), event.data.textID)
      if (match) match.text = event.data.text
      break
    }
    case "session.next.tool.input.started":
      findAssistant(messages, event.data.assistantMessageID)?.content.push({
        type: "tool",
        id: event.data.callID,
        name: event.data.name,
        time: { created: event.data.timestamp },
        state: { status: "pending", input: "" },
      })
      break
    case "session.next.tool.input.delta": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (match?.state.status === "pending")
        match.state.input = mergeIncrement(match.state.input, event.data.offset, event.data.delta)
      break
    }
    case "session.next.tool.input.progress": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (match?.state.status === "pending")
        match.state.input = mergeCheckpoint(match.state.input, event.data.offset, event.data.delta)
      break
    }
    case "session.next.tool.input.ended": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (match?.state.status === "pending") match.state.input = event.data.text
      break
    }
    case "session.next.tool.called": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (!match) break
      stamp(match, "ran", event.data.timestamp)
      match.provider = event.data.provider
      match.state = { status: "running", input: event.data.input, structured: {}, content: [] }
      break
    }
    case "session.next.tool.progress": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (match?.state.status !== "running") break
      match.state.structured = event.data.structured
      match.state.content = [...event.data.content]
      break
    }
    case "session.next.tool.success": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (match?.state.status !== "running") break
      match.state = {
        status: "completed",
        input: match.state.input,
        structured: event.data.structured,
        content: [...event.data.content],
        outputPaths: event.data.outputPaths ? [...event.data.outputPaths] : [],
        result: event.data.result,
      }
      match.provider = {
        executed: event.data.provider.executed || match.provider?.executed === true,
        metadata: match.provider?.metadata,
        resultMetadata: event.data.provider.metadata,
      }
      stamp(match, "completed", event.data.timestamp)
      break
    }
    case "session.next.tool.failed": {
      const match = latestTool(findAssistant(messages, event.data.assistantMessageID), event.data.callID)
      if (!match || (match.state.status !== "pending" && match.state.status !== "running")) break
      match.state = {
        status: "error",
        error: event.data.error,
        input: typeof match.state.input === "string" ? {} : match.state.input,
        structured: match.state.status === "running" ? match.state.structured : {},
        content: match.state.status === "running" ? match.state.content : [],
        result: event.data.result,
      }
      match.provider = {
        executed: event.data.provider.executed || match.provider?.executed === true,
        metadata: match.provider?.metadata,
        resultMetadata: event.data.provider.metadata,
      }
      stamp(match, "completed", event.data.timestamp)
      break
    }
    case "session.next.reasoning.started":
      findAssistant(messages, event.data.assistantMessageID)?.content.push({
        type: "reasoning",
        id: event.data.reasoningID,
        text: "",
        providerMetadata: event.data.providerMetadata,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.reasoning.delta": {
      const match = latestReasoning(findAssistant(messages, event.data.assistantMessageID), event.data.reasoningID)
      if (match) match.text = mergeIncrement(match.text, event.data.offset, event.data.delta)
      break
    }
    case "session.next.reasoning.progress": {
      const match = latestReasoning(findAssistant(messages, event.data.assistantMessageID), event.data.reasoningID)
      if (match) match.text = mergeCheckpoint(match.text, event.data.offset, event.data.delta)
      break
    }
    case "session.next.reasoning.ended": {
      const match = latestReasoning(findAssistant(messages, event.data.assistantMessageID), event.data.reasoningID)
      if (match) {
        match.text = event.data.text
        match.time = { created: match.time?.created ?? event.data.timestamp, completed: event.data.timestamp }
        if (event.data.providerMetadata !== undefined) match.providerMetadata = event.data.providerMetadata
      }
      break
    }
    case "session.next.compaction.started":
      appendMessage(messages, {
        id: event.data.messageID,
        type: "compaction-status",
        reason: event.data.reason,
        status: "queued",
        generatedChars: 0,
        time: { created: event.data.timestamp },
      })
      break
    case "session.next.compaction.granted": {
      const match = messages.findLast(
        (message) => message.type === "compaction-status" && message.id === event.data.messageID,
      )
      if (match?.type === "compaction-status" && match.status === "queued") match.status = "running"
      break
    }
    case "session.next.compaction.delta": {
      const match = messages.findLast(
        (message) => message.type === "compaction-status" && message.id === event.data.messageID,
      )
      if (match?.type === "compaction-status") match.generatedChars += event.data.text.length
      break
    }
    case "session.next.compaction.progress": {
      const match = messages.findLast(
        (message) => message.type === "compaction-status" && message.id === event.data.messageID,
      )
      if (match?.type === "compaction-status") match.generatedChars = event.data.generatedChars
      break
    }
    case "session.next.compaction.ended": {
      const index = messages.findLastIndex(
        (message) => message.type === "compaction-status" && message.id === event.data.messageID,
      )
      const match = index < 0 ? undefined : messages[index]
      if (event.data.failure !== undefined) {
        if (match?.type === "compaction-status") {
          match.status = "failed"
          match.failure = event.data.failure
          match.generatedChars = event.data.generatedChars ?? 0
          match.time.completed = event.data.timestamp
        }
        break
      }
      if (match?.type === "compaction-status") {
        messages[index] = {
          id: match.id,
          type: "compaction",
          metadata: match.metadata,
          reason: event.data.reason,
          summary: event.data.text,
          recent: event.data.recent,
          generatedChars: event.data.generatedChars ?? event.data.text.length,
          time: { created: match.time.created, completed: event.data.timestamp },
        }
      } else {
        appendMessage(messages, {
          id: event.data.messageID,
          type: "compaction",
          reason: event.data.reason,
          summary: event.data.text,
          recent: event.data.recent,
          generatedChars: event.data.generatedChars ?? event.data.text.length,
          time: { created: event.data.timestamp, completed: event.data.timestamp },
        })
      }
      break
    }
    case "session.next.emotion.read": {
      const assistant = findAssistant(messages, event.data.messageID)
      if (assistant) {
        assistant.emotion = event.data.emotion
        if (event.data.sentences !== undefined) assistant.emotions = [...event.data.sentences]
      }
      break
    }
    case "session.next.sounded": {
      const assistant = findAssistant(messages, event.data.messageID)
      if (assistant) assistant.sounds = [...(assistant.sounds ?? []), event.data.sound]
      break
    }
    case "session.next.reacted": {
      const message = messages.findLast((item) => item.id === event.data.messageID)
      if (message?.type === "user" || message?.type === "assistant")
        message.reactions = event.data.reactions.length === 0 ? undefined : [...event.data.reactions]
      break
    }
    case "session.next.exit.accepted": {
      const assistant = findAssistant(messages, event.data.messageID)
      if (assistant)
        assistant.acceptedExit = {
          result: event.data.result,
          time: event.data.timestamp,
        }
      break
    }
    case "session.next.revert.committed": {
      const boundary = event.data.messageID
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.id > boundary) messages.splice(i, 1)
      break
    }
    // `revert.staged` / `revert.cleared` don't change the transcript (staged is a reversible
    // file/preview op) — they stay no-ops here, folded into the session row instead.
  }
}


function messageCreatedAt(message: SessionMessage): number | undefined {
  const created = (message as { time?: { created?: unknown } }).time?.created
  return Timestamp.toEpochMillis(created)
}

export function isInFlightAssistant(message: SessionMessage): boolean {
  return (
    message.type === "assistant" &&
    (!message.time?.completed ||
      message.content.some(
        (part) => part.type === "tool" && (part.state.status === "pending" || part.state.status === "running"),
      ))
  )
}

const sequenceOf = (message: SessionMessage): number | undefined => message.seq

function compareByCreatedThenID(a: SessionMessage, b: SessionMessage): number {
  return (
    (messageCreatedAt(a) ?? 0) - (messageCreatedAt(b) ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  )
}

function compareOldestFirst(a: SessionMessage, b: SessionMessage): number {
  const sequenceA = sequenceOf(a)
  const sequenceB = sequenceOf(b)
  if (sequenceA !== undefined && sequenceB !== undefined && sequenceA !== sequenceB) return sequenceA - sequenceB
  return compareByCreatedThenID(a, b)
}

function adoptSequence(current: SessionMessage, fetched: SessionMessage): void {
  if (current.seq === undefined && fetched.seq !== undefined) current.seq = fetched.seq
}

function sameWireValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((value, index) => sameWireValue(value, b[index]))
  }
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Object.hasOwn(right, key) && sameWireValue(left[key], right[key]))
}

export function mergeNativeMessages(
  current: SessionMessage[],
  fetched: SessionMessage[],
  options?: {
    authoritative?: boolean
    asOf?: number
  },
): SessionMessage[] {
  const byId = new Map<string, SessionMessage>()
  for (const message of fetched) byId.set(message.id, message)
  let lowest: string | undefined
  let highest: string | undefined
  for (const message of fetched) {
    if (lowest === undefined || message.id < lowest) lowest = message.id
    if (highest === undefined || message.id > highest) highest = message.id
  }
  for (const message of current) {
    const fetchedCopy = byId.get(message.id)
    if (fetchedCopy) {
      const fetchesOnlyTheSequence =
        fetchedCopy.seq !== undefined &&
        message.seq === undefined &&
        sameWireValue({ ...message, seq: fetchedCopy.seq }, fetchedCopy)
      if (sameWireValue(message, fetchedCopy) || fetchesOnlyTheSequence) {
        adoptSequence(message, fetchedCopy)
        byId.set(message.id, message)
        continue
      }
      const fetchedCompleted = fetchedCopy.type === "assistant" && !!fetchedCopy.time?.completed
      const currentCompleted =
        message.type === "assistant" && !!message.time?.completed && !isInFlightAssistant(message)
      if ((isInFlightAssistant(message) || currentCompleted) && !fetchedCompleted) {
        adoptSequence(message, fetchedCopy)
        byId.set(message.id, message)
      }
      continue
    }
    if (isInFlightAssistant(message) || options === undefined || options.authoritative !== true) {
      byId.set(message.id, message)
      continue
    }
    const withinPage = lowest === undefined || message.id >= lowest
    const created = messageCreatedAt(message)
    const predatesFetch = options.asOf === undefined || created === undefined || created <= options.asOf
    if (!(withinPage && predatesFetch)) byId.set(message.id, message)
  }
  return [...byId.values()].sort(compareOldestFirst)
}

export function unqueuedPending<P extends { readonly id: string }>(
  pending: readonly P[] | undefined,
  messages: readonly { readonly id: string; readonly metadata?: Record<string, unknown> }[],
): readonly P[] {
  if (!pending || pending.length === 0) return []
  const shown = new Set(
    messages.filter((message) => message.metadata?.[OPTIMISTIC_METADATA_KEY] !== true).map((message) => message.id),
  )
  return pending.filter((item) => !shown.has(item.id))
}