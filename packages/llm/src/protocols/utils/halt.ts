import { LLMEvent, type FinishReason, type ProviderMetadata, type Usage } from "../../schema"
import { isRecord, ProviderShared } from "../shared"
import { Lifecycle } from "./lifecycle"
import { ToolStream } from "./tool-stream"
import { truncatedArgsInput } from "./truncated-args"


export const CUT_STREAM_ARGS = "the model stream ended before the tool call's arguments were complete"

export const safeParseArgs = (json: string): Record<string, unknown> => {
  try {
    const value = JSON.parse(json)
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

export const flushPendingToolCalls = <K extends string | number>(
  tools: ToolStream.State<K>,
): ReadonlyArray<LLMEvent> => {
  const events: LLMEvent[] = []
  const pending = Object.values<ToolStream.PendingTool | undefined>(tools)
  for (const tool of pending) {
    if (tool === undefined) continue
    events.push(
      LLMEvent.toolInputEnd({ id: tool.id, name: tool.name, providerMetadata: tool.providerMetadata }),
      LLMEvent.toolCall({
        id: tool.id,
        name: tool.name,
        input: ProviderShared.isTruncatedToolArgs(tool.input)
          ? truncatedArgsInput(CUT_STREAM_ARGS)
          : safeParseArgs(ProviderShared.repairToolJson(tool.input)),
        providerExecuted: tool.providerExecuted ? true : undefined,
        providerMetadata: tool.providerMetadata,
      }),
    )
  }
  return events
}

export interface HaltInput {
  readonly lifecycle: Lifecycle.State
  readonly toolCallEvents?: ReadonlyArray<LLMEvent>
  readonly hasToolCalls?: boolean
  readonly finishReason?: FinishReason
  readonly usage?: Usage
  readonly providerMetadata?: ProviderMetadata
  readonly close?: boolean
}

export const haltEvents = (input: HaltInput): LLMEvent[] => {
  const events: LLMEvent[] = []
  const toolCallEvents = input.toolCallEvents ?? []
  const hasToolCalls = input.hasToolCalls ?? toolCallEvents.length > 0
  const reason: FinishReason =
    input.finishReason === undefined
      ? hasToolCalls
        ? "tool-calls"
        : "error"
      : input.finishReason === "stop" && hasToolCalls
        ? "tool-calls"
        : input.finishReason
  const lifecycle = hasToolCalls ? Lifecycle.stepStart(input.lifecycle, events) : input.lifecycle
  events.push(...toolCallEvents)
  if (input.finishReason !== undefined || hasToolCalls || input.lifecycle.stepStarted || input.close === true)
    Lifecycle.finish(lifecycle, events, {
      reason,
      usage: input.usage,
      providerMetadata: input.providerMetadata,
    })
  return events
}

export * as Halt from "./halt"
