export * as SessionWorkerDriveStateBridge from "./drive-state-bridge"

import { Effect } from "effect"
import { SessionDriveState } from "@novaclaw/core/session/runner/drive-state"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"

export type Request = Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "drive-state-request" }>
export type Reply = Extract<SessionWorkerProtocol.HostMessage, { readonly type: "drive-state-result" }>

const identity = (message: Request) => ({
  version: SessionWorkerProtocol.VERSION,
  sessionID: message.sessionID,
  attemptID: message.attemptID,
  generation: message.generation,
  requestID: message.requestID,
})

const ok = (message: Request, value?: unknown): Reply => ({
  ...identity(message),
  type: "drive-state-result",
  outcome: "ok",
  ...(value === undefined ? {} : { value }),
})

const rejected = (message: Request, reason: string): Reply => ({
  ...identity(message),
  type: "drive-state-result",
  outcome: "rejected",
  reason,
})

export const handle = Effect.fn("SessionWorkerDriveStateBridge.handle")(function* (input: {
  readonly store: SessionDriveState.Interface
  readonly lease: SessionExecutionAttempt.Lease
  readonly message: Request
}) {
  const message = input.message
  if (!SessionWorkerProtocol.owns(input.lease, message)) return rejected(message, "execution ownership changed")
  const sessionID = input.lease.sessionID
  switch (message.op) {
    case "load":
      return yield* input.store.load(sessionID).pipe(Effect.map((snapshot) => ok(message, snapshot)))
    case "save": {
      const snapshot = SessionDriveState.decode(message.args[0])
      if (snapshot === undefined) return rejected(message, "drive state save carried a malformed snapshot")
      return yield* input.store.save(sessionID, snapshot).pipe(Effect.map(() => ok(message)))
    }
    default:
      return rejected(message, `unknown drive state op ${String(message.op satisfies never)}`)
  }
})
