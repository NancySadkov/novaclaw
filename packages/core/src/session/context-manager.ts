export * as ContextManager from "./context-manager"

import { SessionContextEpoch } from "./context-epoch"


export const baseline = SessionContextEpoch.baselineOf

export const sourceValue = SessionContextEpoch.sourceValue

export const initialize = SessionContextEpoch.initialize

export const prepare = SessionContextEpoch.prepare

export const reset = SessionContextEpoch.reset

export const publishUpdate = SessionContextEpoch.publishUpdate

export type SourcePresence = SessionContextEpoch.SourcePresence
