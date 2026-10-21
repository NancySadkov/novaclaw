export * as JhAffective from "./affective"

import { Affective } from "../affective"
import type { JhLog } from "./log"


export interface Step {
  readonly action?: string
  readonly result?: string
  readonly acted: boolean
}

export interface State {
  readonly mood: Affective.Mood
}

export const initial: State = { mood: Affective.calmMood }

export const step = (state: State, input: Step): State => ({
  mood: Affective.appraiseObserved(state.mood, {
    ...(input.action !== undefined ? { action: input.action } : {}),
    ...(input.result !== undefined ? { toolResult: input.result } : {}),
    acted: input.acted,
  }),
})

export const fromLog = (state: State, entry: JhLog.Entry, pending: { action?: string }): State => {
  switch (entry.type) {
    case "action":
      pending.action = `${entry.tool}(${entry.step})`
      return state
    case "verification": {
      const next = step(state, {
        ...(pending.action !== undefined ? { action: pending.action } : {}),
        result: entry.ok ? `ok:${entry.step}:${Date.now()}` : entry.detail,
        acted: true,
      })
      pending.action = undefined
      return next
    }
    case "committed":
    case "expanded":
    case "scored":
      return step(state, { result: `progress:${entry.type}:${Math.random()}`, acted: true })
    default:
      return state
  }
}

export const sampling = (state: State, base: Affective.SamplingBase): Affective.SamplingOverride =>
  Affective.toSampling(state.mood, base, { toolsPresent: true, extended: true })

export const intervention = (state: State): string | undefined => Affective.intervention(state.mood)
