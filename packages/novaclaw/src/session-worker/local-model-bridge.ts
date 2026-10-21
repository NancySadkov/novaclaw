export * as SessionWorkerLocalModelBridge from "./local-model-bridge"

import { Effect } from "effect"
import type { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"

export type Request = Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "local-model-request" }>
export type Reply = Extract<SessionWorkerProtocol.HostMessage, { readonly type: "local-model-result" }>

const identity = (message: Request) => ({
  version: SessionWorkerProtocol.VERSION,
  sessionID: message.sessionID,
  attemptID: message.attemptID,
  generation: message.generation,
  requestID: message.requestID,
})

const ok = (message: Request): Reply => ({ ...identity(message), type: "local-model-result", outcome: "ok" })

const failed = (message: Request, reason: string): Reply => ({
  ...identity(message),
  type: "local-model-result",
  outcome: "failed",
  reason,
})

const rejected = (message: Request, reason: string): Reply => ({
  ...identity(message),
  type: "local-model-result",
  outcome: "rejected",
  reason,
})

const decodeRequest = (raw: unknown): LocalModelManager.ModelRequest | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const value = raw as Record<string, unknown>
  if (typeof value.providerID !== "string" || typeof value.modelID !== "string" || typeof value.apiModelID !== "string")
    return undefined
  if (value.baseURL !== undefined && typeof value.baseURL !== "string") return undefined
  if (value.context !== undefined && typeof value.context !== "number") return undefined
  return {
    providerID: value.providerID,
    modelID: value.modelID,
    apiModelID: value.apiModelID,
    ...(value.baseURL === undefined ? {} : { baseURL: value.baseURL }),
    ...(value.context === undefined ? {} : { context: value.context }),
  }
}

export const handle = Effect.fn("SessionWorkerLocalModelBridge.handle")(function* (input: {
  readonly manager: LocalModelManager.Interface
  readonly lease: SessionExecutionAttempt.Lease
  readonly message: Request
}) {
  const message = input.message
  if (!SessionWorkerProtocol.owns(input.lease, message)) return rejected(message, "execution ownership changed")
  const args = message.args
  switch (message.op) {
    case "ensure": {
      const request = decodeRequest(args[0])
      if (request === undefined) return rejected(message, "local model ensure carried a malformed model request")
      const overrides = args[1] as Parameters<LocalModelManager.Interface["ensure"]>[1]
      return yield* input.manager.ensure(request, overrides).pipe(
        Effect.match({
          onFailure: (error: LocalModelManager.UnavailableError) => failed(message, error.message),
          onSuccess: () => ok(message),
        }),
      )
    }
    default:
      return rejected(message, `unknown local model op ${String(message.op satisfies never)}`)
  }
})
