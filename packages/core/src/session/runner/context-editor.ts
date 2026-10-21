export * as ContextEditor from "./context-editor"

import type { Message, SystemPart } from "@novaclaw/llm"

// One place decides what the model sees. The prompt has two regions:
//
//   prefix  - the system prompt plus kernel-materialised boards. Rebuilt only when the
//             compaction rewrite opens a new context epoch: any other edit invalidates the
//             provider's cached prefix from that byte onward.
//   history - persisted conversation messages, append-only.
//
// A message appended for one turn and absent from the next request is a prefix break:
// nothing from it onward is cached, so the whole tail is recomputed every turn. Measured
// on a live 256K session: a 5,628-token checklist reminder re-injected as the last message
// cost a full re-prefill of ~6.8k tokens per turn — 13-44 s of stall per turn at the
// engine's contended ~540 tok/s. Inserting into the prompt is therefore not a style
// question but a cost, and this module is the only place allowed to decide it.
//
// `tail` exists for the facts that genuinely must change per turn. Every entry has to be
// named in TAIL_SOURCES, so a new insertion point cannot appear without someone editing
// the list below and reading why it is expensive.

// `currentTurn` is the class for facts that are true only for the turn about to run — the
// grounding steer, a catalogue-change note, the step-budget notice. They may be put in front
// of the model NOW rather than persisted, because a fact that is stale by the next turn should
// not become history. The one rule that makes them safe: they go at the END, after all history,
// and are never inserted before it. Nothing may be spliced into the middle of the context,
// because that invalidates the cached prefix from the splice onward — the defect this module
// exists to prevent.

export interface Composition {
  readonly system: readonly SystemPart[]
  readonly history: readonly Message[]
  readonly currentTurn?: Partial<Record<CurrentTurnSource, Message | undefined>> | undefined
}

export interface Composed {
  readonly system: readonly SystemPart[]
  readonly messages: readonly Message[]
}

export type CurrentTurnSource = "projectGrounding" | "toolCatalogueUpdate" | "maxSteps"

// Order is the wire order. Append-at-the-end by construction.
export const CURRENT_TURN_SOURCES: ReadonlyArray<CurrentTurnSource> = [
  "projectGrounding",
  "toolCatalogueUpdate",
  "maxSteps",
]

export const compose = (input: Composition): Composed => {
  const appended = CURRENT_TURN_SOURCES.flatMap((source) => {
    const message = input.currentTurn?.[source]
    return message === undefined ? [] : [message]
  })
  return { system: input.system, messages: [...input.history, ...appended] }
}

// The end-only invariant, checked rather than assumed: history must survive as a prefix of the
// composed list. A splice into the middle fails this, which is the whole point.
export const endOnly = (history: readonly Message[], composed: readonly Message[]): boolean =>
  composed.length >= history.length && history.every((message, index) => composed[index] === message)

export interface TailCost {
  readonly source: CurrentTurnSource
  readonly bytes: number
}

export const measure = (currentTurn: Composition["currentTurn"]): ReadonlyArray<TailCost> =>
  CURRENT_TURN_SOURCES.flatMap((source) => {
    const message = currentTurn?.[source]
    return message === undefined ? [] : [{ source, bytes: JSON.stringify(message).length }]
  })
