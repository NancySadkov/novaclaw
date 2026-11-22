export * as SessionWorkerClient from "./client"

import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { StallLabel } from "@novaclaw/core/util/stall-label"

export type Request = Extract<
  SessionWorkerProtocol.WorkerMessage,
  {
    readonly type:
      | "publish-event"
      | "device-admit"
      | "device-release"
      | "device-await-revocation"
      | "device-slice-held"
      | "device-refresh"
      | "device-report"
      | "access-check"
      | "colleague-request"
      | "project-request"
      | "local-model-request"
      | "drive-state-request"
      | "link-request"
      | "execution-advance"
      | "execution-cooperate"
      | "execution-tool-dispatched"
      | "execution-tool-settled"
      | "execution-provider-started"
      | "execution-provider-tool-protocol"
      | "execution-provider-settled"
      | "execution-provider-recovery"
      | "execution-served-by"
      | "execution-context-updated"
  }
>

export type Reply = Extract<
  SessionWorkerProtocol.HostMessage,
  {
    readonly type:
      | "event-published"
      | "event-rejected"
      | "device-admitted"
      | "device-released"
      | "device-revoked"
      | "device-slice-held-result"
      | "device-refreshed"
      | "device-reported"
      | "device-rejected"
      | "access-result"
      | "colleague-result"
      | "project-result"
      | "memory-result"
      | "local-model-result"
      | "drive-state-result"
      | "link-result"
      | "execution-result"
  }
>

const replyTypes: Record<Request["type"], ReadonlySet<Reply["type"]>> = {
  "publish-event": new Set(["event-published", "event-rejected"]),
  "device-admit": new Set(["device-admitted", "device-rejected"]),
  "device-release": new Set(["device-released", "device-rejected"]),
  "device-await-revocation": new Set(["device-revoked", "device-rejected"]),
  "device-slice-held": new Set(["device-slice-held-result", "device-rejected"]),
  "device-refresh": new Set(["device-refreshed", "device-rejected"]),
  "device-report": new Set(["device-reported", "device-rejected"]),
  "access-check": new Set(["access-result"]),
  "colleague-request": new Set(["colleague-result"]),
  "project-request": new Set(["project-result"]),
  "local-model-request": new Set(["local-model-result"]),
  "drive-state-request": new Set(["drive-state-result"]),
  "link-request": new Set(["link-result"]),
  "execution-advance": new Set(["execution-result"]),
  "execution-cooperate": new Set(["execution-result"]),
  "execution-tool-dispatched": new Set(["execution-result"]),
  "execution-tool-settled": new Set(["execution-result"]),
  "execution-provider-started": new Set(["execution-result"]),
  "execution-provider-tool-protocol": new Set(["execution-result"]),
  "execution-provider-settled": new Set(["execution-result"]),
  "execution-provider-recovery": new Set(["execution-result"]),
  "execution-served-by": new Set(["execution-result"]),
  "execution-context-updated": new Set(["execution-result"]),
}

interface Pending {
  readonly type: Request["type"]
  readonly expected: ReadonlySet<Reply["type"]>
  readonly resolve: (reply: Reply) => void
  readonly reject: (error: Error) => void
}

export const RPC_DEADLINE_MS = (() => {
  const configured = Number(process.env.NOVACLAW_HEARTBEAT_TIMEOUT_MS ?? "")
  return Number.isFinite(configured) && configured > 0 ? configured : 240_000
})()

const BOUNDED_RPC = {
  "publish-event": true,
  "execution-advance": true,
  "execution-tool-dispatched": true,
  "execution-tool-settled": true,
  "execution-provider-started": true,
  "execution-provider-tool-protocol": true,
  "execution-provider-settled": true,
  "execution-provider-recovery": true,
  "execution-served-by": true,
  "execution-context-updated": true,
  "execution-cooperate": false,
  "drive-state-request": true,
  "link-request": false,
  "device-admit": false,
  "device-release": false,
  "device-await-revocation": false,
  "device-slice-held": false,
  "device-refresh": false,
  "device-report": false,
  "access-check": false,
  "colleague-request": false,
  "project-request": false,
  "local-model-request": false,
} satisfies Record<Request["type"], boolean>

const PATIENT_RPC = new Set<Request["type"]>([
  "device-admit",
  "access-check",
  "colleague-request",
  "local-model-request",
])

export type Cancel = Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "rpc-cancel" }>

export class CancelledError extends Error {
  override readonly name = "SessionWorkerClient.CancelledError"
}

export const MAX_REMEMBERED_CANCELS = 1_024

export interface Client {
  readonly request: (message: Request, signal?: AbortSignal) => Promise<Reply>
  readonly requestWith: (signal: AbortSignal | undefined) => (message: Request) => Promise<Reply>
  readonly accept: (message: SessionWorkerProtocol.HostMessage) => boolean
  readonly close: (reason?: Error) => void
  readonly pendingCount: () => number
  readonly pendingTypes: () => readonly string[]
}

export function make(input: {
  readonly lease: SessionExecutionAttempt.Lease
  readonly send: (message: Request | Cancel) => void
  readonly rpcDeadlineMs?: number
}): Client {
  const pending = new Map<string, Pending>()
  const cancelled = new Set<string>()
  let closed: Error | undefined
  const rpcDeadlineMs = input.rpcDeadlineMs ?? RPC_DEADLINE_MS

  const close = (reason = new Error("session worker transport closed")) => {
    if (closed) return
    closed = reason
    for (const item of pending.values()) {
      item.reject(reason)
    }
    pending.clear()
  }

  const cancel = (message: Request) => {
    const item = pending.get(message.requestID)
    if (item === undefined) return
    pending.delete(message.requestID)
    cancelled.add(message.requestID)
    if (cancelled.size > MAX_REMEMBERED_CANCELS) cancelled.delete(cancelled.values().next().value!)
    item.reject(new CancelledError(`worker RPC ${message.type} was cancelled by its caller`))
    if (closed) return
    try {
      input.send({
        version: message.version,
        sessionID: message.sessionID,
        attemptID: message.attemptID,
        generation: message.generation,
        type: "rpc-cancel",
        requestID: message.requestID,
      })
    } catch {}
  }

  const request = (message: Request, signal?: AbortSignal) => {
    if (closed) return Promise.reject(closed)
    if (signal?.aborted) return Promise.reject(new CancelledError(`worker RPC ${message.type} was cancelled before it was sent`))
    if (!SessionWorkerProtocol.owns(input.lease, message))
      return Promise.reject(new Error("worker attempted a stale RPC request"))
    if (pending.has(message.requestID))
      return Promise.reject(new Error(`duplicate worker RPC id: ${message.requestID}`))

    StallLabel.worked()
    const leaveWait = BOUNDED_RPC[message.type]
      ? () => {}
      : StallLabel.enterPhase(`rpc ${message.type}`, { waiting: PATIENT_RPC.has(message.type) })
    return new Promise<Reply>((resolve, reject) => {
      const deadline = BOUNDED_RPC[message.type]
        ? setTimeout(() => {
            close(
              new Error(
                `worker RPC ${message.type} was not answered within ${rpcDeadlineMs} ms — the host stopped answering, so this drain ends instead of parking forever`,
              ),
            )
          }, rpcDeadlineMs)
        : undefined
      deadline?.unref?.()
      pending.set(message.requestID, {
        type: message.type,
        expected: replyTypes[message.type],
        resolve: (reply) => {
          if (deadline !== undefined) clearTimeout(deadline)
          leaveWait()
          resolve(reply)
        },
        reject: (error) => {
          if (deadline !== undefined) clearTimeout(deadline)
          leaveWait()
          reject(error)
        },
      })
      try {
        input.send(message)
      } catch (error) {
        if (deadline !== undefined) clearTimeout(deadline)
        leaveWait()
        pending.delete(message.requestID)
        reject(error instanceof Error ? error : new Error("failed to send worker RPC"))
        return
      }
      signal?.addEventListener("abort", () => cancel(message), { once: true })
    })
  }

  const accept = (message: SessionWorkerProtocol.HostMessage) => {
    if (!("requestID" in message)) return false
    if (!SessionWorkerProtocol.owns(input.lease, message)) {
      close(new Error("host sent a stale worker RPC reply"))
      return true
    }
    const item = pending.get(message.requestID)
    if (!item && cancelled.delete(message.requestID)) return true
    if (!item) {
      close(new Error(`host sent an unknown worker RPC reply: ${message.requestID}`))
      return true
    }
    if (!item.expected.has(message.type)) {
      close(new Error(`host sent ${message.type} for an incompatible worker RPC`))
      return true
    }
    pending.delete(message.requestID)
    StallLabel.worked()
    item.resolve(message as Reply)
    return true
  }

  return {
    request,
    requestWith: (signal) => (message) => request(message, signal),
    accept,
    close,
    pendingCount: () => pending.size,
    pendingTypes: () => [...pending.values()].map((item) => item.type),
  }
}
