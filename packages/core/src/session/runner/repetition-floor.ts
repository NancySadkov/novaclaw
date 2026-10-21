export * as RepetitionFloor from "./repetition-floor"

import { produce } from "immer"
import type { ModelV2 } from "../../model"
import { ProviderCapability } from "../../provider-capability"
import { endpointKey } from "./endpoint"

export const DEFAULT_REPETITION_PENALTY = 1.05

export const withRepetitionFloor = (model: ModelV2.Info): ModelV2.Info =>
  Object.hasOwn(model.request.body, "repetition_penalty")
    ? model
    : produce(model, (draft) => {
        draft.request.body.repetition_penalty = DEFAULT_REPETITION_PENALTY
      })

export const rejectsRepetitionPenalty = (message: string): boolean =>
  ProviderCapability.rejectsParameter(message, "repetition_penalty")

const rejectedEndpoints = new Set<string>()

export const isFloorRejected = (url: string | undefined): boolean => {
  const key = endpointKey(url)
  return key !== undefined && rejectedEndpoints.has(key)
}

export const rememberFloorRejected = (url: string | undefined): void => {
  const key = endpointKey(url)
  if (key !== undefined) rejectedEndpoints.add(key)
}

export const clearFloorRejections = (): void => rejectedEndpoints.clear()
