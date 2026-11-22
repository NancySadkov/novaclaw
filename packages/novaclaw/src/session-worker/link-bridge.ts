export * as SessionWorkerLinkBridge from "./link-bridge"

import { Effect, Option, Schema } from "effect"
import { DeviceLink } from "@novaclaw/core/device-link/device-link"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"
import type { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"

export type Request = Extract<SessionWorkerProtocol.WorkerMessage, { readonly type: "link-request" }>
export type Reply = Extract<SessionWorkerProtocol.HostMessage, { readonly type: "link-result" }>

const identity = (message: Request) => ({
  version: SessionWorkerProtocol.VERSION,
  sessionID: message.sessionID,
  attemptID: message.attemptID,
  generation: message.generation,
  requestID: message.requestID,
})

const ok = (message: Request, value: unknown): Reply => ({ ...identity(message), type: "link-result", outcome: "ok", value })

const rejected = (message: Request, reason: string): Reply => ({
  ...identity(message),
  type: "link-result",
  outcome: "rejected",
  reason,
})

const CallArgs = Schema.Struct({
  device: Schema.optional(Schema.String),
  capability: Schema.Literals(DeviceLink.CAPABILITIES),
  action: Schema.String,
  args: Schema.Record(Schema.String, Schema.Unknown),
  timeoutMs: Schema.optional(Schema.Number),
  agent: Schema.String,
})

export const handle = Effect.fn("SessionWorkerLinkBridge.handle")(function* (input: {
  readonly link: DeviceLink.Interface
  readonly lease: SessionExecutionAttempt.Lease
  readonly message: Request
}) {
  const message = input.message
  if (!SessionWorkerProtocol.owns(input.lease, message)) return rejected(message, "execution ownership changed")
  if (message.op === "devices") return ok(message, yield* input.link.devices())
  const decoded = Schema.decodeUnknownOption(CallArgs)(message.args[0])
  if (Option.isNone(decoded)) return rejected(message, "device call carried a malformed request")
  return ok(message, yield* input.link.call({ ...decoded.value, sessionID: String(input.lease.sessionID) }))
})

export const remote = (
  link: (op: SessionWorkerProtocol.LinkOp, args: ReadonlyArray<unknown>) => Promise<Reply>,
): DeviceLink.Interface => {
  const ask = (op: SessionWorkerProtocol.LinkOp, args: ReadonlyArray<unknown>) =>
    Effect.tryPromise({ try: () => link(op, args), catch: (cause) => String(cause).slice(0, 300) }).pipe(
      Effect.map((reply) => (reply.outcome === "ok" ? { value: reply.value } : { failed: reply.reason ?? reply.outcome })),
      Effect.catch((failed) => Effect.succeed({ failed })),
    )
  return {
    devices: () =>
      ask("devices", []).pipe(
        Effect.map((answer) =>
          "value" in answer && Array.isArray(answer.value) ? (answer.value as DeviceLink.Device[]) : [],
        ),
      ),
    call: (request) =>
      ask("call", [request]).pipe(
        Effect.map((answer): DeviceLink.CallOutcome => {
          if ("failed" in answer) return { ok: false, error: `The host could not reach the device: ${answer.failed}` }
          const value = answer.value as DeviceLink.CallOutcome | undefined
          return value !== undefined && typeof value === "object" && "ok" in value
            ? value
            : { ok: false, error: "The host answered the device call without a result." }
        }),
      ),
  }
}
