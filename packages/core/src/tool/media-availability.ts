import { Effect } from "effect"
import type { NovaGarbClient } from "../novagarb/client"
import { NovaGarb } from "../novagarb/service"
import type { ToolRegistry } from "./registry"

const anyReady = (kinds: readonly NovaGarbClient.Kind[]): Effect.Effect<ToolRegistry.Availability, never, NovaGarb.Service> =>
  Effect.gen(function* () {
    const novaGarb = yield* NovaGarb.Service
    if (yield* novaGarb.ready(kinds)) return true
    return { unavailable: yield* novaGarb.whyNotReady(kinds) }
  })

export const CREATE_KINDS = ["image", "edit", "video", "music", "cover", "sound", "speak"] as const
export const LISTEN_KINDS = ["transcribe", "describe"] as const
export const TRAIN_KINDS = ["train-image", "train-voice", "train-music"] as const
export const CLASSIFY_KINDS = ["classify"] as const

export const createAvailable = anyReady(CREATE_KINDS)
export const listenAvailable = anyReady(LISTEN_KINDS)
export const trainAvailable = anyReady(TRAIN_KINDS)
export const classifyAvailable = anyReady(CLASSIFY_KINDS)
