export * as SessionWorkerDeviceBridge from "./device-bridge"

import { Effect } from "effect"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import type * as SessionWorkerSupervisor from "./supervisor"

export type Request = Extract<
  SessionWorkerProtocol.WorkerMessage,
  {
    readonly type:
      | "device-admit"
      | "device-release"
      | "device-await-revocation"
      | "device-slice-held"
      | "device-refresh"
      | "device-report"
  }
>
export type Reply = Extract<
  SessionWorkerProtocol.HostMessage,
  {
    readonly type:
      | "device-admitted"
      | "device-released"
      | "device-revoked"
      | "device-slice-held-result"
      | "device-refreshed"
      | "device-reported"
      | "device-rejected"
  }
>

const identity = (message: Request) => ({
  version: SessionWorkerProtocol.VERSION,
  sessionID: message.sessionID,
  attemptID: message.attemptID,
  generation: message.generation,
  requestID: message.requestID,
})

const rejected = (message: Request, error: string): Reply => ({ ...identity(message), type: "device-rejected", error })

export const handle = Effect.fn("SessionWorkerDeviceBridge.handle")(function* (input: {
  readonly scheduler: SessionScheduler.Interface
  readonly lease: SessionExecutionAttempt.Lease
  readonly message: Request
  readonly focused?: boolean
}) {
  if (!SessionWorkerProtocol.owns(input.lease, input.message))
    return rejected(input.message, "execution ownership changed")
  if (!input.message.deviceKey.trim()) return rejected(input.message, "device key is empty")

  switch (input.message.type) {
    case "device-admit": {
      const admission = yield* input.scheduler.admit({
        sessionID: input.lease.sessionID,
        deviceKey: input.message.deviceKey,
        sessionClass:
          input.message.background === true || input.focused === undefined
            ? input.message.sessionClass
            : SessionScheduler.focusClass(input.message.sessionClass, input.focused),
        ...(input.message.priority === undefined ? {} : { priority: input.message.priority }),
        ...(input.message.background === undefined ? {} : { background: input.message.background }),
        ...(input.message.concurrency === undefined ? {} : { concurrency: input.message.concurrency }),
        ...(input.message.minRunMs === undefined ? {} : { minRunMs: input.message.minRunMs }),
        ...(input.message.sliceMs === undefined ? {} : { sliceMs: input.message.sliceMs }),
        ...(input.message.locality === undefined ? {} : { locality: input.message.locality }),
      })
      return { ...identity(input.message), type: "device-admitted" as const, admission }
    }
    case "device-release":
      yield* input.scheduler.release({
        sessionID: input.lease.sessionID,
        deviceKey: input.message.deviceKey,
        ...(input.message.midTurn === undefined ? {} : { midTurn: input.message.midTurn }),
        ...(input.message.idle === undefined ? {} : { idle: input.message.idle }),
      })
      return { ...identity(input.message), type: "device-released" as const }
    case "device-await-revocation":
      return {
        ...identity(input.message),
        type: "device-revoked" as const,
        revoked: yield* input.scheduler.awaitRevocation({ sessionID: input.lease.sessionID, deviceKey: input.message.deviceKey }),
      }
    case "device-slice-held":
      return {
        ...identity(input.message),
        type: "device-slice-held-result" as const,
        held: yield* input.scheduler.sliceHeld({ sessionID: input.lease.sessionID, deviceKey: input.message.deviceKey }),
      }
    case "device-refresh":
      yield* input.scheduler.refreshDevices()
      return { ...identity(input.message), type: "device-refreshed" as const }
    case "device-report":
      if (input.message.costTokens < 0) return rejected(input.message, "device cost cannot be negative")
      if (input.message.prefillMs !== undefined && input.message.prefillMs < 0)
        return rejected(input.message, "device prefill cannot be negative")
      yield* input.scheduler.report({
        sessionID: input.lease.sessionID,
        deviceKey: input.message.deviceKey,
        costTokens: input.message.costTokens,
        ...(input.message.prefillMs === undefined ? {} : { prefillMs: input.message.prefillMs }),
      })
      return { ...identity(input.message), type: "device-reported" as const }
  }
})

export const retainsSeat = (outcome: SessionWorkerSupervisor.Outcome): boolean =>
  outcome.type !== "settled" && outcome.type !== "yielded"

export const reclaim = (
  scheduler: SessionScheduler.Interface,
  lease: SessionExecutionAttempt.Lease,
  outcome: SessionWorkerSupervisor.Outcome,
) => (retainsSeat(outcome) ? scheduler.retain(lease.sessionID) : scheduler.evict(lease.sessionID, "exited"))
